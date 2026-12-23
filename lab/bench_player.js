// Real-time behaviour of the player page, measured from outside: a Chrome
// trace gives the main-thread time, the page's own data attributes give
// frames and underruns. web/ is not touched.
//   node lab/bench_player.js [cases] [--seconds 85] [--headed] [--save m5-data/player]
// Each case runs twice. The second run wraps run_frame from an init script to
// tell emulation from painting. Its clock ticks in 0.1 ms, so only the mean counts.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { keyboards } from '../web/inputs.js'
import { cases, romFolder, root } from './cases.js'
import { launch, load, machine, quantile, save, sha256, sum } from './chrome.js'

const { values: options, positionals: names } = parseArgs({
  allowPositionals: true,
  options: { seconds: { type: 'string', default: '85' }, headed: { type: 'boolean' }, save: { type: 'string' } },
})
const url = `http://127.0.0.1:${Number(process.env.GENC_PORT || 5296)}/`
const served = () => fetch(url + 'player.wasm').then(async (r) => r.ok && sha256(Buffer.from(await r.arrayBuffer())), () => undefined)
const shipped = sha256(readFileSync(join(root, 'build/site/player.wasm')))
let server
if (!(await served())) {
  server = spawn('python3', ['-m', 'http.server', new URL(url).port, '--bind', '127.0.0.1', '--directory', 'build/site'], { cwd: root, stdio: 'ignore' })
  for (let i = 0; i < 50 && !(await served()); i++) await wait(100)
}
if ((await served()) !== shipped) throw Error(`${url} does not serve this build/site`)

// Presses the recorded keys when the page reaches each frame. A page may run
// two frames at once, so a press can be a frame late and play drifts from
// the recording. The load is like a real session, the frames are not equal.
function drive({ frames, codes }) {
  const held = new Set()
  const canvas = document.querySelector('#screen')
  const first = Number(canvas.dataset.frame ?? 0)
  const step = () => {
    const pads = frames[Number(canvas.dataset.frame ?? 0) - first] ?? [0, 0]
    codes.forEach((row, player) => row.forEach((code, bit) => {
      const down = (pads[player] >> bit) & 1
      if (!!down === held.has(code)) return
      if (down) held.add(code)
      else held.delete(code)
      document.body.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }))
    }))
    requestAnimationFrame(step)
  }
  step()
}

function timeCore() {
  const stream = WebAssembly.instantiateStreaming
  window.spent = { ms: 0, calls: 0 }
  WebAssembly.instantiateStreaming = async (...args) => {
    const { module, instance } = await stream.apply(WebAssembly, args)
    const run_frame = (a, b) => {
      const begin = performance.now()
      const count = instance.exports.run_frame(a, b)
      window.spent.ms += performance.now() - begin
      window.spent.calls++
      return count
    }
    return { module, instance: { exports: { ...instance.exports, run_frame } } }
  }
}

