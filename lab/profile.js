// Samples a warmed-up player in Google Chrome and ranks where the time goes.
//   node lab/profile.js [cases]
//   --builds named,split    modules of build/lab that keep their function names
//   --rounds 2              fresh pages, sampled every 173 and 263 us in turn
//   --flags=--no-wasm-inlining   passed to V8
//   --save m5-data/NAME     write docs/m5-data/NAME.json
//   --read FILE             print the tables of a saved run instead
// build/lab/named.wasm is the shipped module plus names, byte for byte.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { cases, romFolder, root } from './cases.js'
import { launch, load, machine, save, sha256, sum } from './chrome.js'
import { GROUPS, LIBRARY, group } from './subsystems.js'
import { STREAMS, finish, mixWords, native, publicFrame } from './trace.js'

const { values: options, positionals: names } = parseArgs({
  allowPositionals: true,
  options: {
    builds: { type: 'string', default: 'named' },
    rounds: { type: 'string', default: '2' },
    warmup: { type: 'string', default: '3000' },
    flags: { type: 'string', default: '' },
    save: { type: 'string' },
    read: { type: 'string' },
  },
})

// Every sample is charged once, to its innermost function. memset and memcpy
// belong to whoever called them.
function leaves(profile) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const parent = new Map(profile.nodes.flatMap((node) => (node.children ?? []).map((id) => [id, node])))
  const name = (node) => {
    const { functionName, url } = node?.callFrame ?? {}
    return url?.startsWith('wasm://') ? functionName : 'js:' + (functionName || 'anonymous')
  }
  const hits = {}
  for (const id of profile.samples) {
    const node = nodes.get(id)
    const leaf = name(node)
    const key = LIBRARY.test(leaf) ? `${leaf} < ${name(parent.get(id))}` : leaf
    hits[key] = (hits[key] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(hits).sort((a, b) => b[1] - a[1]))
}

async function sample(browser, build, item, rows, loaded, interval) {
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    const session = await context.newCDPSession(page)
    await session.send('Profiler.enable')
    await session.send('Profiler.setSamplingInterval', { interval })
    await page.evaluate(
      async ({ source, wasm, image, region, loaded, frames, warmup }) => {
        const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
        window.publicFrame = new Function(`${source}\nreturn publicFrame`)()
        const module = await WebAssembly.compile(decode(wasm))
        const cart = decode(image)
        const start = () => {
          const core = new WebAssembly.Instance(module).exports
          new Uint8Array(core.memory.buffer, core.rom_buffer(), core.rom_capacity()).set(cart)
          if (core.load_rom(cart.length, region) !== loaded) throw Error('Another region')
          return core
        }
        window.replay = function replay(core) {
          let count = 0
          for (let i = 0; i < frames.length; i++) count = core.run_frame(frames[i][0], frames[i][1])
          return count
        }
        for (let done = 0; done < warmup; done += frames.length) window.replay(start())
        window.core = start()
      },
      {
        source: [mixWords, finish, publicFrame].map(String).join('\n'), wasm: build.wasm.toString('base64'),
        image: Buffer.from(item.image).toString('base64'), region: item.region, loaded, frames: item.frames, warmup: Number(options.warmup),
      },
    )
    await session.send('Profiler.start')
    const { ms, count } = await page.evaluate(() => {
      const begin = performance.now()
      const count = window.replay(window.core)
      return { ms: performance.now() - begin, count }
    })
    const { profile } = await session.send('Profiler.stop')
    const seen = await page.evaluate((count) => window.publicFrame({ ...window.core, run_frame: () => count }), count)
    seen.forEach((hash, s) => {
      if (hash !== rows[(item.frames.length - 1) * STREAMS.length + s]) throw Error(`${item.name}: ${STREAMS[s]} is wrong after the last frame`)
    })
    return { interval, ms, hits: leaves(profile) }
  } finally {
    await context.close()
  }
}

