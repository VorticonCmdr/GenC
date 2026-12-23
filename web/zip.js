// Reads one cartridge image out of a ZIP archive. Stored and deflated
// entries only, which covers ordinary ROM archives.
const ROM = /\.(md|gen|bin|smd|68k|sgd)$/i

export const isZip = (bytes) =>
  bytes.length > 22 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4

export async function extract(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw Error('Not a readable ZIP archive.')
  const entries = []
  let at = view.getUint32(end + 16, true)
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) break
    const nameLength = view.getUint16(at + 28, true)
    entries.push({
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)),
      header: view.getUint32(at + 42, true),
    })
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  const files = entries.filter((entry) => entry.size && !entry.name.endsWith('/'))
  const entry = files.find((file) => ROM.test(file.name)) ?? files.sort((a, b) => b.size - a.size)[0]
  if (!entry) throw Error('The archive holds no files.')
  if (entry.size > 0x800000) throw Error('The archived file is too large for a cartridge.')
  const start =
    entry.header + 30 + view.getUint16(entry.header + 26, true) + view.getUint16(entry.header + 28, true)
  const packed = bytes.subarray(start, start + entry.packed)
  const name = entry.name.split('/').pop()
  if (entry.method === 0) return { name, bytes: packed.slice() }
  if (entry.method !== 8) throw Error('Unsupported ZIP compression.')
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return { name, bytes: new Uint8Array(await new Response(stream).arrayBuffer()) }
}
