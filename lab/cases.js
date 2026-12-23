// What the trace check runs: the generated cartridges, then every recording.
// Private ROMs are found by the SHA-1 of the cartridge file, unpacked if it
// is in a ZIP archive.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discCases } from '../checks/discs.js'
import { scenes } from '../checks/scenes.js'
import { extract, isZip } from '../web/zip.js'
import { expand, sha1 } from './trace.js'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const recordings = join(root, 'recordings')
export const expectedFile = join(root, 'checks/expected.json')
export const romFolder = process.env.GENC_ROMS ?? join(root, 'roms')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))

export async function roms() {
  const found = new Map()
  if (!existsSync(romFolder)) return found
  for (const name of readdirSync(romFolder).sort()) {
    if (!/\.(md|gen|bin|smd|68k|sgd|zip)$/i.test(name)) continue
    let bytes = new Uint8Array(readFileSync(join(romFolder, name)))
    try {
      if (isZip(bytes)) ({ bytes } = await extract(bytes))
    } catch {
      continue
    }
    found.set(sha1(bytes), bytes)
  }
  return found
}

function expecting(list) {
  const expected = existsSync(expectedFile) ? json(expectedFile) : {}
  return list.map(({ name, image, region, frames }) => ({ name, image, region, frames, expected: expected[name] }))
}
export const generated = () => expecting(scenes)
// Not among cases(), because the benchmarks only know cartridges.
export const discs = () => expecting(discCases())

// A recording without its ROM has no image. One that the player made from a
// running game has a state, and one with direct pointing has writes to work
// RAM. The oracle can do neither, only the player can replay those.
export async function cases() {
  const images = await roms()
  const files = existsSync(recordings) ? readdirSync(recordings).filter((name) => name.endsWith('.json')).sort() : []
  return [
    ...generated(),
    ...files.map((file) => {
      const { name, sha1, region, pads, writes, state, expected } = json(join(recordings, file))
      const only = state ? 'it starts from a save state, not from power-on' : writes ? 'it has direct pointing in it' : undefined
      return { name, file, sha1, region, only, frames: expand(pads), expected, image: images.get(sha1) }
    }),
  ]
}
