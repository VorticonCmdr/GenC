// Samples a native build of the shipped sources with macOS `sample`, as a
// second opinion on the Chrome profile. Another compiler and CPU back end, no Wasm.
//   node lab/profile_native.js [cases] [--save m5-data/NAME]
//   --build sjlj-native    the oracle's sources, before the neutral patches
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { cases, root } from './cases.js'
import { load, machine, save, sum } from './chrome.js'
import { GROUPS, group } from './subsystems.js'
import { digest, drift } from './trace.js'

const { values: options, positionals: names } = parseArgs({
  allowPositionals: true,
  options: { build: { type: 'string', default: 'native' }, save: { type: 'string' } },
})
// The oracle hashes every frame. That is not part of the console.
const HARNESS = /^(mix_words|finish|hash|hash_cpus|trace_frame|main|start|_?_?fread|_?_?fwrite|_?_?read|_?_?write|_?memmove|.*flockfile.*|_?_?s?refill|_?_?sfvwrite|.*pthread_mutex.*|_dyld.*|dyld.*)$/

async function capture(folder, { image, region, frames, expected }) {
  const words = (list) => Buffer.from(Uint32Array.from(list).buffer)
  const child = spawn(join(root, 'build/lab', options.build), [], { stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  child.stdin.on('error', () => {})
  const chunks = []
  child.stdout.on('data', (chunk) => chunks.push(chunk))
  const file = join(folder, 'out.txt')
  const sampler = spawn('sample', [child.pid, '60', '1', '-mayDie', '-file', file], { stdio: ['ignore', 'ignore', 'pipe'] })
  const sampled = once(sampler, 'close')
  // The frames follow once the sampler has started.
  await once(sampler.stderr, 'data')
  child.stdin.write(words([image.length, region]))
  child.stdin.write(image)
  child.stdin.end(words(frames.flat()))
  await closed
  await sampled
  const rows = new Uint32Array(Uint8Array.from(Buffer.concat(chunks)).buffer).subarray(1)
  if (drift(expected, digest(rows))) throw Error('The sampled build left the expected hashes')
  const [, top] = readFileSync(file, 'utf8').split(/Sort by top of stack.*\n/)
  const hits = {}
  for (const line of top.split('\n\n')[0].split('\n')) {
    const match = line.match(/^\s+(\S.*?)\s+\(in ([^)]+)\)\s+(\d+)\s*$/)
    if (match && !HARNESS.test(match[1])) hits[match[1]] = Number(match[3])
  }
  return hits
}

const report = { date: new Date().toISOString(), ...machine(), build: options.build, load: [load()], cases: [] }
const folder = mkdtempSync(join(tmpdir(), 'genc-'))
const percent = (value, all) => ((100 * value) / all).toFixed(1)
try {
  console.log('case'.padEnd(17) + [...GROUPS, 'samples'].map((name) => name.padStart(11)).join(''))
  for (const item of await cases()) {
    if ((names.length && !names.includes(item.name)) || !item.image) continue
    const runs = []
    for (let i = 0; i < Math.ceil(12000 / item.frames.length); i++) runs.push(await capture(folder, item))
    const hits = {}
    for (const run of runs) for (const [name, n] of Object.entries(run)) hits[name] = (hits[name] ?? 0) + n
    const groups = Object.fromEntries(GROUPS.map((name) => [name, 0]))
    for (const [name, n] of Object.entries(hits)) groups[group(name)] += n
    const all = sum(Object.values(hits))
    report.cases.push({ name: item.name, frames: item.frames.length, runs: runs.length, hits })
    console.log(item.name.padEnd(17) + [...GROUPS.map((name) => percent(groups[name], all)), all].map((cell) => String(cell).padStart(11)).join(''))
    console.log('  ' + Object.entries(hits).sort((a, b) => b[1] - a[1]).slice(0, 18).map(([name, n]) => `${name} ${percent(n, all)}`).join(', '))
  }
} finally {
  rmSync(folder, { recursive: true })
}
report.load.push(load())
if (options.save) save(options.save, JSON.stringify(report, null, 1))
