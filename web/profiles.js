// The pointing profile of the running cartridge, from the catalog that
// build.py puts into the page.
import { find } from './pointing.js'
import { identify } from './storage.js'

// Profiles go by the SHA-1 of the ROM as the console sees it, big-endian and
// without a copier header, so every kind of dump of a cartridge finds its
// profile. For a plain .md or .bin file that is the SHA-1 of the file.
// load_rom() leaves the ROM in its buffer as little-endian words.
export function plain(core, length) {
  const size = length - (length % 0x400 === 512 ? 512 : 0)
  const bytes = new Uint8Array(core.memory.buffer, core.rom_buffer(), size + (size & 1)).slice()
  for (let i = 0; i < bytes.length; i += 2) [bytes[i], bytes[i + 1]] = [bytes[i + 1], bytes[i]]
  return bytes.subarray(0, size)
}

// `length` is that of the file that was loaded last.
export async function profileFor(core, length) {
  const rom = plain(core, length)
  return find(JSON.parse(document.getElementById('profiles').textContent), await identify(rom))
}
