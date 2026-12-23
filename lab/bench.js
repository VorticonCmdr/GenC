// Uncapped throughput of player.wasm in Google Chrome.
//   node lab/bench.js [cases]                      the shipped module
//   --where page|worker|node                       default page, node is V8 without a browser
//   --where page,worker,node                       compare them, in turn within every trial
//   --builds site,shim,...                         compare with modules of build/lab, interleaved
//   --trials 5 --warmup 3000 --span 100 --headed
//   --save m5-data/NAME                            write docs/m5-data/NAME.json
// `site` is what ships, `trial` is build/trial, other names are listed in build.py.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { measure } from './bench_page.js'
import { cases, romFolder, root } from './cases.js'
import { launch, load, machine, median, quantile, save, sha256, sum } from './chrome.js'
import { STREAMS, digest, drift, finish, mixWords, native, publicFrame } from './trace.js'

const { values: options, positionals: names } = parseArgs({
  allowPositionals: true,
  options: {
    where: { type: 'string', default: 'page' },
    builds: { type: 'string', default: 'site' },
    trials: { type: 'string', default: '5' },
    warmup: { type: 'string', default: '3000' },
    span: { type: 'string', default: '100' },
    headed: { type: 'boolean' },
    save: { type: 'string' },
  },
})
const [trials, warmup, span] = ['trials', 'warmup', 'span'].map((key) => Number(options[key]))
if (![trials, warmup, span].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error('Expected positive counts')
const places = options.where.split(',')
if (!places.every((place) => ['page', 'worker', 'node'].includes(place))) throw Error('--where takes page, worker or node')
if (places.length > 1 && options.builds.includes(',')) throw Error('Compare places or builds, not both')

// Video, audio and work RAM must match the oracle, except for what a build
// leaves out on purpose.
const [VIDEO, AUDIO, RAM] = [0, 1, 2]
const LEFT_OUT = {
  'no-fm': [AUDIO], 'no-psg': [AUDIO], 'no-filter': [AUDIO], 'no-mix': [AUDIO],
  'no-video': [VIDEO], 'no-convert': [VIDEO], 'cpu-only': [VIDEO, AUDIO],
}
const builds = options.builds.split(',').map((name) => {
  const file = ['site', 'trial'].includes(name) ? `build/${name}/player.wasm` : `build/lab/${name}.wasm`
  if (!existsSync(join(root, file))) {
    console.error(`${file} is missing. Run npm run m1:build${{ site: '', trial: ' and python3 build.py --trial' }[name] ?? ' and npm run m1:lab'}.`)
    process.exit(2)
  }
  const wasm = readFileSync(join(root, file))
  return {
    name, file, bytes: wasm.length, sha256: sha256(wasm), wasm: wasm.toString('base64'),
    streams: [VIDEO, AUDIO, RAM].filter((s) => !LEFT_OUT[name.replace(/^sjlj-/, '')]?.includes(s)),
  }
})

if (!existsSync(join(root, 'build/m1/reference'))) {
  console.error('build/m1/reference is missing. Run npm run m1:build.')
  process.exit(2)
}
const known = await cases()
const wanted = known.filter(({ name }) => !names.length || names.includes(name))
const unknown = names.filter((name) => !known.some((item) => item.name === name))
if (unknown.length) {
  console.error(`No case called ${unknown.join(', ')}`)
  process.exit(2)
}
for (const { name, image } of wanted) if (!image) console.log(`skip ${name}: its ROM is not in ${romFolder}`)
const present = wanted.filter(({ image }) => image)

const source = [mixWords, finish, publicFrame, measure].map(String).join('\n')
const runners = {
  node: async (input) => new Function('input', `${source}\nreturn measure(input)`)(input),
  // A fresh page in a fresh context gets its own renderer process.
  page: (input) => inPage((page) => page.evaluate(([text, input]) => new Function('input', `${text}\nreturn measure(input)`)(input), [source, input])),
  worker: (input) =>
    inPage((page) =>
      page.evaluate(([text, input]) => new Promise((resolve, reject) => {
        const code = `${text}\nonmessage = ({ data }) => measure(data).then((result) => postMessage({ result }), (error) => postMessage({ error: String(error.message ?? 'uncaught Wasm exception') }))`
        const worker = new Worker(URL.createObjectURL(new Blob([code])))
        worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data.result))
        worker.onerror = (event) => reject(Error(event.message))
        worker.postMessage(input)
      }), [source, input])),
}
// Other programs come and go, so places take turns within a trial rather than
// getting a run each. Their rows carry the place instead of the build.
async function run(input) {
  if (places.length === 1) return runners[places[0]](input)
  const rows = []
  for (const place of input.rotate % 2 ? places.toReversed() : places)
    for (const row of await runners[place](input)) rows.push({ ...row, name: place })
  return rows
}
const browser = options.where === 'node' ? undefined : await launch(options.headed)
async function inPage(work) {
  const context = await browser.newContext()
  try {
    return await work(await context.newPage())
  } finally {
    await context.close()
  }
}

