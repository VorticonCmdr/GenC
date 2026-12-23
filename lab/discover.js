// Drafts a pointing profile from a recording, see docs/m6.md.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parse } from '../web/recording.js'
import { cases, root } from './cases.js'
import { discover, guards } from './discovery.js'
import { expand, sha1 } from './trace.js'

const help = `Usage: npm run discover -- --case NAME [options]
   or: npm run discover -- --rom FILE --recording FILE [options]
  --frame N         Look at the cursor after frame N (default: the last)
  --hold N          Hold each direction for 4 to 60 frames (default: 16)
  --out FILE        Write the draft to a new file
  --check FILE      Test a profile, or a catalog that has one for this ROM
  --inside A-B,C-D  Instead list words of work RAM that tell these frames
  --outside E-F     from these, as candidates for a guard`

async function main() {
  const names = ['case', 'rom', 'recording', 'frame', 'hold', 'out', 'check', 'inside', 'outside']
  const { values } = parseArgs({ options: { ...Object.fromEntries(names.map((name) => [name, { type: 'string' }])), help: { type: 'boolean' } } })
  let item
  if (values.case && !values.rom && !values.recording) {
    item = (await cases()).find(({ name }) => name === values.case)
    if (!item) throw Error(`There is no case ${values.case}.`)
    if (!item.image) throw Error(`The ROM of ${values.case} is not in roms/.`)
  } else if (values.rom && values.recording && !values.case) {
    const { pads, ...rest } = parse(readFileSync(values.recording, 'utf8'))
    item = { ...rest, frames: expand(pads), image: new Uint8Array(readFileSync(values.rom)) }
    if (sha1(item.image) !== item.sha1) throw Error('The recording was made with another cartridge.')
  } else return console.log(help)
  if (item.state || item.writes || item.only) throw Error('This needs a recording from power-on that has no direct pointing in it.')
  const module = new WebAssembly.Module(readFileSync(join(resolve(root, process.env.GENC_SITE ?? 'build/site'), 'player.wasm')))
  if (values.inside || values.outside) {
    const ranges = (text = '') => text.split(',').filter(Boolean).map((range) => range.split('-').map(Number))
    const found = guards(module, item, ranges(values.inside), ranges(values.outside))
    console.log(found.map(({ address, equals }) => `${address} = ${equals}`).join('\n'))
    return console.log(`${found.length} words`)
  }
  const number = (text) => (text === undefined ? undefined : Number(text))
  let profile
  if (values.check) {
    const file = JSON.parse(readFileSync(values.check, 'utf8'))
    profile = file.profiles ? file.profiles.find((one) => one.sha1 === sha1(item.image)) : file.candidate ?? file
    if (!profile) throw Error('The catalog has no profile for this cartridge.')
  }
  const result = discover(module, item, { frame: number(values.frame), hold: number(values.hold), profile })
  if (values.check) return console.log(`The profile repeats four movements at frame ${result.evidence.frame}. Clicks, limits and other screens still need tests of their own.`)
  const text = JSON.stringify(result, null, 2) + '\n'
  if (!values.out) return console.log(text)
  writeFileSync(values.out, text, { flag: 'wx' })
  console.log(`Wrote the draft ${values.out}`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