const browser = await launch(options.headed, ['--autoplay-policy=no-user-gesture-required', '--mute-audio'])
async function play(item, split) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  if (split) await page.addInitScript(timeCore)
  await page.goto(url)
  await page.waitForSelector('#choose:enabled')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#choose')])
  await browser.startTracing(page, { categories: ['-*', 'devtools.timeline', 'disabled-by-default-devtools.timeline', '__metadata'] })
  await chooser.setFiles({ name: item.name + '.md', mimeType: 'application/octet-stream', buffer: Buffer.from(item.image) })
  await page.waitForSelector('#welcome', { state: 'hidden' })
  await page.evaluate(drive, { frames: item.frames, codes: keyboards })
  const state = () => page.evaluate(() => ({ at: performance.now(), ...document.querySelector('#screen').dataset, spent: { ...window.spent } }))
  // Loading and tier-up fall into the first second. It is reported apart.
  await page.waitForTimeout(1000)
  const begin = await state()
  await page.waitForTimeout(Number(options.seconds) * 1000)
  const end = await state()
  const trace = JSON.parse((await browser.stopTracing()).toString())
  await context.close()
  if (errors.length) throw Error(errors.join(', '))

  const wall = end.at - begin.at
  const frames = end.frame - begin.frame
  const out = {
    seconds: wall / 1000, frames, fps: frames / (wall / 1000), audioHz: (end.audio - begin.audio) / (wall / 1000),
    underruns: end.underruns - begin.underruns, underrunsAtStart: Number(begin.underruns),
  }
  if (split) return { ...out, runFrame: (end.spent.ms - begin.spent.ms) / (end.spent.calls - begin.spent.calls) }

  const events = trace.traceEvents.filter((event) => event.ph === 'X')
  const ticks = events.filter((event) => event.name === 'FunctionCall' && event.args.data?.functionName === 'tick' && event.args.data.url.endsWith('player.js'))
  const { tid, pid } = ticks[0]
  const from = ticks[0].ts + 1e6
  const calls = ticks.filter(({ ts }) => ts >= from).map(({ dur }) => dur / 1000)
  const gaps = ticks.filter(({ ts }) => ts >= from).map(({ ts }, i, all) => (i ? (ts - all[i - 1].ts) / 1000 : 0)).slice(1)
  const tasks = events.filter((event) => event.tid === tid && event.pid === pid && event.name === 'RunTask' && event.ts >= from)
  const spread = (list) => ({ median: quantile(list, 0.5), p95: quantile(list, 0.95), p99: quantile(list, 0.99), max: Math.max(...list) })
  return {
    ...out,
    animationFrames: calls.length,
    tick: { mean: sum(calls) / calls.length, ...spread(calls) },
    // How the ticks spread, in 0.5 ms steps from 0.
    histogram: calls.reduce((bins, ms) => { const i = Math.min(Math.floor(ms * 2), 40); bins[i] = (bins[i] ?? 0) + 1; return bins }, Array(41).fill(0)),
    overBudget: calls.filter((ms) => ms > 1000 / 60).length,
    interval: spread(gaps),
    late: gaps.filter((ms) => ms > 25).length,
    startTick: Math.max(...ticks.filter(({ ts }) => ts < from).map(({ dur }) => dur / 1000)),
    mainThreadBusy: sum(tasks.map(({ dur }) => dur / 1000)) / ((Math.max(...tasks.map(({ ts }) => ts)) - from) / 1000),
  }
}

const report = { date: new Date().toISOString(), ...machine(), chrome: browser.version(), mode: options.headed ? 'headed' : 'headless', player: shipped, load: [load()], cases: [] }
console.log(`Chrome ${report.chrome} ${report.mode}, ${url}, load ${report.load[0].toFixed(1)}`)
try {
  for (const item of await cases()) {
    if (names.length ? !names.includes(item.name) : !['outrun', 'stage'].includes(item.name)) continue
    if (!item.image) {
      console.log(`skip ${item.name}: its ROM is not in ${romFolder}`)
      continue
    }
    const traced = await play(item, false)
    const split = await play(item, true)
    report.load.push(load())
    report.cases.push({ name: item.name, traced, split })
    const f = (n) => n.toFixed(2)
    const { tick, interval } = traced
    console.log(`${item.name}: ${f(traced.seconds)} s, ${f(traced.fps)} fps, audio ${traced.audioHz.toFixed(0)} Hz, underruns ${traced.underruns} (${traced.underrunsAtStart} while starting)`)
    console.log(`  tick: mean ${f(tick.mean)}, median ${f(tick.median)}, p95 ${f(tick.p95)}, p99 ${f(tick.p99)}, max ${f(tick.max)} ms over ${traced.animationFrames} animation frames, ${traced.overBudget} over 16.7 ms`)
    console.log(`  animation frame every ${f(interval.median)} ms, p99 ${f(interval.p99)}, ${traced.late} later than 25 ms. Main thread busy ${(100 * traced.mainThreadBusy).toFixed(1)}%. Longest tick in the first second ${f(traced.startTick)} ms`)
    console.log(`  second run: run_frame ${f(split.runFrame)} ms a console frame, ${split.frames} frames in ${f(split.seconds)} s, underruns ${split.underruns}`)
  }
} finally {
  await browser.close()
  server?.kill()
}
report.load.push(load())
if (options.save) save(options.save, JSON.stringify(report, null, 1))