const report = {
  date: new Date().toISOString(),
  ...machine(),
  where: options.where,
  ...(browser && { chrome: browser.version(), mode: options.headed ? 'headed' : 'headless' }),
  trials, warmup, span,
  load: [load()],
  builds: builds.map(({ name, file, bytes, sha256, streams }) => ({ name, file, bytes, sha256, streams: streams.map((s) => STREAMS[s]) })),
  cases: [],
}
const place = browser ? `Chrome ${browser.version()} ${report.mode}, ${options.where}` : `Node ${process.version}`
console.log(`${place}, ${report.cpu}, ${trials} trials, load ${report.load[0].toFixed(1)}`)

// ms a frame of a trial is its whole replay. The reported value is the median
// of the trials, with the fastest and the slowest.
function summarise(name, rows, base) {
  const own = rows.map((trial) => trial.find((row) => row.name === name))
  const each = own.map((row) => sum(row.times) / sum(row.frames))
  const blocks = own.flatMap((row) => row.times.map((ms, i) => ms / row.frames[i]))
  const out = { ms: median(each), min: Math.min(...each), max: Math.max(...each), p95: quantile(blocks, 0.95), cold: median(own.map((row) => row.cold)), compile: median(own.map((row) => row.compile)) }
  if (base && base !== name) {
    // Paired: both builds ran the same 100 frames one after the other.
    const pairs = rows.flatMap((trial) => {
      const [a, b] = [base, name].map((key) => trial.find((row) => row.name === key).times)
      return a.map((ms, i) => ms / b[i])
    })
    const ratios = rows.map((trial) => {
      const [a, b] = [base, name].map((key) => sum(trial.find((row) => row.name === key).times))
      return a / b
    })
    Object.assign(out, { ratio: median(ratios), ratioMin: Math.min(...ratios), ratioMax: Math.max(...ratios), faster: pairs.filter((r) => r > 1).length, blocks: pairs.length })
  }
  return out
}

let failed = 0
try {
  for (const item of present) {
    // The same oracle as m1:check, itself checked against the pinned hashes.
    const { loaded, rows } = await native(join(root, 'build/m1/reference'), item.image, item.region, item.frames)
    if (!item.expected || drift(item.expected, digest(rows))) throw Error(`${item.name}: the oracle left its expected hashes`)
    const input = {
      image: Buffer.from(item.image).toString('base64'),
      hashes: Buffer.from(rows.buffer, rows.byteOffset, rows.byteLength).toString('base64'),
      region: item.region, loaded, frames: item.frames, warmup, span,
    }
    // A build that cannot run a case is dropped from it and named.
    let able = builds
    const refused = {}
    const runs = []
    while (runs.length < trials) {
      try {
        // Every frame is checked in the first trial, block ends in all.
        const send = able.map(({ name, wasm, streams }) => ({ name, wasm, streams, verify: runs.length === 0 }))
        runs.push(await run({ ...input, builds: send, rotate: runs.length }))
      } catch (error) {
        if (able.length === 1 || runs.length) throw error
        const bad = []
        for (const build of able)
          try {
            const { name, wasm, streams } = build
            await run({ ...input, builds: [{ name, wasm, streams }], rotate: 0 })
          } catch (reason) {
            bad.push(build)
            refused[build.name] = String(reason.message ?? 'uncaught Wasm exception').split('\n')[0]
          }
        if (!bad.length) throw error
        able = able.filter((build) => !bad.includes(build))
        // Nothing left to compare with.
        if (able[0] !== builds[0]) break
      }
      report.load.push(load())
    }
    for (const [name, reason] of Object.entries(refused)) console.log(`${item.name.padEnd(16)} ${name.padEnd(10)} cannot run it: ${reason}`)
    if (runs.length < trials) continue
    const rate = loaded === 3 ? 50 : 60000 / 1001
    const labels = places.length > 1 ? places : able.map(({ name }) => name)
    const base = places.length > 1 || builds.length > 1 ? labels[0] : undefined
    const summary = Object.fromEntries(labels.map((name) => [name, summarise(name, runs, base)]))
    report.cases.push({ name: item.name, frames: item.frames.length, rate, summary, ...(Object.keys(refused).length && { refused }), runs })
    for (const name of labels) {
      const s = summary[name]
      const compared = s.ratio ? `  ${s.ratio.toFixed(3)}x (${s.ratioMin.toFixed(3)} to ${s.ratioMax.toFixed(3)}), faster in ${s.faster}/${s.blocks}` : `  ${(1000 / s.ms).toFixed(0)} frames/s, ${(1000 / s.ms / rate).toFixed(1)}x real time, p95 block ${s.p95.toFixed(3)}, first 60 frames ${s.cold.toFixed(2)}`
      console.log(`${item.name.padEnd(16)} ${name.padEnd(10)} ${s.ms.toFixed(3)} ms/frame (${s.min.toFixed(3)} to ${s.max.toFixed(3)})${compared}`)
    }
  }
} catch (error) {
  failed = 1
  console.error(`FAIL ${error.message}`)
} finally {
  await browser?.close()
}
if (failed || !present.length) process.exit(1)
console.log(`hashes matched on every checked frame, load ${Math.min(...report.load).toFixed(1)} to ${Math.max(...report.load).toFixed(1)}`)
if (options.save) {
  // One number list a line keeps the file readable.
  const round = (_, value) => (typeof value === 'number' ? Math.round(value * 1e4) / 1e4 : value)
  const text = JSON.stringify(report, round, 1).replace(/\[\s+([-\d.,\s]+?)\s+\]/g, (_, list) => `[${list.replace(/\s+/g, ' ')}]`)
  save(options.save, text)
}
