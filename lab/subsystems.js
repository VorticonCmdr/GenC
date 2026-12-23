// Which part of the console a function belongs to. The file comes from
// build/lab/origins.json, so a new function in the core needs no entry here.
// A compiled function also holds what was inlined into it, from any file.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './cases.js'

export const GROUPS = ['68000', '68000 bus', 'Z80', 'Z80 bus', 'Sync', 'Video', 'VDP ports', 'FM', 'PSG', 'Filter', 'Wrapper', 'Exceptions', 'Other']

const map = join(root, 'build/lab/origins.json')
if (!existsSync(map)) {
  console.error('build/lab is missing. Run npm run m1:build, then npm run m1:lab.')
  process.exit(2)
}
const origins = JSON.parse(readFileSync(map, 'utf8'))
const RENDER = /^(Render|UpdateSpriteCache|VDP_(Begin|End)Scanline|VDP_GetCachedSprite|GetHScroll|GetVScroll)/
const BY_NAME = [
  [/^RunInstructions$/, '68000'], // from lab/outline.patch
  [/^(SyncM68k|SyncZ80|SyncMCDM68k|SyncCommon|SyncCPUCommon|SyncPCM|SyncCDDA)/, 'Sync'],
  [/^(SyncFM|GenerateFMAudio|FMCallbackWrapper|fm_requested)$/, 'FM'],
  [/^(SyncPSG|GeneratePSGAudio|psg_requested)$/, 'PSG'],
  [/^(VDPReadCallback|VDPDMATransferBeginCallback|colour_updated)$/, 'VDP ports'],
  [/^(__wasm_(setjmp|setjmp_test|longjmp)|_?sig(set|long)jmp.*|_?_?(set|long)jmp.*)$/, 'Exceptions'],
]
const BY_FILE = [
  [/clown68000/, '68000'], [/clownz80/, 'Z80'], [/bus-main-m68k|io-port|controller|\blog\.c/, '68000 bus'], [/bus-z80/, 'Z80 bus'],
  [/fm(-\w+)?\.c/, 'FM'], [/psg/, 'PSG'], [/low-pass/, 'Filter'], [/player\.c/, 'Wrapper'],
  [/clownmdemu\.c|sync\.c|bus-common/, 'Sync'],
]

export const LIBRARY = /^_?(mem(set|cpy|move)|_?platform_mem\w+)/
export function group(name) {
  const bare = name.replace(/\.(command_export|\d+|cold.*)$/, '')
  const named = BY_NAME.find(([pattern]) => pattern.test(bare))
  if (named) return named[1]
  const [file] = origins[bare] ?? []
  if (!file) return 'Other'
  if (file.endsWith('vdp.c')) return RENDER.test(bare) ? 'Video' : 'VDP ports'
  return BY_FILE.find(([pattern]) => pattern.test(file))?.[1] ?? 'Other'
}