// Shares are taken within a capture, then weighted by its time, so the
// denser sampling interval does not count for more.
function shares(runs) {
  const ms = sum(runs.map((run) => run.ms))
  const functions = {}
  const groups = Object.fromEntries(GROUPS.map((name) => [name, 0]))
  for (const run of runs) {
    const scale = run.ms / ms / sum(Object.values(run.hits))
    for (const [name, count] of Object.entries(run.hits)) {
      functions[name] = (functions[name] ?? 0) + count * scale
      groups[group(name.split(' < ').at(-1))] += count * scale
    }
  }
  return { groups, functions: Object.entries(functions).sort((a, b) => b[1] - a[1]) }
}

function print(report) {
  const percent = (value) => (100 * value).toFixed(1)
  console.log(`Chrome ${report.chrome}, ${report.cpu}, profiler on${report.flags ? ', V8 ' + report.flags : ''}`)
  for (const { name: build } of report.builds) {
    const rows = report.cases.map(({ name, frames, runs }) => ({ name, frames, runs: runs[build] }))
    const line = (label, cells) => console.log(label.padEnd(17) + cells.map((cell) => String(cell).padStart(11)).join(''))
    console.log(`\n${build}: share of samples by subsystem, %`)
    line('case', [...GROUPS, 'ms/frame', 'samples'])
    for (const { name, frames, runs } of rows) {
      const { groups } = shares(runs)
      line(name, [...GROUPS.map((key) => percent(groups[key])), (sum(runs.map((r) => r.ms)) / runs.length / frames).toFixed(3), sum(runs.flatMap((r) => Object.values(r.hits)))])
      const [a, b] = runs.map((run) => shares([run]).groups)
      if (b) line('  between rounds', GROUPS.map((key) => (100 * Math.abs(a[key] - b[key])).toFixed(1)))
    }
    for (const { name, runs } of rows)
      console.log(`${name}: ` + shares(runs).functions.slice(0, 22).map(([key, value]) => `${key} ${percent(value)}`).join(', '))
  }
}

if (options.read) print(JSON.parse(readFileSync(options.read, 'utf8')))
else {
  const shipped = readFileSync(join(root, 'build/site/player.wasm'))
  const builds = options.builds.split(',').map((name) => {
    const wasm = readFileSync(join(root, `build/lab/${name}.wasm`))
    if (!WebAssembly.Module.customSections(new WebAssembly.Module(wasm), 'name').length) throw Error(`${name} has no function names`)
    if (name === 'named' && !wasm.subarray(0, shipped.length).equals(shipped)) throw Error('Rebuild: named.wasm is not the shipped module')
    return { name, wasm }
  })
  const all = (await cases()).filter(({ name }) => !names.length || names.includes(name))
  for (const { name, image } of all) if (!image) console.log(`skip ${name}: its ROM is not in ${romFolder}`)
  const browser = await launch(false, options.flags ? [`--js-flags=${options.flags}`] : [])
  const report = {
    date: new Date().toISOString(), ...machine(), chrome: browser.version(), mode: 'headless', flags: options.flags, warmup: Number(options.warmup), load: [load()],
    builds: builds.map(({ name, wasm }) => ({ name, sha256: sha256(wasm) })), cases: [],
  }
  try {
    for (const item of all.filter(({ image }) => image)) {
      const { loaded, rows } = await native(join(root, 'build/m1/reference'), item.image, item.region, item.frames)
      const runs = Object.fromEntries(builds.map(({ name }) => [name, []]))
      for (let round = 0; round < Number(options.rounds); round++)
        for (const build of builds) runs[build.name].push(await sample(browser, build, item, rows, loaded, [173, 263][round % 2]))
      report.cases.push({ name: item.name, frames: item.frames.length, runs })
      report.load.push(load())
      console.error(`sampled ${item.name}`)
    }
  } finally {
    await browser.close()
  }
  print(report)
  if (options.save) save(options.save, JSON.stringify(report, null, 1))
}
