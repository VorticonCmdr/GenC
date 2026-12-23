// Judges builds of build/lab like m1:check judges a trial: every case, every
// stream, against the oracle. Only builds with a probe can be judged, which
// are the FLAGS of build.py and the patches of `build.py --lab --trial`.
//   node lab/check_lab.js o3 lto
// They take the place of build/trial for the time of the check.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './cases.js'

const names = process.argv.slice(2)
const lab = (name) => join(root, `build/lab/${name}.wasm`)
if (!names.length || !names.every((name) => existsSync(lab(name)) && existsSync(lab(`${name}-probe`)))) {
  console.error('Name builds of build/lab that have a probe beside them')
  process.exit(2)
}
const [trial, kept] = ['build/trial', 'build/trial-kept'].map((path) => join(root, path))
if (existsSync(kept)) throw Error(`${kept} is left from a check that was cut short. Move it back to build/trial.`)
if (existsSync(trial)) renameSync(trial, kept)
try {
  for (const name of names) {
    mkdirSync(trial, { recursive: true })
    // With their times, so that m1:check still notices a stale build.
    cpSync(lab(name), join(trial, 'player.wasm'), { preserveTimestamps: true })
    cpSync(lab(`${name}-probe`), join(trial, 'probe.wasm'), { preserveTimestamps: true })
    console.log(`== ${name}`)
    if (spawnSync(process.execPath, [join(root, 'lab/check.js'), '--trial'], { stdio: 'inherit' }).status) process.exitCode = 1
    rmSync(trial, { recursive: true })
  }
} finally {
  rmSync(trial, { recursive: true, force: true })
  if (existsSync(kept)) renameSync(kept, trial)
}
