// Says whether the shipped sources behave like the oracle: the pristine core
// with the COMPAT patches of build.py, which change behaviour on purpose.
//   node lab/check.js [names]    build/site and its probe against the oracle
//   --trial                      the patch built by build.py --trial instead
//   --platform                   the oracle's sources as Wasm against the native build
//   --wide                       the same as without, in widescreen: all but the picture has to match
// What COMPAT changes, checked against lab/compat.js:
//   --pristine                   the pristine core against the oracle
//   --without                    build.py --without NAME against the oracle
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { cases, discs, romFolder, root } from './cases.js'
import { compat } from './compat.js'
import { plays } from './plays.js'
import { PUBLIC, STREAMS, boot, compare, digest, drift, hex, native, probeFrame, publicFrame } from './trace.js'

const ORACLE = 'build/m1/reference'
const ORACLE_WASM = { file: 'build/m1/reference.wasm', probe: true }

// The shipped module is judged through its own exports. The probe is the same
// source with a view of the hidden streams.
function candidates({ trial, platform }) {
  if (platform) return [ORACLE_WASM]
  if (trial) return [{ file: 'build/trial/player.wasm' }, { file: 'build/trial/probe.wasm', probe: true }]
  return [{ file: 'build/site/player.wasm' }, { file: 'build/m1/probe.wasm', probe: true }]
}

// The builds that leave COMPAT patches out, with the list of those they have.
const older = ({ pristine }) =>
  pristine ? { file: 'build/m1/pristine', kept: [] } : { file: 'build/without/reference', kept: json('build/without/compat.json') }
const json = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'))

// Where another native build parts from the oracle: the first frame of each stream.
async function changes(item, options) {
  const [now, then] = await Promise.all(
    [ORACLE, older(options).file].map((file) => native(join(root, file), item.image, item.region, item.frames)),
  )
  const width = STREAMS.length
  const first = STREAMS.map((stream, s) => {
    for (let frame = 0; frame < item.frames.length; frame++)
      if (now.rows[frame * width + s] !== then.rows[frame * width + s]) return { stream, frame: frame + 1 }
  })
  let frames = 0
  for (let at = 0; at < now.rows.length; at += width)
    if (STREAMS.some((_, s) => now.rows[at + s] !== then.rows[at + s])) frames++
  return { first: first.filter(Boolean), frames }
}

async function judge(item, options) {
  const { loaded, rows } = await native(join(root, ORACLE), item.image, item.region, item.frames)
  const run = ({ file, probe }) => {
    const player = boot(new WebAssembly.Module(readFileSync(join(root, file))), item.image, item.region)
    if (player.loaded !== loaded) return { frame: 0, trap: `region ${player.loaded}, not ${loaded}`, streams: [] }
    const step = probe ? probeFrame : publicFrame
    if (!options.wide) return compare((...pads) => step(player.core, ...pads), item.frames, rows)
    player.core.set_widescreen(1)
    let at = 0
    let wider = 0
    const failure = compare((...pads) => {
      const [picture, ...others] = step(player.core, ...pads)
      const expected = rows[at++ * STREAMS.length]
      if (picture !== expected) wider++
      return [expected, ...others]
    }, item.frames, rows)
    return failure ?? (wider ? undefined : { frame: item.frames.length, trap: 'every picture is as without widescreen', streams: [] })
  }
  const failures = candidates(options).flatMap((candidate) => {
    const failure = run(candidate)
    return failure ? [{ file: candidate.file, ...failure }] : []
  })
  const distinct = STREAMS.map((_, s) => {
    const seen = new Set()
    for (let i = s; i < rows.length; i += STREAMS.length) seen.add(rows[i])
    return seen.size
  })
  return {
    failures,
    distinct,
    // Only asked after a failure: is it the patch, or the platform?
    platform: failures.length && !options.platform ? run(ORACLE_WASM) : undefined,
    drift: item.expected && drift(item.expected, digest(rows)),
  }
}

const differential = ({ pristine, without }) => pristine || without

function stale(options) {
  const built = [ORACLE, 'build/m1/compat.json']
  if (differential(options)) built.push(options.pristine ? 'build/m1/pristine' : 'build/without/reference')
  else built.push(ORACLE_WASM.file, ...candidates(options).map(({ file }) => file))
  const missing = built.find((file) => !existsSync(join(root, file)))
  if (missing) return `${missing} is missing`
  const folder = (path) => readdirSync(join(root, path)).map((name) => `${path}/${name}`)
  const sources = ['build.py', 'lab/probe.c', 'lab/host.h', 'checks/cpu/wasm-types.h', ...folder('core'), ...folder('patches')]
  const time = (file) => statSync(join(root, file)).mtimeMs
  const oldest = built.reduce((a, b) => (time(a) <= time(b) ? a : b))
  const newer = sources.find((file) => time(file) > time(oldest))
  return newer && `${newer} is newer than ${oldest}`
}

// Prints what COMPAT did to a case. Returns whether lab/compat.js expects that.
function reportChange(item, { first, frames }, dropped) {
  const causes = dropped.filter((name) => compat[name]?.cases.includes(item.name))
  const changed = first.length > 0
  const head = `${item.name.padEnd(18)} ${String(item.frames.length).padStart(5)} frames, `
  if (!changed) console.log(`${causes.length ? 'FAIL' : 'same'} ${head}no difference${causes.length ? `, although ${causes.join(' and ')} should make one` : ''}`)
  else {
    const start = Math.min(...first.map(({ frame }) => frame))
    console.log(`${causes.length ? 'diff' : 'FAIL'} ${head}differs from frame ${start} on, in ${frames} frames`)
    console.log(`     first in: ${first.map(({ stream, frame }) => `${stream} ${frame}`).join(', ')}`)
    for (const name of causes) console.log(`     ${name}: ${compat[name].what}`)
    if (!causes.length) console.log('     No patch in lab/compat.js claims this. Find out why, then list it there or mend the patch.')
  }
  return changed === causes.length > 0
}

