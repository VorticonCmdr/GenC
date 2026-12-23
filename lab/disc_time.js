// What a frame of a Mega CD disc costs next to one of a cartridge, in Node and
// in headless Chrome. Trials take turns, so that a busy machine hits all alike.
//   node lab/disc_time.js [another player.wasm]
// The other module, an older build for example, only runs the cartridge.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { pack, testDisc } from '../checks/discs.js'
import { generated, root } from './cases.js'
import { bits } from './pads.js'

const ROUNDS = 15
const FRAMES = 300
const [other] = process.argv.slice(2)
const base64 = (bytes) => Buffer.from(bytes).toString('base64')
const now = base64(readFileSync(join(root, 'build/site/player.wasm')))
const { toc, bytes } = pack(testDisc())
const disc = { toc: [...toc], bytes: base64(bytes) }
const rom = base64(generated().find(({ name }) => name === 'stage').image)
const jobs = [
  ...(other ? [{ name: 'cartridge, other module', wasm: base64(readFileSync(other)), rom }] : []),
  { name: 'cartridge', wasm: now, rom },
  { name: 'disc', wasm: now, disc },
  { name: 'disc, CD audio and PCM', wasm: now, disc, taps: [bits('a'), bits('c')] },
  { name: 'disc, PCM and two sectors a frame', wasm: now, disc, taps: [bits('c')], pad: bits('right') },
]

// Runs in the page too, so it uses nothing from outside.
async function measure({ jobs, rounds, frames }) {
  const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  const runs = []
  for (const { wasm, rom, disc, taps = [], pad = 0 } of jobs) {
    const { instance } = await WebAssembly.instantiate(decode(wasm))
    const core = instance.exports
    const put = (at, bytes) => new Uint8Array(core.memory.buffer, at, bytes.length).set(bytes)
    if (rom) {
      const image = decode(rom)
      put(core.rom_buffer(), image)
      core.load_rom(image.length, 0)
    } else {
      put(core.state_buffer(), new Uint8Array(Uint32Array.from(disc.toc).buffer))
      core.insert_disc()
      const bytes = decode(disc.bytes)
      for (let i = 0; i < bytes.length / 2352; i++) put(core.disc_slot(i, 0), bytes.subarray(i * 2352, (i + 1) * 2352))
      core.load_disc(0)
    }
    const go = (count, pad) => {
      for (let i = 0; i < count; i++) if (!core.run_frame(pad, 0)) throw Error('A sector is missing')
    }
    go(100, 0)
    for (const tap of taps) go(2, tap), go(2, 0)
    go(500, pad) // for the optimising compiler
    runs.push({ go, pad, times: [] })
  }
  for (let round = 0; round < rounds; round++)
    for (let i = 0; i < runs.length; i++) {
      const { go, pad, times } = runs[(i + round) % runs.length]
      const start = performance.now()
      go(frames, pad)
      times.push((performance.now() - start) / frames)
    }
  return runs.map(({ times }) => times)
}

function report(where, results) {
  console.log(`${where}: ms a frame over ${ROUNDS} trials of ${FRAMES} frames, median (fastest to slowest)`)
  results.forEach((times, i) => {
    times.sort((a, b) => a - b)
    console.log(`  ${jobs[i].name.padEnd(36)} ${times[ROUNDS >> 1].toFixed(3)} (${times[0].toFixed(3)} to ${times.at(-1).toFixed(3)})`)
  })
}

const input = { jobs, rounds: ROUNDS, frames: FRAMES }
report(`Node ${process.version}`, await measure(input))
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  report(`Chrome ${browser.version()}`, await page.evaluate(measure, input))
} finally {
  await browser.close()
}
