import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { extract, isZip } from '../web/zip.js'

// A minimal archive writer: local headers, a central directory and its end record.
function archive(files) {
  const parts = []
  const central = []
  let offset = 0
  for (const { name, data, store } of files) {
    const label = new TextEncoder().encode(name)
    const body = store ? data : deflateRawSync(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(8, store ? 0 : 8, true)
    local.setUint32(18, body.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, label.length, true)
    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint16(10, store ? 0 : 8, true)
    entry.setUint32(20, body.length, true)
    entry.setUint32(24, data.length, true)
    entry.setUint16(28, label.length, true)
    entry.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), label, body)
    central.push(new Uint8Array(entry.buffer), label)
    offset += 30 + label.length + body.length
  }
  const size = central.reduce((sum, part) => sum + part.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Uint8Array(Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]))
}

const game = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) & 255)
const notes = new TextEncoder().encode('read me '.repeat(2000))

test('a deflated cartridge is preferred over a larger text file', async () => {
  const zip = archive([{ name: 'notes.txt', data: notes }, { name: 'dir/Game (NA).md', data: game }])
  assert.ok(isZip(zip))
  const { name, bytes } = await extract(zip)
  assert.equal(name, 'Game (NA).md')
  assert.deepEqual(bytes, game)
})

test('a stored entry with an unknown extension is still found', async () => {
  const { name, bytes } = await extract(archive([{ name: 'game.rom', data: game, store: true }]))
  assert.equal(name, 'game.rom')
  assert.deepEqual(bytes, game)
})

test('a raw cartridge is not mistaken for an archive', () => {
  assert.equal(isZip(game), false)
})

test('a truncated archive is reported', async () => {
  const zip = archive([{ name: 'game.md', data: game }])
  await assert.rejects(extract(zip.subarray(0, zip.length - 30)), /ZIP/)
})