function report(item, { failures, platform, drift, distinct }) {
  const lines = []
  for (const { file, frame, trap, streams } of failures) {
    lines.push(`FAIL ${item.name}: ${file} differs at frame ${frame} of ${item.frames.length}`)
    if (trap) lines.push(`     ${trap}`)
    for (const { stream, expected, actual } of streams)
      lines.push(`     ${stream.padEnd(8)} oracle ${hex(expected)}  build ${hex(actual)}`)
  }
  if (failures.length && platform) lines.push(`     The oracle built as Wasm differs too, at frame ${platform.frame}. Suspect the platform.`)
  else if (platform === undefined && failures.length)
    lines.push('     The oracle built as Wasm matches, so the change is in PATCHES.')
  if (drift?.stream)
    lines.push(
      `FAIL ${item.name}: the oracle left its expected hashes between frames ${drift.from} and ${drift.to}`,
      `     ${drift.stream.padEnd(8)} expected ${drift.expected}  oracle ${drift.actual}`,
    )
  else if (drift) lines.push(`FAIL ${item.name}: expected ${drift.frames[0]} frames, ran ${drift.frames[1]}`)
  if (!lines.length) {
    const notes = item.expected ? '' : '  (no expected hashes)'
    lines.push(`ok   ${item.name.padEnd(16)} ${String(item.frames.length).padStart(5)} frames, ${distinct[0]} pictures, ${distinct[1]} sounds${notes}`)
  }
  console.log(lines.join('\n'))
}

if (!isMainThread) {
  parentPort.on('message', async (item) => {
    try {
      parentPort.postMessage(await (differential(workerData) ? changes : judge)(item, workerData))
    } catch (error) {
      parentPort.postMessage({ error: error.message })
    }
  })
} else {
  const { values: options, positionals: names } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(['trial', 'platform', 'wide', 'pristine', 'without'].map((name) => [name, { type: 'boolean' }])),
  })
  const problem = stale(options)
  if (problem) {
    const also = options.trial ? ' and python3 build.py --trial again' : options.without ? ' and python3 build.py --without again' : ''
    console.error(`${problem}. Run npm run m1:build${also}.`)
    process.exit(2)
  }
  const applied = json('build/m1/compat.json')
  const strangers = applied.filter((name) => !compat[name])
  if (strangers.length) {
    console.error(`lab/compat.js does not say what ${strangers.join(', ')} should change.`)
    process.exit(2)
  }
  const wanted = ({ name }) => !names.length || names.includes(name)
  const found = [...(await cases()), ...discs()]
  const known = found.filter(({ only }) => !only)
  for (const { name, only } of found.filter((item) => item.only && wanted(item))) console.log(`skip ${name}: ${only}`)
  const all = known.filter(wanted)
  const unmade = plays.filter((play) => wanted(play) && !known.some(({ name }) => name === play.name))
  for (const { name } of unmade) console.log(`skip ${name}: not recorded yet, npm run m1:record needs its ROM in ${romFolder}`)
  const unknown = names.filter((name) => !unmade.some((play) => play.name === name))
    .filter((name) => !all.some((item) => item.name === name))
  if (unknown.length) {
    console.error(`No case called ${unknown.join(', ')}`)
    process.exit(2)
  }
  const present = all.filter(({ image }) => image)
  const results = new Map()
  // Longest first, reported in order.
  const queue = present.toSorted((a, b) => b.frames.length - a.frames.length)
  await Promise.all(
    Array.from({ length: Math.min(queue.length, availableParallelism()) }, async () => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { ...options } })
      for (let item; (item = queue.shift()); ) {
        const result = await new Promise((resolve) => {
          worker.once('message', resolve)
          worker.postMessage(item)
        })
        results.set(item.name, result)
      }
      await worker.terminate()
    }),
  )
  let failed = 0
  if (differential(options)) {
    const { file, kept } = older(options)
    const dropped = applied.filter((name) => !kept.includes(name))
    for (const item of present) {
      const result = results.get(item.name)
      if (result.error) console.log(`FAIL ${item.name}: ${result.error}`)
      if (result.error || !reportChange(item, result, dropped)) failed++
    }
    const changed = present.filter(({ name }) => results.get(name).first?.length).length
    console.log(`${changed} of ${present.length} cases changed, ${failed} not as lab/compat.js says`)
    console.log(`oracle ${ORACLE} (${applied.join(', ')}), compared with ${file} (${kept.join(', ') || 'no patches'})`)
    process.exit(failed || !present.length ? 1 : 0)
  }
  for (const item of present) {
    const result = results.get(item.name)
    if (result.error) console.log(`FAIL ${item.name}: ${result.error}`)
    else report(item, result)
    if (result.error || result.failures.length || result.drift) failed++
  }
  const absent = all.filter(({ image }) => !image)
  for (const { name, sha1 } of absent) console.log(`skip ${name}: no ROM with SHA-1 ${sha1} in ${romFolder}`)
  const frames = present.reduce((sum, item) => sum + item.frames.length, 0)
  const judged = candidates(options).map(({ file, probe }) => `${file} (${probe ? STREAMS.length : PUBLIC} streams)`).join(', ')
  console.log(`${present.length - failed} of ${present.length} cases match over ${frames} frames, ${absent.length + unmade.length} skipped`)
  console.log(`oracle ${ORACLE}, judged ${judged}`)
  process.exitCode = failed || !present.length ? 1 : 0
}
