// Widescreen draws more columns and changes nothing else. All recordings in
// full: node lab/check.js --wide
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { cases, generated } from '../lab/cases.js'
import { boot, publicFrame, sha1 } from '../lab/trace.js'
import { session } from '../web/session.js'
import { loadState, saveState } from '../web/state.js'
import { counter } from './scenes.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))
const scenes = generated()
const games = (await cases()).filter((item) => item.sha1 && item.image)
const blocked = 'private ROMs or recordings are absent'
const [stage, pal, interlace] = scenes
const MARGIN = 56
const RAMS = [36, 36 + 0x22000] // of the 68000, the VDP and the Z80, in a state

const start = (item, wide = 1) => {
  const { core } = boot(module, item.image, item.region)
  core.set_widescreen(wide)
  return core
}
const row = (core, y, from, to) => {
  const pixels = new Uint32Array(core.memory.buffer, core.framebuffer() + y * core.frame_stride() * 4, core.frame_stride())
  return pixels.slice(from, to).join()
}
const colours = (core, from, to) => new Set(Array.from({ length: core.frame_height() }, (_, y) => row(core, y, from, to).split(',')).flat()).size
const shape = (core) => [core.frame_width(), core.frame_height(), core.frame_stride(), core.frame_margin()]
const picture = (core) => sha1(new Uint8Array(core.memory.buffer, core.framebuffer(), core.frame_stride() * core.frame_height() * 4))

function parallel(item, frames) {
  const [plain, wide] = [start(item, 0), start(item)]
  let other = 0
  frames.forEach((pads, i) => {
    const [a, b] = [plain, wide].map((core) => publicFrame(core, ...pads))
    assert.deepEqual([...b].slice(1), [...a].slice(1), `${item.name}, frame ${i + 1}`)
    other += a[0] !== b[0]
    if (i % 250 !== 249) return
    const [c, d] = [plain, wide].map((core) => Buffer.from(saveState(core).subarray(...RAMS)))
    assert.ok(c.equals(d), `${item.name}, video RAM after frame ${i + 1}`)
  })
  assert.ok(other, item.name)
}

test('the scenes run the same in widescreen', () => {
  for (const item of scenes) parallel(item, item.frames)
})

test('recorded games run the same in widescreen', { skip: !games.length && blocked }, () => {
  for (const item of games) parallel(item, item.frames.slice(0, 1500))
})

test('there are 56 more columns on either side, in every mode', () => {
  for (const [item, width, height] of [[stage, 320, 224], [pal, 256, 240], [interlace, 320, 448]]) {
    const core = start(item, 0)
    for (let i = 0; i < 60; i++) core.run_frame(0, 0)
    assert.deepEqual(shape(core), [width, height, 320, 0], item.name)
    core.set_widescreen(1)
    assert.deepEqual(shape(core), [width + MARGIN * 2, height, 320 + MARGIN * 2, MARGIN], item.name)
    // Black until the next frame.
    assert.equal(colours(core, 0, MARGIN), 1, item.name)
    core.run_frame(0, 0)
    for (const from of [0, width + MARGIN]) assert.ok(colours(core, from, from + MARGIN) > 3, `${item.name}, column ${from}`)
  }
})

test('switching it moves the picture and spoils none', () => {
  for (const item of [stage, pal, interlace]) {
    const [plain, core] = [start(item, 0), start(item, 0)]
    for (let i = 0; i < 90; i++) {
      const before = picture(core)
      if (i % 9 === 3) {
        const [width, height] = shape(core)
        const rows = (from) => Array.from({ length: height }, (_, y) => row(core, y, from, from + width)).join()
        const was = rows(0)
        core.set_widescreen(1)
        core.set_widescreen(1)
        assert.equal(rows(MARGIN), was)
      }
      if (i % 9 === 6) core.set_widescreen(0)
      if (i % 9 === 0) assert.equal(picture(core), before)
      for (const console of [plain, core]) console.run_frame(...item.frames[i])
      if (i % 9 < 3 || i % 9 > 5) assert.equal(picture(core), picture(plain), `${item.name}, frame ${i}`)
    }
  }
})

test('states and rewind work with and without it', () => {
  for (const item of [stage, pal, interlace]) {
    const cores = [start(item, 0), start(item)]
    for (const core of cores) for (let i = 0; i < 70; i++) core.run_frame(...item.frames[i])
    const states = cores.map(saveState)
    for (const [i, state] of states.entries())
      for (const [j, core] of cores.entries()) {
        // The setting stays. The picture fits it, and then the game goes on.
        const before = shape(core)
        loadState(core, state)
        assert.deepEqual(shape(core), before)
        if (i === j) assert.ok(Buffer.from(saveState(core)).equals(state))
        const reference = start(item, j)
        for (let n = 0; n < 70; n++) reference.run_frame(...item.frames[n])
        for (let n = 70; n < 90; n++) {
          core.run_frame(...item.frames[n])
          reference.run_frame(...item.frames[n])
          assert.equal(picture(core), picture(reference), `${item.name}, state ${i} in ${j}, frame ${n}`)
        }
      }
    const { exports: core } = new WebAssembly.Instance(module)
    const game = session(core)
    game.open(item.image, sha1(item.image), 0)
    game.wide = true
    const seen = []
    for (let i = 0; i < 80; i++) {
      game.frame(...item.frames[i])
      seen.push(picture(core))
    }
    for (const back of [1, 7, 20]) {
      game.rewind(back)
      seen.length -= back
      assert.equal(picture(core), seen.at(-1), `${item.name}, ${back} back`)
    }
  }
})

test('recordings do not know about it', () => {
  const opened = (wide) => {
    const { exports: core } = new WebAssembly.Instance(module)
    const game = session(core)
    game.open(stage.image, sha1(stage.image), 0)
    game.wide = wide
    return { core, game }
  }
  const margin = (wide) => (wide ? MARGIN : 0)
  const made = [false, true].map((wide) => {
    const { core, game } = opened(wide)
    return [true, false].map((powerOn) => {
      game.record(powerOn)
      assert.equal(core.frame_margin(), 0)
      for (let i = 0; i < 130; i++) game.frame(...stage.frames[i])
      const recording = game.stop('test')
      assert.equal(core.frame_margin(), margin(wide))
      for (let i = 0; i < 30; i++) game.frame(...stage.frames[i])
      return recording
    })
  })
  // A state also has the last picture, which may show a sprite more.
  const [plain, wide] = made.map((list) => list.map(({ state, ...rest }) => rest))
  assert.deepEqual(wide, plain)
  for (const wide of [false, true])
    for (const recording of made.flat()) {
      const { core, game } = opened(wide)
      game.replay(recording)
      while (game.frame(0, 0));
      assert.deepEqual([game.progress.checked, game.progress.parted], [true, undefined])
      game.stop()
      assert.equal(core.frame_margin(), margin(wide))
    }
})

test('a cartridge opened in widescreen starts in it', () => {
  const core = start({ image: counter(), region: 0 })
  const image = counter()
  new Uint8Array(core.memory.buffer, core.rom_buffer(), image.length).set(image)
  assert.ok(core.load_rom(image.length, 0))
  core.run_frame(0, 0)
  assert.equal(core.frame_margin(), MARGIN)
  assert.equal(core.frame_width() - MARGIN * 2, 256)
})
