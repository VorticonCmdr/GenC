// What a frame costs with and without widescreen, for several modules in turn.
//   node lab/bench_renderer.js [cases]
//   --builds site,NAME      modules of build/lab, the first is the base
//   --wide off,on           default both
//   --trials 5 --warmup 2000 --span 100 --frames N   N: only so many of each case
//   --steps                 compare each build with the one before it, not with the first
//   --save m5-data/NAME     write docs/m5-data/NAME.json
// Like lab/bench.js, which knows neither widescreen nor totals over cases. All
// builds and widths run in one page and take turns every --span frames. Video,
// audio and work RAM are compared with the oracle, in the first trial on every
// frame, later at the end of every span. A module whose name begins with no-
// leaves a part of the picture out on purpose, so its picture is not compared.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { cases, root } from './cases.js'
import { launch, load, machine, median, save, sha256, sum } from './chrome.js'
import { PUBLIC, boot, finish, mixWords, publicFrame } from './trace.js'

const { values: options, positionals: names } = parseArgs({
  allowPositionals: true,
  options: {
    builds: { type: 'string', default: 'site' },
    wide: { type: 'string', default: 'off,on' },
    trials: { type: 'string', default: '5' },
    warmup: { type: 'string', default: '2000' },
    span: { type: 'string', default: '100' },
    frames: { type: 'string', default: '1000000' },
    steps: { type: 'boolean' },
    save: { type: 'string' },
  },
})
const [trials, warmup, span, limit] = ['trials', 'warmup', 'span', 'frames'].map((key) => Number(options[key]))
if (![trials, warmup, span, limit].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error('Expected positive counts')
const widths = options.wide.split(',')
if (!widths.every((wide) => ['off', 'on'].includes(wide))) throw Error('--wide takes off, on or both')

// The oracle has to draw wide pictures too, so it runs as Wasm.
const reference = new WebAssembly.Module(readFileSync(join(root, 'build/m1/reference.wasm')))
const builds = options.builds.split(',').map((name) => {
  const file = name === 'site' ? 'build/site/player.wasm' : `build/lab/${name}.wasm`
  if (!existsSync(join(root, file))) throw Error(`${file} is missing`)
  const wasm = readFileSync(join(root, file))
  return { name, bytes: wasm.length, sha256: sha256(wasm), wasm: wasm.toString('base64'), blind: name.startsWith('no-') }
})

// Runs inside a page, as text.
async function measure({ lanes, image, region, frames, hashes, warmup, span, rotate, streams }) {
  const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  const cart = decode(image)
  const start = ({ module, wide }) => {
    const core = new WebAssembly.Instance(module).exports
    core.set_widescreen(wide ? 1 : 0)
    new Uint8Array(core.memory.buffer, core.rom_buffer(), core.rom_capacity()).set(cart)
    if (!core.load_rom(cart.length, region)) throw Error('The core rejected a case')
    return core
  }
  const check = (lane, core, count, frame) => {
    const seen = publicFrame({ ...core, run_frame: () => count })
    for (let s = lane.blind ? 1 : 0; s < streams; s++)
      if (seen[s] !== lane.oracle[frame * streams + s]) throw Error(`${lane.name}, wide ${lane.wide}: stream ${s} is wrong at frame ${frame + 1}`)
  }
  const modules = {}
  for (const lane of lanes) {
    lane.oracle = new Uint32Array(decode(hashes[lane.wide ? 'on' : 'off']).buffer)
    lane.module = modules[lane.name] ??= await WebAssembly.compile(decode(lane.wasm))
    lane.times = []
    // V8 tiers up a module, not an instance, so this one is thrown away.
    for (let done = 0; done < warmup; ) {
      const core = start(lane)
      for (let i = 0; i < frames.length && (!rotate || done < warmup); i++, done++) {
        const count = core.run_frame(...frames[i])
        if (!rotate) check(lane, core, count, i)
      }
    }
  }
  for (const lane of lanes) lane.core = start(lane)
  const order = [...lanes]
  for (let i = 0; i < rotate % order.length; i++) order.push(order.shift())
  for (let from = 0; from < frames.length; from += span) {
    const to = Math.min(from + span, frames.length)
    for (const lane of order) {
      const run = lane.core.run_frame
      let count
      const begin = performance.now()
      for (let i = from; i < to; i++) count = run(frames[i][0], frames[i][1])
      lane.times.push(performance.now() - begin)
      check(lane, lane.core, count, to - 1)
    }
    order.push(order.shift())
  }
  return lanes.map(({ name, wide, times }) => ({ name, wide, times }))
}

function oracle(item, wide) {
  const { core } = boot(reference, item.image, item.region)
  core.set_widescreen(wide === 'on' ? 1 : 0)
  const rows = new Uint32Array(item.frames.length * PUBLIC)
  item.frames.forEach((pads, i) => rows.set(publicFrame(core, ...pads).slice(0, PUBLIC), i * PUBLIC))
  return Buffer.from(rows.buffer).toString('base64')
}

const present = (await cases()).filter(({ name, image, only }) => image && !only && (!names.length || names.includes(name)))
  .map((item) => ({ ...item, frames: item.frames.slice(0, limit) }))
if (!present.length) throw Error('No such case')
const source = [mixWords, finish, publicFrame, measure].map(String).join('\n')
const browser = await launch()
const report = {
  date: new Date().toISOString(), ...machine(), chrome: browser.version(), trials, warmup, span, compared: options.steps ? 'with the build before' : 'with the first build', load: [load()],
  builds: builds.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })), cases: [],
}
console.log(`Chrome ${report.chrome}, ${report.cpu}, ${trials} trials, load ${report.load[0].toFixed(1)}`)

