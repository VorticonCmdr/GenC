// Google Chrome for the lab, and what a result has to say about its machine.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, release, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright'
import { root } from './cases.js'

export const launch = (headed = false, args = []) => chromium.launch({ channel: 'chrome', headless: !headed, args })
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const load = () => loadavg()[0]
export const machine = () => ({
  cpu: cpus()[0].model,
  cores: cpus().length,
  memory: Math.round(totalmem() / 2 ** 30) + ' GiB',
  system: `${process.platform} ${release()}`,
  node: process.version,
})

// --save FOLDER/NAME. There is no default folder: a milestone keeps its data.
export function save(name, text) {
  if (!/^[\w-]+\/[\w-]+$/.test(name)) throw Error('--save takes a folder of docs and a name, such as m5-data/profile')
  const file = `docs/${name}.json`
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text + '\n')
  console.log(`wrote ${file}`)
}

export const sum = (list) => list.reduce((a, b) => a + b, 0)
export function quantile(list, q) {
  const sorted = [...list].sort((a, b) => a - b)
  const at = (sorted.length - 1) * q
  const low = Math.floor(at)
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low)
}
export const median = (list) => quantile(list, 0.5)
