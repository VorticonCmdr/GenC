// Save states, rewind, battery RAM and recordings, on the shipped module and
// the page's own modules. The recorded private games join in if their ROMs
// are there. Nothing from them is written anywhere.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { cases, generated } from '../lab/cases.js'
import { bits, steps } from '../lab/pads.js'
import { STREAMS, boot, compress, digest, drift, expand, publicFrame, sha1 } from '../lab/trace.js'
import { history } from '../web/history.js'
import { finish, mixWords } from '../web/recording.js'
import { read, session, write } from '../web/session.js'
import { loadState, pack, saveState, unpack } from '../web/state.js'
import { counter, stage } from './scenes.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))
const scenes = generated()
const games = (await cases()).filter((item) => item.sha1 && item.image)
const fresh = () => new WebAssembly.Instance(module).exports
const blocked = 'private ROMs or recordings are absent'

const hashes = (core, frames) => frames.map((pads) => publicFrame(core, ...pads).join())
// What is on display now, without running a frame.
const shown = (core) => publicFrame({ ...core, run_frame: () => 0 }, 0, 0).join()
const same = (actual, expected, what) => {
  const at = expected.findIndex((row, i) => row !== actual[i])
  assert.ok(at < 0 && actual.length === expected.length, `${what}: frame ${at + 1} differs`)
}
function noise(seed) {
  let state = seed
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 8) % limit
  }
}

// Saves at each of `points`, runs on for `length` frames, and expects the
// same frames after loading: in the same console and in another one.
function roundTrips(item, points, length) {
  const { core } = boot(module, item.image, item.region)
  const other = boot(module, item.image, item.region).core
  let frame = 0
  let largest = 0
  for (const at of points) {
    for (; frame < at; frame++) core.run_frame(...item.frames[frame])
    const [state, picture] = [saveState(core), shown(core)]
    const frames = item.frames.slice(at, at + length)
    const expected = hashes(core, frames)
    for (const [name, console] of [['same console', core], ['other console', other]]) {
      loadState(console, state)
      assert.equal(shown(console), picture)
      assert.ok(Buffer.from(saveState(console)).equals(state), `${item.name}, ${name}: saved again`)
      same(hashes(console, frames), expected, `${item.name}, ${name}, saved at ${at}`)
    }
    frame = at + frames.length
    largest = Math.max(largest, state.length)
  }
  return largest
}

test('every generated scene continues exactly from a state', () => {
  for (const item of scenes) assert.ok(roundTrips(item, [0, 40, 99, 170, 239], 40) < 0x80000)
})

test('recorded games continue exactly from a state', { skip: !games.length && blocked }, () => {
  for (const item of games) {
    const points = Array.from({ length: 6 }, (_, i) => Math.floor(((i + 0.7) * item.frames.length) / 6.5))
    roundTrips(item, points, 40)
  }
})

test('a state does not carry the pads, but it does carry their six-button phase', () => {
  const core = fresh()
  const image = stage()
  new Uint8Array(core.memory.buffer, core.rom_buffer(), image.length).set(image)
  core.load_rom(image.length, 0)
  for (let i = 0; i < 30; i++) core.run_frame(bits('x+mode'), 0)
  const state = saveState(core)
  const next = publicFrame(core, 0, 0)
  loadState(core, state)
  assert.deepEqual(publicFrame(core, 0, 0), next)
})

function reopened(item, options) {
  const core = fresh()
  const game = session(core, options)
  assert.ok(game.open(item.image, item.sha1 ?? sha1(item.image), item.region))
  return { core, game }
}

// Runs a case with history on. Every now and then it rewinds, and what
// follows must equal the run that never did.
function rewinding(item, length, options, jumps) {
  const plain = boot(module, item.image, item.region).core
  const expected = hashes(plain, item.frames.slice(0, length))
  const { core, game } = reopened(item, options)
  const watched = { ...core, run_frame: game.frame }
  const random = noise(7)
  let at = 0
  let longest = 0
  for (let jump = 0; jump < jumps; jump++) {
    const until = Math.min(at + 20 + random(Math.ceil((2 * length) / jumps)), length)
    for (; at < until; at++) assert.equal(publicFrame(watched, ...item.frames[at]).join(), expected[at], `${item.name}: frame ${at + 1}`)
    const back = game.rewind(1 + random(jump % 3 ? 40 : length))
    longest = Math.max(longest, back)
    at -= back
    // The picture is that of the frame it went back to. The sound is over.
    if (back) assert.deepEqual(shown(core).split(',').filter((_, i) => i !== 1), expected[at - 1].split(',').filter((_, i) => i !== 1), `${item.name}: back at ${at}`)
  }
  for (; at < length; at++) assert.equal(publicFrame(watched, ...item.frames[at]).join(), expected[at], `${item.name}: frame ${at + 1}`)
  return longest
}

