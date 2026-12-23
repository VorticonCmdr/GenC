// Plays random cartridges on the oracle and on the shipped sources: all seven
// streams of every frame, then every value of a save state, which has the
// counters that nobody hears. It finds what the cases of lab/check.js miss.
// The first ones are not random: each has one way out of a wait loop, or one
// narrow case that random ones miss.
//   node lab/stress.js [how many] [--seed first] [--probe FILE]
//   node lab/stress.js --cases    the cases of lab/check.js instead, for the save state
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { chaos, waits } from '../checks/chaos.js'
import { loadState, saveState } from '../web/state.js'
import { cases, root } from './cases.js'
import { STREAMS, boot, compare, hex, native, probeFrame } from './trace.js'

// A module whose ROM buffer is dirty behind the cartridge, as after a larger one.
function start(module, image, region) {
  const instance = new WebAssembly.Instance(module)
  const core = instance.exports
  const buffer = new Uint8Array(core.memory.buffer, core.rom_buffer(), core.rom_capacity())
  buffer.fill(0xa5).set(image)
  return { core, loaded: core.load_rom(image.length, region) }
}

async function play(oracle, module, { name, image, region, frames }) {
  const { loaded, rows } = await native(join(root, 'build/m1/reference'), image, region, frames)
  const player = start(module, image, region)
  const step = (...pads) => probeFrame(player.core, ...pads)
  const middle = frames.length >> 1
  const row = (frame) => rows.subarray(frame * STREAMS.length)
  let failure = player.loaded === loaded ? compare(step, frames.slice(0, middle), rows) : { frame: 0, trap: 'another region', streams: [] }
  const kept = saveState(player.core)
  if (!failure && (failure = compare(step, frames.slice(middle), row(middle)))) failure.frame += middle
  const ram = new Uint16Array(player.core.memory.buffer, player.core.wram(), 0x8000)
  const [ticks, laps, , errors] = ram.slice(0x7800, 0x7804)
  if (!failure) {
    const twin = boot(oracle, image, region).core
    for (const pads of frames) twin.run_frame(...pads)
    const [expected, actual] = [saveState(twin), saveState(player.core)]
    const at = expected.findIndex((byte, i) => byte !== actual[i])
    if (at >= 0 || expected.length !== actual.length) failure = { frame: frames.length, trap: `the save state differs at byte ${at} of ${expected.length}`, streams: [] }
  }
  // Back to the middle, where other banks may have been in.
  if (!failure) {
    loadState(player.core, kept)
    if ((failure = compare(step, frames.slice(middle, middle + 10), row(middle)))) failure.trap = `after loading a state of frame ${middle}`
  }
  const sounds = new Set(frames.map((_, i) => rows[i * STREAMS.length + 1])).size
  return { name, failure, ticks, laps, errors, sounds, frames: frames.length }
}

if (!isMainThread) {
  const [oracle, module] = [join(root, 'build/m1/reference.wasm'), workerData].map((file) => new WebAssembly.Module(readFileSync(file)))
  parentPort.on('message', async (item) => {
    try {
      parentPort.postMessage(await play(oracle, module, typeof item === 'number' ? chaos(item) : item))
    } catch (error) {
      parentPort.postMessage({ name: item.name ?? `${item}`, failure: { frame: 0, trap: error.message, streams: [] }, ticks: 0, laps: 0, errors: 0, sounds: 0, frames: 0 })
    }
  })
} else {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { seed: { type: 'string', default: '1' }, probe: { type: 'string', default: join(root, 'build/m1/probe.wasm') }, cases: { type: 'boolean' } },
  })
  const items = values.cases
    ? (await cases()).filter(({ image, only }) => image && !only)
    : [...waits, ...Array.from({ length: Number(positionals[0] ?? 400) }, (_, i) => Number(values.seed) + i)]
  const total = items.length
  const results = []
  await Promise.all(
    Array.from({ length: Math.min(total, Math.max(2, availableParallelism() - 2)) }, async () => {
      const worker = new Worker(new URL(import.meta.url), { workerData: values.probe })
      while (items.length) {
        const item = items.shift()
        const result = await new Promise((resolve) => (worker.once('message', resolve), worker.postMessage(item)))
        results.push(result)
        if (item.name?.startsWith('wait') && result.laps < 10 && !result.failure) result.failure = { frame: 0, trap: `only ${result.laps} laps`, streams: [] }
        if (!result.failure) continue
        process.exitCode = 1
        console.log(`FAIL ${result.name}: differs at frame ${result.failure.frame}${result.failure.trap ? `, ${result.failure.trap}` : ''}`)
        for (const { stream, expected, actual } of result.failure.streams) console.log(`     ${stream.padEnd(8)} oracle ${hex(expected)}  build ${hex(actual)}`)
      }
      await worker.terminate()
    }),
  )
  const sum = (key) => results.reduce((all, result) => all + result[key], 0)
  const good = results.filter(({ failure }) => !failure).length
  console.log(`${good} of ${total} cartridges match over ${sum('frames')} frames, and in every value of the save state after that`)
  // One that hangs in its first lap tests little.
  if (!values.cases)
    console.log(`${sum('laps')} laps, ${sum('ticks')} V-ints, ${sum('errors')} address errors, ${results.filter(({ laps }) => laps).length} finished a lap, ${results.filter(({ sounds }) => sounds > 5).length} make a sound`)
}
