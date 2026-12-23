// Save states as the page keeps them: what core/state.h writes, in gzip.
const LARGEST = 2 << 20 // the size of state_buffer
const REFUSED = {
  0: 'Open a game first.',
  [-1]: 'This is not a GenC save state, or it is damaged.',
  [-2]: 'This state was made by another version of GenC.',
  [-3]: 'This state belongs to another cartridge or disc.',
  [-4]: 'This state was made in another region. Change the Region menu first.',
}

export function saveState(core) {
  const length = core.save_state()
  if (!length) throw Error(REFUSED[0])
  return new Uint8Array(core.memory.buffer, core.state_buffer(), length).slice()
}

// Throws and leaves the running game alone if the state does not fit it.
export function loadState(core, bytes) {
  if (bytes.length > LARGEST) throw Error(REFUSED[-1])
  new Uint8Array(core.memory.buffer, core.state_buffer(), bytes.length).set(bytes)
  const answer = core.load_state(bytes.length)
  if (answer !== 1) throw Error(REFUSED[answer])
}

export async function pack(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// Stops early at a file that unpacks to more than any state holds.
export async function unpack(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes
  const out = new Uint8Array(LARGEST)
  let length = 0
  try {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    for (let part; !(part = await reader.read()).done; length += part.value.length) out.set(part.value, length)
  } catch {
    throw Error(REFUSED[-1])
  }
  return out.slice(0, length)
}

export function toBase64(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

export function fromBase64(text) {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  } catch {
    throw Error(REFUSED[-1])
  }
}
