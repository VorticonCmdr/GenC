// A trace is one row of 32-bit hashes per frame, one hash per stream.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { digester, extend } from '../web/recording.js'

export { drift, finish, hex, mixWords, publicFrame } from '../web/recording.js'

// Keep in step with the enum in lab/probe.c.
export const STREAMS = ['video', 'audio', 'ram', 'vram', 'colour', 'z80 ram', 'cpu']
// The first three are readable through the exports of the shipped module.
export const PUBLIC = 3
export const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex')

// Puts all of a disc into the cache of a module, see pack() in checks/discs.js.
export function insert(core, { toc, bytes }) {
  new Uint32Array(core.memory.buffer, core.state_buffer(), toc.length).set(toc)
  if (!core.insert_disc()) throw Error('The module rejected the disc')
  for (let i = 0; i < bytes.length / 2352; i++)
    new Uint8Array(core.memory.buffer, core.disc_slot(i, 0), 2352).set(bytes.subarray(i * 2352, (i + 1) * 2352))
}

// Boots a module and returns its exports with the region it chose.
export function boot(module, image, region = 0) {
  const core = new WebAssembly.Instance(module).exports
  if (image.toc) {
    insert(core, image)
    const loaded = core.load_disc(region)
    if (!loaded) throw Error('The module rejected the disc')
    return { core, loaded }
  }
  new Uint8Array(core.memory.buffer, core.rom_buffer(), core.rom_capacity()).set(image)
  const loaded = core.load_rom(image.length, region)
  if (!loaded) throw Error('The module rejected the ROM')
  return { core, loaded }
}

export function probeFrame(core, pad1, pad2) {
  return new Uint32Array(core.memory.buffer, core.trace_frame(pad1, pad2), STREAMS.length)
}

// Runs the native oracle. Returns the region it chose and all rows at once.
export async function native(binary, image, region, frames) {
  // A disc has the topmost bit set in the length, and its table comes first.
  const { toc } = image
  const game = toc ? Buffer.concat([new Uint8Array(toc.buffer, toc.byteOffset, toc.byteLength), image.bytes]) : image
  const input = Buffer.alloc(8 + game.length + frames.length * 8)
  input.writeUInt32LE((toc ? 2 ** 31 : 0) + game.length, 0)
  input.writeUInt32LE(region, 4)
  input.set(game, 8)
  frames.forEach(([pad1, pad2], i) => {
    input.writeUInt32LE(pad1, 8 + game.length + i * 8)
    input.writeUInt32LE(pad2, 12 + game.length + i * 8)
  })
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  // A crash shows in the exit status.
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const chunks = []
  for await (const chunk of child.stdout) chunks.push(chunk)
  const [status, signal] = await closed
  const words = new Uint32Array(Uint8Array.from(Buffer.concat(chunks)).buffer)
  if (status !== 0 || words.length !== 1 + frames.length * STREAMS.length)
    throw Error(`The native oracle stopped after ${Math.floor(words.length / STREAMS.length)} frames (${signal ?? status})`)
  return { loaded: words[0], rows: words.subarray(1) }
}

// Pads are run-length encoded as [frames, pad 1, pad 2]. The bits are those
// of run_frame in core/player.c.
export const expand = (runs) =>
  runs.flatMap(([count, pad1, pad2]) => Array.from({ length: count }, () => [pad1, pad2]))

export function compress(frames) {
  const runs = []
  for (const [pad1, pad2] of frames) extend(runs, pad1, pad2)
  return runs
}

// Expected hashes pin the oracle itself.
export function digest(rows) {
  const hashes = digester(STREAMS)
  for (let at = 0; at < rows.length; at += STREAMS.length) hashes.add(rows.subarray(at, at + STREAMS.length))
  return hashes.digest()
}

// Runs a candidate against the oracle's rows. Returns nothing, or the first
// frame that differs with every stream that differs in it.
export function compare(step, frames, rows) {
  for (let frame = 0; frame < frames.length; frame++) {
    let actual
    try {
      actual = step(...frames[frame])
    } catch (error) {
      return { frame: frame + 1, trap: error.message, streams: [] }
    }
    const streams = []
    for (let s = 0; s < actual.length; s++) {
      const expected = rows[frame * STREAMS.length + s]
      if (actual[s] !== expected) streams.push({ stream: STREAMS[s], expected, actual: actual[s] })
    }
    if (streams.length) return { frame: frame + 1, streams }
  }
}
