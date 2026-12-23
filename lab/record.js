// Writes recordings/*.json from lab/plays.js and refreshes expected hashes.
// The hashes come from the oracle, never from a patched build.
//   node lab/record.js [names]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cases, discs, expectedFile, generated, recordings, romFolder, roms, root } from './cases.js'
import { plays } from './plays.js'
import { compress, digest, drift, expand, native } from './trace.js'

const names = process.argv.slice(2)
const wanted = ({ name }) => !names.length || names.includes(name)

async function hashes(name, image, region, frames, before) {
  const { rows } = await native(join(root, 'build/m1/reference'), image, region, frames)
  const after = digest(rows)
  const change = before && drift(before, after)
  const note = !before ? 'new' : !change ? 'unchanged' : change.stream ? `changed from frame ${change.from} on` : 'new length'
  console.log(`${name.padEnd(16)} ${String(frames.length).padStart(5)} frames, ${note}`)
  return after
}

const expected = existsSync(expectedFile) ? JSON.parse(readFileSync(expectedFile, 'utf8')) : {}
for (const { name, image, region, frames } of [...generated(), ...discs()].filter(wanted))
  expected[name] = await hashes(name, image, region, frames, expected[name])
writeFileSync(expectedFile, JSON.stringify(expected, null, 1) + '\n')

mkdirSync(recordings, { recursive: true })
const images = await roms()
// Recordings made by hand or in the player keep their pads.
const handmade = (await cases())
  .filter(({ name, sha1, only }) => sha1 && !only && !plays.some((play) => play.name === name))
  .map(({ file }) => ({ ...JSON.parse(readFileSync(join(recordings, file), 'utf8')), file }))
for (const item of [...plays, ...handmade].filter(wanted)) {
  const { name, sha1, reaches, region = 0 } = item
  const image = images.get(sha1)
  if (!image) {
    console.log(`${name.padEnd(16)} skipped, no ROM with SHA-1 ${sha1} in ${romFolder}`)
    continue
  }
  const file = join(recordings, item.file ?? name + '.json')
  const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).expected : undefined
  const pads = item.frames ? compress(item.frames()) : item.pads
  const after = await hashes(name, image, region, expand(pads), before)
  writeFileSync(file, JSON.stringify({ name, sha1, region, reaches, pads, expected: after }) + '\n')
}