test('rewinding and playing the same pads again gives the same frames', () => {
  for (const item of scenes)
    for (const every of [1, 4]) assert.ok(rewinding(item, 300, { every }, 12) > 50)
})

test('rewind stays exact in a ring that has wrapped', () => {
  const longest = rewinding(scenes[0], 600, { budget: 200000 }, 40)
  assert.ok(longest > 40 && longest < 200, `${longest} frames`)
})

test('rewinding recorded games is exact', { skip: !games.length && blocked }, () => {
  for (const item of games) rewinding(item, Math.min(item.frames.length, 2000), {}, 12)
})

test('rewind crosses a reset', () => {
  const { game, core } = reopened(scenes[0])
  const run = (n) => Array.from({ length: n }, () => publicFrame({ ...core, run_frame: game.frame }, 8, 0).join())
  run(50)
  game.reset()
  const expected = run(30)
  assert.equal(game.rewind(30), 30)
  // Back before the reset, which was not a frame of its own.
  const undone = run(30)
  assert.notEqual(undone[29], expected[29])
  assert.equal(game.rewind(20), 20)
  same(run(20), undone.slice(10), 'after the rewind')
  game.reset()
  const [first] = run(1)
  run(9)
  assert.equal(game.rewind(9), 9)
  assert.equal(shown(core).split(',')[2], first.split(',')[2])
})

test('states that are foreign, damaged or cut short change nothing', () => {
  const item = scenes[0]
  const { core, game } = reopened(item)
  for (let i = 0; i < 90; i++) game.frame(...item.frames[i])
  const state = game.save()
  const refuse = (bytes, reason) => {
    assert.throws(() => game.load(bytes), reason)
    assert.ok(Buffer.from(saveState(core)).equals(state))
  }
  const changed = (at, value) => {
    const copy = state.slice()
    copy[at] = value
    return copy
  }
  refuse(new Uint8Array(0), /not a GenC save state/)
  refuse(new Uint8Array(1 << 21), /not a GenC save state/)
  refuse(changed(0, 0), /not a GenC save state/)
  refuse(changed(4, 3), /another version/)
  refuse(changed(4, 5), /another version/)
  refuse(changed(6, 3), /another region/)
  const { game: other } = reopened({ image: counter() })
  other.frame(0, 0)
  refuse(other.save(), /another cartridge/)
  const random = noise(3)
  for (let i = 0; i < 40; i++) refuse(state.slice(0, random(state.length)), /damaged/)
  for (let i = 0; i < 150; i++) {
    const at = 8 + random(state.length - 8)
    refuse(changed(at, state[at] ^ (1 << random(8))), /damaged/)
  }
  // The game goes on as if nothing had happened.
  const plain = boot(module, item.image, item.region).core
  const expected = hashes(plain, item.frames.slice(0, 120))
  same(hashes({ ...core, run_frame: game.frame }, item.frames.slice(90, 120)), expected.slice(90), 'afterwards')
})

test('a forged state cannot crash the module', () => {
  const random = noise(5)
  let accepted = 0
  for (const item of scenes) {
    const { core } = boot(module, item.image, item.region)
    for (let i = 0; i < 60; i++) core.run_frame(...item.frames[i])
    const state = saveState(core)
    const size = core.memory.buffer.byteLength
    for (let round = 0; round < 250; round++) {
      const forged = state.slice()
      // Registers and tables sit between the big memories and the picture.
      for (let i = random(6); i >= 0; i--) forged[139300 + random(6500)] = random(3) ? random(256) : 255
      const words = new Uint32Array(forged.buffer)
      words[3] = finish(mixWords(forged.length - 16, words.subarray(4)))
      try {
        loadState(core, forged)
      } catch (error) {
        assert.match(error.message, /damaged/)
        continue
      }
      accepted++
      for (let i = 0; i < 3; i++) core.run_frame(random(4096), 0)
      // What it made of that is a valid state again.
      loadState(core, saveState(core))
    }
    loadState(core, state)
    same(hashes(core, item.frames.slice(60, 90)), hashes(boot(module, item.image, item.region).core, item.frames.slice(0, 90)).slice(60), item.name)
    assert.equal(core.memory.buffer.byteLength, size)
  }
  assert.ok(accepted > 100, `${accepted} accepted`)
})

