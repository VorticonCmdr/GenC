// Prints a run that lab/bench.js has saved, as tables for the docs: every build
// against the first one, and against the one before it. Trials are paired, as
// the builds took turns, and in the sums every frame counts once.
//   node lab/steps.js docs/m5-data/steps.json
import { readFileSync } from 'node:fs'
import { median, sum } from './chrome.js'

const { builds, cases, trials, load } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const GENERATED = /^(stage|faults|banks|eeprom|mouse)/
const groups = [
  ['all cases', cases],
  ['recordings', cases.filter(({ name }) => !GENERATED.test(name))],
  ['generated', cases.filter(({ name }) => GENERATED.test(name))],
  ...cases.map((item) => [item.name, [item]]),
].filter(([, items]) => items.length)

// ms a frame of every trial.
const times = (items, build) =>
  Array.from({ length: trials }, (_, trial) => {
    const rows = items.map(({ runs }) => runs[trial].find(({ name }) => name === build))
    return sum(rows.flatMap((row) => row.times)) / sum(rows.flatMap((row) => row.frames))
  })
const spread = (list, digits) => `${median(list).toFixed(digits)} (${Math.min(...list).toFixed(digits)} to ${Math.max(...list).toFixed(digits)})`

console.log(`${trials} trials, load ${Math.min(...load).toFixed(1)} to ${Math.max(...load).toFixed(1)}. Median (lowest to highest).\n`)
for (const [title, items] of groups) {
  console.log(`| ${title} | ms/frame | over ${builds[0].name} | over the one before | Bytes |\n|---|---:|---:|---:|---:|`)
  const all = builds.map(({ name }) => times(items, name))
  builds.forEach(({ name, bytes }, i) => {
    const over = (k) => (i ? spread(all[i].map((ms, trial) => all[k][trial] / ms), 3) + '×' : '')
    console.log(`| ${name} | ${spread(all[i], 3)} | ${over(0)} | ${over(i - 1)} | ${bytes} |`)
  })
  console.log()
}
