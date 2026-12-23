// How often things happen in a frame. Runs build/lab/count.wasm in Node, as
// counts do not depend on the engine. Hashes still have to match the oracle.
//   node lab/count.js [cases] [--save m5-data/counts]
// What the CPUs do must not depend on PATCHES, so the same counts are taken
// from the oracle's sources, the pristine core plus COMPAT. A difference means
// that a neutral patch opened a path without a hook of lab/instrument.patch,
// and it is an error.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { cases, romFolder, root } from './cases.js'
import { save } from './chrome.js'
import { PUBLIC, STREAMS, boot, native, publicFrame } from './trace.js'

const { values: options, positionals: names } = parseArgs({ allowPositionals: true, options: { save: { type: 'string' } } })
// Keep in step with lab/instrument.h.
const SINGLE = ['aborts', 'm68kSyncs', 'm68kEntries', 'm68kInstructions', 'z80Syncs', 'z80Instructions', 'z80Reads', 'z80Writes',
  'fmSyncs', 'fmBatches', 'fmFrames', 'psgBatches', 'psgSamples',
  'streamReads', 'm68kDirect', 'm68kSkipped', 'fmSilentOperators', 'fmIdleOperators', 'fmIdleChannels', 'psgSilentSamples',
  'lines', 'linesWithoutSprites', 'spriteCacheFills', 'tiles', 'blankTiles']
const BUS = ['reads', 'writes', 'dmaReads', 'z80WindowReads', 'z80WindowWrites']
const AREAS = ['rom', 'rom2', 'high', 'z80', 'io', 'control', 'vdp', 'ram']
const INVARIANT = [...['aborts', 'm68kInstructions', 'z80Instructions', 'z80Reads', 'z80Writes'].map((key) => SINGLE.indexOf(key)),
  ...Array.from({ length: BUS.length * AREAS.length }, (_, i) => SINGLE.length + i)]
const label = (i) => SINGLE[i] ?? `${BUS[Math.floor((i - SINGLE.length) / AREAS.length)]} ${AREAS[(i - SINGLE.length) % AREAS.length]}`

const [module, oracle] = ['count', 'sjlj-count'].map((name) => new WebAssembly.Module(readFileSync(join(root, `build/lab/${name}.wasm`))))

function run(module, { name, image, region, frames }, rows) {
  const { core } = boot(module, image, region)
  const counts = () => new Uint32Array(core.memory.buffer, core.counters(), SINGLE.length + BUS.length * AREAS.length)
  // Loading resets the CPUs, which reads the vectors.
  let last = counts().slice()
  const totals = new Float64Array(last.length)
  let peakEntries = 0, abortedFrames = 0
  frames.forEach((pads, frame) => {
    const seen = publicFrame(core, ...pads)
    for (let s = 0; s < PUBLIC; s++)
      if (seen[s] !== rows[frame * STREAMS.length + s]) throw Error(`${name}: ${STREAMS[s]} is wrong at frame ${frame + 1}`)
    const now = counts().slice()
    now.forEach((value, i) => (totals[i] += (value - last[i]) >>> 0))
    peakEntries = Math.max(peakEntries, now[2] - last[2])
    if (now[0] !== last[0]) abortedFrames++
    last = now
  })
  return { totals, peakEntries, abortedFrames, opcodes: new Uint32Array(core.memory.buffer, core.opcodes(), 0x10000).slice() }
}

const report = {}
for (const item of await cases()) {
  const { name, image, region, frames } = item
  if (names.length && !names.includes(name)) continue
  if (!image) {
    console.log(`skip ${name}: its ROM is not in ${romFolder}`)
    continue
  }
  const { rows } = await native(join(root, 'build/m1/reference'), image, region, frames)
  const { totals, peakEntries, abortedFrames, opcodes } = run(module, item, rows)
  const before = run(oracle, item, rows)
  for (const i of INVARIANT)
    if (totals[i] !== before.totals[i]) {
      console.error(`FAIL ${name}: ${label(i)} ${totals[i]}, but ${before.totals[i]} in the oracle. Is a hook missing?`)
      process.exitCode = 1
    }
  const mean = (i) => Math.round((totals[i] / frames.length) * 10) / 10
  const row = { frames: frames.length, abortsInAll: totals[0], framesWithAbort: abortedFrames, peakEntries }
  SINGLE.forEach((key, i) => (row[key] = mean(i)))
  BUS.forEach((kind, k) => {
    const at = SINGLE.length + k * AREAS.length
    row[kind] = Object.fromEntries(AREAS.map((area, i) => [area, mean(at + i)]).filter(([, n]) => n))
    row[kind].all = Math.round(AREAS.reduce((total, _, i) => total + totals[at + i], 0) / frames.length)
  })
  // Opcode words, most frequent first, with their share of all instructions.
  const used = Array.from(opcodes, (n, opcode) => [opcode, n]).filter(([, n]) => n).sort((a, b) => b[1] - a[1])
  const share = (list) => Math.round((1000 * list.reduce((total, [, n]) => total + n, 0)) / totals[3]) / 10
  row.opcodes = { distinct: used.length, top16: share(used.slice(0, 16)), top64: share(used.slice(0, 64)), most: used.slice(0, 16).map(([opcode, n]) => [opcode.toString(16).padStart(4, '0'), share([[0, n]])]) }
  report[name] = row
  console.log(name, JSON.stringify(row))
}
if (options.save) save(options.save, JSON.stringify(report, null, 1))