// One row for each width and build. `runs` holds the milliseconds of every
// trial. A ratio compares two builds within a trial, then come its median and
// extremes.
function table(label, frames, runs) {
  const rows = []
  for (const wide of widths) {
    const total = (name) => runs.map((trial) => trial[`${name} ${wide}`])
    for (const [i, { name }] of builds.entries()) {
      const base = total(builds[options.steps ? Math.max(i - 1, 0) : 0].name)
      const own = total(name)
      const each = own.map((ms) => ms / frames)
      const ratios = own.map((ms, t) => base[t] / ms)
      const row = { name, wide, ms: median(each), min: Math.min(...each), max: Math.max(...each), ratio: median(ratios), ratioMin: Math.min(...ratios), ratioMax: Math.max(...ratios) }
      rows.push(row)
      const compared = !i ? '' : `  ${row.ratio.toFixed(3)}x (${row.ratioMin.toFixed(3)} to ${row.ratioMax.toFixed(3)})  ${((median(base) - median(own)) / frames).toFixed(4)} ms saved`
      console.log(`${label.padEnd(16)} ${wide === 'on' ? 'wide  ' : 'normal'} ${name.padEnd(18)} ${row.ms.toFixed(3)} (${row.min.toFixed(3)} to ${row.max.toFixed(3)})${compared}`)
    }
  }
  return rows
}

try {
  for (const item of present) {
    const hashes = Object.fromEntries(widths.map((wide) => [wide, oracle(item, wide)]))
    const lanes = builds.flatMap(({ name, wasm, blind }) => widths.map((wide) => ({ name, wasm, blind, wide: wide === 'on' })))
    const runs = []
    const raw = []
    for (let rotate = 0; rotate < trials; rotate++) {
      const context = await browser.newContext()
      const page = await context.newPage()
      const rows = await page.evaluate(([text, input]) => new Function('input', `${text}\nreturn measure(input)`)(input),
        [source, { lanes, image: Buffer.from(item.image).toString('base64'), region: item.region, frames: item.frames, hashes, warmup, span, rotate, streams: PUBLIC }])
      await context.close()
      raw.push(rows)
      runs.push(Object.fromEntries(rows.map(({ name, wide, times }) => [`${name} ${wide ? 'on' : 'off'}`, sum(times)])))
      report.load.push(load())
    }
    report.cases.push({ name: item.name, frames: item.frames.length, recorded: !!item.sha1, totals: runs, summary: table(item.name, item.frames.length, runs), raw })
  }
  // Every frame counts once.
  for (const [label, recorded] of [['recordings', true], ['generated', false]]) {
    const group = report.cases.filter((item) => item.recorded === recorded)
    if (group.length < 2) continue
    const runs = Array.from({ length: trials }, (_, t) => Object.fromEntries(Object.keys(group[0].totals[t]).map((key) => [key, sum(group.map((item) => item.totals[t][key]))])))
    report[label] = table(`all ${label}`, sum(group.map((item) => item.frames)), runs)
  }
} finally {
  await browser.close()
}
console.log(`pictures, sound and work RAM matched the oracle, load ${Math.min(...report.load).toFixed(1)} to ${Math.max(...report.load).toFixed(1)}`)
if (options.save) {
  for (const item of report.cases) delete item.raw
  save(options.save, JSON.stringify(report, (_, value) => (typeof value === 'number' ? Math.round(value * 1e4) / 1e4 : value), 1).replace(/\[\s+([-\d.,\s]+?)\s+\]/g, (_, list) => `[${list.replace(/\s+/g, ' ')}]`))
}
