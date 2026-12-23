// A player with a pointer, for tests: a session whose frames take what
// web/pointing.js makes of it, the way the page does.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { find, pointing } from '../web/pointing.js'
import { publicFrame } from '../web/recording.js'
import { session } from '../web/session.js'
import { cases, root } from '../lab/cases.js'
import { sha1 } from '../lab/trace.js'
import { aimer } from './scenes.js'

export const site = resolve(root, process.env.GENC_SITE ?? 'build/site')
export const module = new WebAssembly.Module(readFileSync(join(site, 'player.wasm')))
export const catalog = JSON.parse(readFileSync(join(root, 'profiles/catalog.json'), 'utf8'))
export const lemmings = (await cases()).find(({ name }) => name === 'lemmings')

// For the cartridge aimer() of scenes.js.
export const testImage = aimer()
export const testProfile = {
  name: 'Pointing test',
  mode: 'The game, not its title',
  sha1: sha1(testImage),
  guard: [{ address: '0100', equals: '1234' }],
  x: { address: '0200', type: 'uint16', min: 0, max: 312 },
  y: { address: '0212', type: 'fixed8.8', min: 0, max: 216 },
  display: { width: 320, height: 224, offsetX: 4, offsetY: 4, scaleX: 1, scaleY: 1 },
  button: 'C',
  clickFrames: 4,
  edges: ['Left', 'Right'],
  menus: [{ guard: [{ address: '0100', equals: '0000' }], button: 'Start' }],
}

export function hand(image, profiles, options) {
  const core = new WebAssembly.Instance(module).exports
  const game = session(core, options)
  const digest = sha1(image)
  if (!game.open(image, digest, 0)) throw Error('The module rejected the ROM')
  const profile = profiles && find(profiles, digest)
  const input = profile && pointing(profile)
  const ram = () => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)
  const self = {
    core,
    game,
    input,
    ram,
    frames: 0,
    written: 0,
    word: (at) => ram()[(at & 0xffff) >> 1],
    byte: (at) => (self.word(at) >> (at & 1 ? 0 : 8)) & 255,
    run(count, port1 = 0, port2 = 0) {
      for (; count > 0; count--) {
        const { pads = 0, writes = [] } = input?.frame(ram(), core.frame_width(), core.frame_height()) ?? {}
        self.written += writes.length
        self.frames++
        if (!game.frame(port1 | pads, port2, writes)) return false
      }
      return true
    },
    aim(x, y, margin) {
      input.aim({ x, y, margin })
    },
    // As a mouse does it: there, down for `held` frames, up.
    click(x, y, held = 3, button = 'C') {
      self.aim(x, y)
      input.press(button, 1, { x, y })
      self.run(held)
      input.release(1)
      self.run(20)
    },
    // Hashes of the picture and of work RAM.
    hashes() {
      const [video, , memory] = publicFrame({ ...core, run_frame: () => 0 }, 0, 0)
      return [video, memory]
    },
  }
  return self
}

// Through title and intro into the first level, by clicks alone.
export function lemmingsLevel() {
  const player = hand(lemmings.image, catalog)
  for (let i = 0; player.word(0xf9dc) !== 0x29ba; i++) {
    if (i === 20) throw Error('No level')
    player.run(100)
    player.click(100, 100)
  }
  player.run(40)
  return player
}