test('a packed state survives, and a gzip bomb is refused', async () => {
  const { core } = boot(module, scenes[0].image)
  for (let i = 0; i < 60; i++) core.run_frame(...scenes[0].frames[i])
  const state = saveState(core)
  const packed = await pack(state)
  assert.ok(packed.length < state.length / 2)
  assert.deepEqual(await unpack(packed), state)
  await assert.rejects(unpack(packed.slice(0, 5000)), /damaged/)
  await assert.rejects(unpack(await pack(new Uint8Array(1 << 23))), /damaged/)
})

const press = steps([8, ''], [4, 'b'], [4, ''], [4, 'b'], [4, ''])
const play = (game, frames) => frames.forEach((pads) => game.frame(...pads))

test('battery RAM comes back when the cartridge is opened again', () => {
  const image = counter()
  const { core, game } = reopened({ image })
  assert.equal(game.ram, 'battery')
  assert.equal(game.battery().length, 4096)
  play(game, press)
  const saved = game.battery().slice()
  assert.equal(saved[1], 2)
  assert.equal(saved[4095], 2)
  // Another game in the same console starts without it.
  assert.ok(game.open(counter({ kind: 0xb8 }), sha1(image), 0))
  play(game, steps([4, '']))
  assert.equal(core.wram() && new Uint16Array(core.memory.buffer, core.wram(), 1)[0], 0)
  game.open(image, sha1(image), 0, saved)
  play(game, steps([4, '']))
  assert.equal(new Uint16Array(core.memory.buffer, core.wram(), 1)[0], 2)
  assert.deepEqual(game.battery().slice(), saved)
  // Importing a save switches the console on again.
  saved[1] = 9
  game.insert(saved)
  play(game, steps([4, '']))
  assert.equal(new Uint16Array(core.memory.buffer, core.wram(), 1)[0], 9)
  assert.throws(() => game.insert(new Uint8Array(64)), /exactly 4096 bytes/)
})

test('a cartridge without a battery has nothing to keep', () => {
  for (const [kind, ram] of [[0xb8, 'volatile'], [0xe8, 'eeprom'], [0, 'none']]) {
    const { game } = reopened({ image: counter({ kind }) })
    play(game, press)
    assert.equal(game.ram, ram)
    assert.equal(game.battery(), undefined)
  }
  assert.equal(reopened({ image: stage() }).game.battery(), undefined)
})

test('a state and a rewind take battery RAM along', () => {
  const { game } = reopened({ image: counter() })
  play(game, press)
  const state = game.save()
  play(game, press)
  assert.equal(game.battery()[1], 4)
  assert.ok(game.rewind(press.length))
  assert.equal(game.battery()[1], 2)
  play(game, press)
  game.load(state)
  assert.equal(game.battery()[1], 2)
})

test('a recording from power-on is a trace case and replays', async () => {
  const image = counter()
  const { game } = reopened({ image })
  play(game, press)
  const before = game.save()
  game.record(true)
  assert.equal(game.battery(), undefined)
  const pads = [...press, ...steps([90, 'left', 'right'], [20, 'b'])]
  play(game, pads)
  assert.throws(() => game.load(before), /Stop the recording/)
  assert.equal(game.rewind(5), 0)
  const made = game.stop('counter')
  assert.deepEqual(game.save(), before)
  assert.equal(game.battery()[1], 2)

  const text = await write(made)
  const file = JSON.parse(text)
  assert.deepEqual(Object.keys(file), ['name', 'sha1', 'region', 'pads', 'expected'])
  assert.equal(file.sha1, sha1(image))
  assert.deepEqual(expand(file.pads), pads)
  // The hashes are those that lab/ computes for the same pads.
  const { core } = boot(module, image, file.region)
  const rows = Uint32Array.from(pads.flatMap((pair) => [...publicFrame(core, ...pair), 0, 0, 0, 0]))
  assert.equal(drift(file.expected, digest(rows)), undefined)
  rows[STREAMS.length * 70] ^= 1
  assert.deepEqual(drift(file.expected, digest(rows)).from, 61)

  game.replay(await read(text))
  let frames = 0
  while (game.frame(0xfff, 0xfff)) frames++
  assert.equal(frames, pads.length)
  assert.equal(game.progress.checked, true)
  assert.equal(game.progress.parted, undefined)
  assert.equal(game.stop(), undefined)
  assert.deepEqual(game.save(), before)
  assert.equal(game.rewind(10), 10)
  play(game, press.slice(-10))
  assert.deepEqual(game.save(), before, 'the history is still there')
})

test('a recording from here starts from a state', async () => {
  const item = scenes[1]
  const { game } = reopened(item)
  play(game, item.frames.slice(0, 80))
  game.record(false)
  play(game, item.frames.slice(80, 200))
  assert.ok(game.rewind(1) === 0)
  const text = await write(game.stop('pal'))
  const { game: later } = reopened(item)
  later.replay(await read(text))
  while (later.frame(0, 0));
  assert.deepEqual([later.progress.frame, later.progress.parted], [120, undefined])
})

test('a replay that parts from its recording says where', async () => {
  const item = scenes[0]
  const { game } = reopened(item)
  game.record(true)
  play(game, item.frames.slice(0, 200))
  const made = game.stop('stage')
  const frames = expand(made.pads)
  frames[130] = [frames[130][0] ^ 8, 0]
  game.replay({ ...made, pads: compress(frames) })
  while (game.frame(0, 0));
  assert.deepEqual([game.progress.parted.from, game.progress.parted.to], [121, 180])
  game.stop()
  delete made.expected
  game.replay(made)
  assert.equal(game.progress.checked, false)
})

test('recordings from elsewhere are checked', async () => {
  const good = { name: 'x', sha1: 'a'.repeat(40), region: 0, pads: [[5, 0, 0]] }
  assert.equal((await read(JSON.stringify(good))).pads.length, 1)
  for (const bad of ['', '[]', 'null', '{"pads":[]}'])
    await assert.rejects(read(bad), /not a recording/)
  for (const change of [{ sha1: 'x' }, { region: 9 }, { pads: 'x' }, { pads: [] }, { pads: [[1, 5000, 0]] }, { pads: [[0, 0, 0]] },
    { pads: [[1e9, 0, 0]] }, { pads: [null] }, { state: 5 }, { state: '!' }, { expected: { frames: 4 } }, { expected: { frames: 5, video: 'a b' } }])
    await assert.rejects(read(JSON.stringify({ ...good, ...change })), Error, JSON.stringify(change))
  const { game } = reopened(scenes[0])
  game.frame(0, 0)
  const before = game.save()
  assert.throws(() => game.replay(good), /another cartridge/)
  assert.throws(() => game.replay({ ...good, sha1: sha1(scenes[0].image), state: new Uint8Array(50) }), /save state/)
  assert.deepEqual(game.save(), before)
  assert.equal(game.mode, 'play')
})

test('recorded games replay with their recorded hashes', { skip: !games.length && blocked }, () => {
  for (const item of games) {
    const { game } = reopened(item)
    game.replay({ ...item, pads: compress(item.frames) })
    while (game.frame(0, 0));
    assert.deepEqual([game.progress.checked, game.progress.parted], [true, undefined], item.name)
  }
})

test('a cartridge starts the same on a console that ran another game', () => {
  // The CPUs keep their registers and their place in time unless the console
  // is cleared, and then a recording from power-on parts from its replay.
  const [first, second] = [stage(), counter()]
  const load = (core, image) => {
    new Uint8Array(core.memory.buffer, core.rom_buffer(), image.length).set(image)
    assert.ok(core.load_rom(image.length, 0))
  }
  const start = (core) => {
    load(core, second)
    const states = [saveState(core)]
    for (let i = 0; i < 90; i++) core.run_frame(i % 7 ? 0 : 0x80, 0)
    states.push(saveState(core))
    return states
  }
  const used = fresh()
  load(used, first)
  for (let i = 0; i < 123; i++) used.run_frame(i & 0x4f, 0)
  assert.deepEqual(start(used), start(fresh()))
})
