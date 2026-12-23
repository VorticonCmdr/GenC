// The Mega CD on generated discs: opening cue sheets and images, the sector
// cache, sound, backup RAM, states, rewind and recordings. No commercial disc
// was ever run through this.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { bits } from '../lab/pads.js'
import { boot, insert, publicFrame } from '../lab/trace.js'
import { layOut, parseCue } from '../web/cue.js'
import { drive, isDisc, openDisc } from '../web/disc.js'
import { history } from '../web/history.js'
import { finish, mixWords } from '../web/recording.js'
import { read, session, write } from '../web/session.js'
import { loadState, saveState } from '../web/state.js'
import { CHIP, FILE_SECTORS, LEFT, REPORT, RIGHT, THIRD, checksum, dataTrack, discFiles, pack, testDisc, toneTrack } from './discs.js'
import { counter } from './scenes.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))
const fresh = () => new WebAssembly.Instance(module).exports
const packed = pack(testDisc())
const hash = '5a'.repeat(20)
const A = bits('a'), B = bits('b'), C = bits('c'), START = bits('start'), RIGHTWARDS = bits('right'), LEFTWARDS = bits('left')

const report = (core) => {
  const words = new Uint16Array(core.memory.buffer, core.wram() + 0x8000, 9)
  return Object.fromEntries(Object.entries(REPORT).map(([name, at]) => [name, words[at]]))
}
const sum = ({ sumHigh, sumLow }) => sumHigh * 65536 + sumLow
const upTo = (count, from = 0) => Array.from({ length: count }, (_, i) => from + i)

// Runs frames and returns the sound of both sides.
function listen(core, frames, pad = 0) {
  const sides = [[], []]
  for (let i = 0; i < frames; i++) {
    const count = core.run_frame(pad, 0)
    assert.ok(count > 0)
    new Int16Array(core.memory.buffer, core.audio_buffer(), count * 2).forEach((sample, n) => sides[n & 1].push(sample))
  }
  return sides
}
function level(samples, frequency) {
  let [re, im] = [0, 0]
  samples.forEach((sample, i) => {
    re += sample * Math.cos((2 * Math.PI * frequency * i) / 48000)
    im += sample * Math.sin((2 * Math.PI * frequency * i) / 48000)
  })
  return (2 * Math.hypot(re, im)) / samples.length
}
const loudness = (samples) => Math.max(...samples) - Math.min(...samples)
// The frequency of a tone close to `near`, from how its phase drifts.
function pitch(samples, near) {
  const phase = (from, length) => {
    let [re, im] = [0, 0]
    for (let i = from; i < from + length; i++) {
      re += samples[i] * Math.cos((2 * Math.PI * near * i) / 48000)
      im -= samples[i] * Math.sin((2 * Math.PI * near * i) / 48000)
    }
    return Math.atan2(im, re)
  }
  const half = samples.length >> 1
  const drift = phase(half, half) - phase(0, half)
  const turns = drift / (2 * Math.PI)
  return near + ((turns - Math.round(turns)) * 48000) / half
}
const press = (core, pad) => (listen(core, 2, pad), listen(core, 5))

// As File objects, which Node has too.
const files = (parts) => Object.entries(parts).map(([name, data]) => new File([data], name))
const open = (options, kind) => openDisc(files(discFiles(testDisc(options), kind)))

// A session that gets its sectors as the page does, out of a disc whose files
// answer when the test says so: after `delay` turns, or never.
async function playing({ image, delay = 0 } = {}) {
  image ??= await open()
  const reads = []
  const slow = {
    ...image,
    async read(from, count) {
      reads.push(from)
      for (let i = 0; i < delay; i++) await new Promise(setImmediate)
      return image.read(from, count)
    },
  }
  const core = fresh()
  const game = session(core)
  assert.equal(game.openDisc(slow, 0), 1)
  let waits = 0
  // Runs one frame, however often it takes. Returns what one sees and hears.
  async function step(pad = 0) {
    for (;;) {
      const count = game.frame(pad, 0)
      if (count) return publicFrame({ ...core, run_frame: () => count }, 0, 0).join()
      assert.ok(game.waiting && !game.failure, String(game.failure))
      waits++
      await new Promise(setImmediate)
    }
  }
  const steps = async (count, pad) => {
    const rows = []
    for (let i = 0; i < count; i++) rows.push(await step(pad))
    return rows
  }
  return { core, game, step, steps, reads, get waits() { return waits } }
}

test('a disc boots with the boot ROM of the core and reads its file', () => {
  const { core, loaded } = boot(module, packed)
  assert.equal(loaded, 1)
  listen(core, 60)
  const seen = report(core)
  // Once through the CPU and once through DMA, see checks/discs.js.
  assert.deepEqual([seen.ready, seen.errors, seen.sectors], [1, 0, 32])
  assert.equal(sum(seen), checksum(upTo(16)))
  // BCD of 0 seconds, sector 79, and the two seconds before the first: 00:03:04.
  assert.equal(seen.header, 0x0401)
  // The sub 68000 has counted its interrupts. Since c07-vdp-timing the boot
  // ROM takes a frame or two longer to set up the VDP: 40 of 60, not 42.
  assert.ok(seen.ticks > 30, `${seen.ticks} ticks`)
  // The graphics chip turned its picture: 64 by 64 pixels that change.
  const area = () => new Uint32Array(core.memory.buffer, core.framebuffer(), 320 * 224).filter((_, i) => i % 320 >= 128 && i % 320 < 192 && i >= 80 * 320 && i < 144 * 320)
  const before = area()
  assert.equal(new Set(before).size, 4)
  listen(core, 4)
  assert.notDeepEqual(area(), before)
  assert.equal(new Uint32Array(core.memory.buffer, core.framebuffer(), 1)[0], 0xff00ff00)
})

test('a disc that calls the check for licensed discs passes it', () => {
  for (const [region, loaded] of [['U', 1], ['J', 2], ['E', 3]]) {
    const booted = boot(module, pack(testDisc({ region, splash: true })))
    assert.equal(booted.loaded, loaded)
    listen(booted.core, 200)
    assert.deepEqual([report(booted.core).ready, report(booted.core).errors], [1, 0], region)
  }
})

test('sectors come in order and from anywhere', () => {
  const { core } = boot(module, packed)
  listen(core, 60)
  listen(core, 20, RIGHTWARDS)
  listen(core, 3)
  const read = report(core).sectors - 32
  assert.ok(read >= 36, `${read}`)
  const now = checksum(upTo(read), checksum(upTo(16)))
  assert.equal(sum(report(core)), now)
  listen(core, 20, LEFTWARDS)
  listen(core, 3)
  let place = read
  const jumps = upTo(report(core).sectors - 32 - read).map(() => (place = (place * 77 + 45) & 0xffff) % FILE_SECTORS)
  assert.ok(jumps.length >= 18)
  assert.equal(sum(report(core)), checksum(jumps, now))
})

test('CD audio and the PCM chip have the right pitch, side and level', () => {
  for (const region of ['U', 'E']) {
    const { core } = boot(module, pack(testDisc({ region })))
    listen(core, 60)
    press(core, A)
    const [left, right] = listen(core, 100)
    assert.ok(Math.abs(pitch(left, LEFT) - LEFT) < 0.1, `${pitch(left, LEFT)}`)
    assert.ok(Math.abs(pitch(right, RIGHT) - RIGHT) < 0.1)
    // 12,000 on the disc, over the volume divisor of the core.
    assert.ok(Math.abs(level(left, LEFT) - 3000) < 30 && level(left, RIGHT) < 30)
    assert.ok(Math.abs(level(right, RIGHT) - 3000) < 30 && level(right, LEFT) < 30)
    press(core, A)
    assert.ok(level(listen(core, 60)[0], LEFT) < 5)
    press(core, C)
    const [chip] = listen(core, 100)
    // The core drops part of a sample at the end of every frame, 0.014%.
    assert.ok(Math.abs(pitch(chip, CHIP) - CHIP) < 0.25, `${pitch(chip, CHIP)}`)
    assert.ok(level(chip, CHIP) > 2000)
  }
})

test('tracks repeat without a gap, or go on to the next and end', () => {
  const { core } = boot(module, packed)
  listen(core, 60)
  press(core, A)
  // Track 2 lasts 120 frames. A lost or doubled sample would show in the phase.
  const [left] = listen(core, 400)
  assert.ok(Math.abs(level(left, LEFT) - 3000) < 30)
  press(core, START)
  listen(core, 118) // to the pause before track 3
  assert.ok(loudness(listen(core, 10)[0]) < 20)
  listen(core, 15)
  assert.ok(Math.abs(level(listen(core, 40)[0], THIRD) - 3000) < 60)
  listen(core, 30)
  assert.ok(loudness(listen(core, 60)[0]) < 20)
  // Fading.
  press(core, A)
  press(core, bits('up'))
  listen(core, 60)
  assert.ok(level(listen(core, 60)[0], LEFT) < 5)
})

// Without this patch the module dies of a division by 0.
test('c08-cdda-mute: CD audio comes back after its master volume was 0', () => {
  const { core } = boot(module, packed)
  listen(core, 60)
  press(core, A)
  press(core, bits('down'))
  assert.ok(loudness(listen(core, 30)[0]) < 20)
  press(core, bits('down'))
  assert.ok(Math.abs(level(listen(core, 100)[0], LEFT) - 3000) < 30)
})

test('every way to describe a disc gives the same disc', async () => {
  const opened = await Promise.all(['bin', 'bins', 'wav'].map((kind) => open({}, kind)))
  for (const disc of opened) {
    assert.deepEqual([...disc.toc], [...packed.toc])
    assert.equal(disc.sha1, opened[0].sha1)
    const all = await disc.read(0, disc.sectors)
    // A sector of data only counts up to 2,048 bytes.
    assert.ok(Buffer.from(all).equals(Buffer.from(packed.bytes)))
  }
  const iso = await open({}, 'iso')
  assert.deepEqual([...iso.toc], [1, 320, 0, 320, 0])
  assert.notEqual(iso.sha1, opened[0].sha1)
  assert.match(iso.note, /no CD audio/)
  // A BIN without its cue sheet still has the data.
  const [, bin] = files(discFiles(testDisc(), 'bins'))
  assert.equal((await openDisc([bin])).sha1, iso.sha1)
  // Another game, and the same with other audio tracks.
  const other = await open({ title: 'ANOTHER DISC' })
  assert.notEqual(other.sha1, opened[0].sha1)
  const longer = testDisc()
  longer.audio[1] = toneTrack(THIRD, THIRD, 76)
  assert.notEqual((await openDisc(files(discFiles(longer)))).sha1, opened[0].sha1)
})

test('all formats boot through the page modules', async () => {
  for (const kind of ['bin', 'bins', 'wav', 'iso']) {
    const run = await playing({ image: await open({}, kind) })
    await run.steps(60)
    const seen = report(run.core)
    assert.deepEqual([seen.ready, seen.errors, sum(seen)], [1, 0, checksum(upTo(16))], kind)
    await run.steps(2, A)
    await run.steps(5)
    const loud = loudness(listen(run.core, 1)[0])
    assert.ok(kind === 'iso' ? loud < 20 : loud > 5000, `${kind} ${loud}`)
  }
})

test('a cue sheet that does not fit is refused with the reason', async () => {
  const all = files(discFiles(testDisc(), 'bins'))
  await assert.rejects(openDisc(all.slice(0, 2)), (error) => {
    assert.match(error.message, /"test \(Track 2\)\.bin", "test \(Track 3\)\.bin"/)
    assert.deepEqual(error.missing, ['test (Track 2).bin', 'test (Track 3).bin'])
    return true
  })
  await assert.rejects(openDisc(all.slice(1)), /needs its cue sheet/)
  await assert.rejects(openDisc([all[0], all[0]]), /several cue sheets/)
  const [cue, bin] = files(discFiles(testDisc()))
  await assert.rejects(openDisc([cue, new File([bin.slice(0, 2352 * 300)], bin.name)]), /does not fit/)
  await assert.rejects(openDisc([new File([new Uint8Array(4096)], 'x.iso')]), /not a Mega CD disc/)
  await assert.rejects(openDisc([new File(['x'], 'x.chd')]), /cannot read "x.chd"/)
  const wavs = files(discFiles(testDisc(), 'wav'))
  const bytes = new Uint8Array(await wavs[2].arrayBuffer())
  bytes[24] ^= 1 // the sample rate
  await assert.rejects(openDisc([wavs[0], wavs[1], new File([bytes], wavs[2].name), wavs[3]]), /44,100 Hz/)
  const cues = {
    'FILE "a.mp3" MP3\nTRACK 01 AUDIO\nINDEX 01 00:00:00': /cannot read a.mp3/,
    'FILE "a.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:00:00': /MODE2/,
    'FILE "a.bin" BINARY\nTRACK 01 AUDIO\nINDEX 01 00:00:00': /starts with audio/,
    'FILE "a.bin" BINARY\nTRACK 01 MODE1/2352\nINDEX 01 00:61:00': /bad time/,
    'FILE "a.bin" BINARY\nTRACK 01 MODE1/2352': /no INDEX 01/,
    'TRACK 01 MODE1/2352': /before its file/,
    'not a cue sheet': /not a cue sheet/,
  }
  for (const [text, reason] of Object.entries(cues)) assert.throws(() => parseCue(text), reason)
  assert.equal(await isDisc([new File([counter()], 'game.bin')]), false)
  assert.equal(await isDisc([all[1]]), true)
})

test('pauses, gaps and indexes put the tracks where a CD has them', () => {
  const cue = parseCue(`\ufeffCATALOG 0000000000000
    FILE some disc.bin BINARY
      track 1 mode1/2048
        FLAGS DCP
        INDEX 01 00:00:00
      TRACK 02 AUDIO
        PREGAP 00:02:00
        INDEX 01 00:04:00
      TRACK 03 AUDIO
        INDEX 00 00:06:00
        INDEX 01 00:07:10
        INDEX 02 00:08:00
        POSTGAP 00:01:00
    FILE "C:\\audio\\four.wav" WAVE
      TRACK 04 AUDIO
        INDEX 01 00:00:00`)
  assert.deepEqual(cue.map(({ name }) => name), ['some disc.bin', 'four.wav'])
  const long = 300 * 2048 + 300 * 2352
  const { tracks, sectors, pieces } = layOut(cue, [{ start: 0, end: long }, { start: 44, end: 44 + 2352 * 10 + 4 }])
  assert.deepEqual(tracks.map(({ start, end }) => [start, end]), [[0, 300], [450, 600], [685, 825], [825, 836]])
  assert.equal(sectors, 836)
  assert.deepEqual(pieces.map(({ from, to, at }) => [from, to, at]), [[0, 300, 0], [450, 600, 614400], [600, 750, 614400 + 150 * 2352], [825, 836, 44]])
})

test('a late sector changes nothing but the time it takes', async () => {
  const script = [[70, 0], [2, A], [30, 0], [40, RIGHTWARDS], [40, LEFTWARDS], [2, B], [10, C], [150, 0]]
  const runs = []
  for (const delay of [0, 7]) {
    const run = await playing({ delay })
    const rows = []
    for (const [count, pad] of script) rows.push(...(await run.steps(count, pad)))
    runs.push({ rows, waits: run.waits, state: saveState(run.core) })
  }
  const { core } = boot(module, packed)
  const all = script.flatMap(([count, pad]) => upTo(count).map(() => publicFrame(core, pad, 0).join()))
  assert.ok(runs[1].waits > runs[0].waits && runs[0].waits > 0, runs.map(({ waits }) => waits).join())
  for (const { rows } of runs) assert.deepEqual(rows, all)
  // Down to the last byte of the console, but for the disc's identity.
  assert.ok(Buffer.from(runs[0].state).equals(runs[1].state))
  assert.ok(Buffer.from(saveState(core).subarray(36)).equals(runs[0].state.subarray(36)))
})

test('while a sector is missing the console stands still', async () => {
  const image = await open()
  const never = { ...image, read: () => new Promise(() => {}) }
  const core = fresh()
  const game = session(core)
  game.openDisc(never, 0)
  let ran = 0
  while (game.frame(0, 0)) ran++
  assert.ok(ran > 5 && game.waiting)
  assert.equal(core.disc_missing(), 64)
  const before = saveState(core)
  for (let i = 0; i < 50; i++) assert.equal(game.frame(A, 0), 0)
  assert.ok(Buffer.from(saveState(core)).equals(before))
  assert.equal(game.past.frames, ran - 1)
  // Reset and rewind work meanwhile, and the state can be loaded elsewhere.
  game.rewind(3)
  assert.equal(game.past.frames, ran - 4)
  game.reset()
  assert.ok(game.frame(0, 0) > 0)
  const other = await playing()
  other.game.load(before)
  await other.steps(60)
  assert.equal(report(other.core).ready, 1)
})

test('files that can no longer be read are reported', async () => {
  const image = await open()
  const game = session(fresh())
  game.openDisc({ ...image, read: () => Promise.reject(Error('gone')) }, 0)
  while (game.frame(0, 0));
  await new Promise(setImmediate)
  assert.match(game.failure.message, /cannot be read any more/)
})

test('a frame that needs more than the cache holds is an error, not a hang', async () => {
  const full = drive({ ...fresh(), disc_slot: () => 0, disc_missing: () => 64 }, await open())
  full.feed()
  for (let i = 0; i < 20; i++) await new Promise(setImmediate)
  assert.match(full.failure.message, /more of the disc at once/)
})

test('the cache gives up the oldest sectors, keeps those for the boot, and takes any table or none', () => {
  const core = fresh()
  const total = 6000
  const table = (list) => {
    new Uint32Array(core.memory.buffer, core.state_buffer(), list.length).set(list)
    return core.insert_disc()
  }
  assert.equal(core.disc_slot(0, 0), 0)
  for (const bad of [[0, 9], [100, 9], [1, 9, 0, 0, 0], [1, 9, 1, 9, 0], [1, 9, 0, 10, 0], [1, 9, 0, 9, 1], [2, 9, 0, 5, 0, 4, 9, 1], [1, 500001, 0, 9, 0], [1, 9, 0, 9, 2]])
    assert.equal(table(bad), 0, bad.join())
  assert.equal(core.load_disc(0), 0)
  assert.equal(table([1, total, 0, total, 0]), 1)
  assert.equal(core.disc_slot(total, 0), 0)
  assert.ok(core.disc_slot(0, 1))
  assert.equal(core.load_disc(4), 0)
  // Within one frame the cache is full at 4,095, and the next frame ends that.
  let taken = 1
  while (taken < total && core.disc_slot(taken, 0)) taken++
  assert.equal(taken, 4095)
  for (let i = 0; i < taken; i++) assert.equal(core.disc_has(i) > 0, true)
  let kept = 1
  assert.equal(table([1, total, 0, total, 0]), 1)
  while (core.disc_slot(kept, 1)) kept++
  assert.equal(kept, 513)
})

test('backup RAM keeps what a game saves', async () => {
  const run = await playing()
  await run.steps(60)
  for (let i = 0; i < 3; i++) await run.steps(3, B), await run.steps(3)
  assert.deepEqual([report(run.core).count, report(run.core).errors], [3, 0])
  const save = run.game.battery().slice()
  assert.equal(save.length, 16384)
  assert.match(String.fromCharCode(...save.subarray(0, 28)), /^GenC BACKUP RAM\0GENC_TEST__\0$/)
  // The next time the console is switched on.
  const game = session(run.core)
  assert.equal(game.openDisc(await open(), 0, save), 1)
  for (let i = 0; i < 80; i++) {
    game.frame(0, 0)
    await new Promise(setImmediate)
  }
  assert.equal(report(run.core).count, 3)
  // The reset button, and an import.
  game.reset()
  for (let i = 0; i < 80; i++) game.frame(0, 0), await new Promise(setImmediate)
  assert.equal(report(run.core).count, 3)
  assert.throws(() => game.insert(save.subarray(1)), /exactly 16384 bytes/)
  assert.throws(() => game.insert(new Uint8Array(16384)), /not backup RAM that GenC exported/)
  assert.deepEqual(game.battery(), save)
  save[16 + 14 + 1]++ // the count, in the first block of the first file
  game.insert(save)
  for (let i = 0; i < 80; i++) game.frame(0, 0), await new Promise(setImmediate)
  assert.equal(report(run.core).count, 4)
  // With no room for all that a game was told it may write, writing fails and
  // the old file stays. The disc notices and says so in its errors.
  const full = save.slice()
  const at = 16 + 14 + 64
  full.set(new TextEncoder().encode('FILLER_____'), at)
  new DataView(full.buffer).setUint16(at + 12, 10000, true)
  game.insert(full)
  for (let i = 0; i < 80; i++) game.frame(i > 60 ? B : 0, 0), await new Promise(setImmediate)
  assert.deepEqual(game.battery(), full)
  assert.equal(report(run.core).errors, 2)
  // Damage never makes it into a game.
  const damaged = save.slice()
  damaged[16 + 12] = damaged[16 + 13] = 255
  game.openDisc(await open(), 0, damaged)
  assert.equal(game.battery()[16], 0)
})

test('states carry the whole Mega CD', async () => {
  const run = await playing()
  const other = await playing()
  await run.steps(60)
  await run.steps(2, A)
  await run.steps(9)
  await run.steps(2, C)
  for (const [pad, wait] of [[RIGHTWARDS, 5], [LEFTWARDS, 9], [B, 1], [bits('up'), 7]]) {
    await run.steps(wait, pad)
    const state = run.game.save()
    assert.ok(state.length < 2 ** 20 + 2 ** 17, `${state.length}`)
    const expected = await run.steps(50, pad)
    for (const { game, steps } of [run, other]) {
      game.load(state)
      assert.ok(Buffer.from(game.save()).equals(state))
      assert.deepEqual(await steps(50, pad), expected)
    }
  }
})

test('states go to their own disc, and those of older versions are refused', async () => {
  const run = await playing()
  await run.steps(30)
  const state = run.game.save()
  const strange = await playing({ image: await open({ title: 'ANOTHER DISC' }) })
  assert.throws(() => strange.game.load(state), /another cartridge or disc/)
  const old = state.slice()
  assert.equal(old[4], 4)
  old[4] = 3
  assert.throws(() => run.game.load(old), /another version/)
  const cartridge = session(run.core)
  cartridge.open(counter(), hash, 0)
  for (let i = 0; i < 20; i++) cartridge.frame(0, 0)
  assert.throws(() => cartridge.load(state), /another cartridge or disc/)
  const mine = cartridge.save()
  assert.ok(mine.length < 0x80000)
  // Version 4 changed the state of a cartridge too, see docs/m3.md.
  mine[4] = 3
  assert.throws(() => cartridge.load(mine), /another version/)
  // A damaged state is refused, or it plays on without a trap.
  let random = 1
  const next = (limit) => (random = (Math.imul(random, 1103515245) + 12345) >>> 0) % limit
  let taken = 0
  for (let i = 0; i < 60; i++) {
    const bad = state.slice()
    const at = 36 + next(bad.length - 36)
    bad[at] ^= 1 + next(255)
    try {
      run.game.load(bad)
      taken++
    } catch {}
  }
  assert.equal(taken, 0)
})

test('a forged state of a disc cannot crash the module', async () => {
  const run = await playing()
  await run.steps(60)
  await run.steps(5, A)
  await run.steps(5, C)
  await run.steps(5, RIGHTWARDS)
  const state = run.game.save()
  const { core } = boot(module, packed)
  // Everything past the big memories, see mega_cd_state() in core/state.h.
  const heading = Buffer.from(state).indexOf('GenC BACKUP RAM')
  const from = heading + 0x4000 + 0x80000 + 0x40000 + 0x10000 + 5 * 2052
  assert.ok(heading > 0 && from < state.length)
  let random = 7
  const next = (limit) => ((random = (Math.imul(random, 1103515245) + 12345) >>> 0) >>> 8) % limit
  const seal = (bytes) => {
    const words = new Uint32Array(bytes.buffer)
    words.set(new Uint32Array(saveState(core).buffer, 16, 5), 4) // the identity
    words[3] = finish(mixWords(bytes.length - 16, words.subarray(4)))
    return bytes
  }
  loadState(core, seal(state.slice()))
  let accepted = 0
  for (let round = 0; round < 400; round++) {
    const forged = state.slice()
    for (let i = next(5); i >= 0; i--) forged[from + next(420)] = next(3) ? next(256) : 255
    try {
      loadState(core, seal(forged))
    } catch (error) {
      assert.match(error.message, /damaged/)
      continue
    }
    accepted++
    for (let i = 0; i < 3; i++) core.run_frame(next(4096), 0)
    if (core.disc_missing() < 0) loadState(core, saveState(core))
  }
  assert.ok(accepted > 50 && accepted < 400, `${accepted} accepted`)
  loadState(core, seal(state.slice()))
  assert.deepEqual(upTo(20).map(() => publicFrame(core, 0, 0).join()), await run.steps(20))
})

test('rewind goes back through sectors, sound and saves', async () => {
  const run = await playing()
  const rows = [undefined]
  const at = async (pad, count) => rows.push(...(await run.steps(count, pad)))
  await at(0, 62)
  await at(A, 2)
  await at(0, 20)
  await at(RIGHTWARDS, 60)
  await at(B, 3)
  await at(C, 2)
  await at(LEFTWARDS, 60)
  const { past } = run.game
  for (const back of [1, 2, 5, 30, 70]) {
    const here = past.frames
    assert.equal(run.game.rewind(back), back)
    while (run.game.waiting) run.game.frame(0, 0), await new Promise(setImmediate)
    assert.equal(past.frames, here - back)
    const now = publicFrame({ ...run.core, run_frame: () => 0 }, 0, 0)
    const then = rows[past.frames + 1].split(',')
    assert.deepEqual([String(now[0]), String(now[2])], [then[0], then[2]])
    rows.length = past.frames + 2
    await at(0, 3)
  }
})

test('a rewind that misses sectors goes on when they come', () => {
  const { core } = boot(module, packed)
  const past = history(core)
  past.begin()
  const rows = []
  for (let i = 0; i < 100; i++) past.frame(i > 60 ? RIGHTWARDS : 0, 0), rows.push(publicFrame({ ...core, run_frame: () => 0 }, 0, 0)[2])
  // The same history on a console whose cache has lost all but the boot.
  const states = saveState(core)
  let lost = true
  let real = core.run_frame
  const shy = { ...core, run_frame: (...pads) => (lost ? 0 : real(...pads)) }
  const second = history(shy)
  lost = false
  loadState(core, states)
  second.begin()
  const more = []
  for (let i = 0; i < 40; i++) second.frame(RIGHTWARDS, 0), more.push(publicFrame({ ...core, run_frame: () => 0 }, 0, 0)[2])
  lost = true
  assert.equal(second.rewind(10), 10)
  assert.equal(second.frames, 29)
  assert.equal(second.frame(0, 0), 0)
  assert.equal(second.rewind(1), 1)
  assert.equal(second.frames, 28)
  lost = false
  assert.ok(second.frame(RIGHTWARDS, 0) > 0)
  assert.equal(second.frames, 29)
  assert.equal(publicFrame({ ...core, run_frame: () => 0 }, 0, 0)[2], more[29])
})

test('a recording of a disc replays exactly, late sectors or not', async () => {
  const run = await playing({ delay: 3 })
  await run.steps(80)
  for (const powerOn of [true, false]) {
    run.game.record(powerOn)
    await run.steps(70)
    await run.steps(4, A)
    await run.steps(20, RIGHTWARDS)
    await run.steps(4, B)
    await run.steps(30, LEFTWARDS)
    const recording = await read(await write(run.game.stop('test')))
    assert.equal(!recording.state, powerOn)
    const other = await playing({ delay: 11 })
    other.game.replay(recording)
    const { progress } = other.game
    while (progress.frame < progress.total) {
      other.game.frame(0, 0)
      await new Promise(setImmediate)
    }
    assert.equal(progress.total, 128)
    assert.equal(progress.checked && progress.parted, undefined)
    other.game.stop()
    const strange = await playing({ image: await open({ title: 'ANOTHER DISC' }) })
    assert.throws(() => strange.game.replay(recording), /another cartridge or disc/)
  }
})

test('cartridges and discs take turns in one module', async () => {
  const alone = session(fresh())
  alone.open(counter(), hash, 0)
  const rows = (game, core) => upTo(60).map(() => (game.frame(0, 0), publicFrame({ ...core, run_frame: () => 0 }, 0, 0).join()))
  const core = fresh()
  const once = session(core)
  once.open(counter(), hash, 0)
  const expected = rows(once, core)
  const run = await playing()
  await run.steps(80)
  await run.steps(5, A)
  run.game.open(counter(), hash, 0)
  assert.equal(run.game.disc, false)
  assert.deepEqual(rows(run.game, run.core), expected)
  assert.ok(run.game.rewind(20))
  assert.equal(run.game.openDisc(await open(), 0), 1)
  await run.steps(80)
  assert.equal(report(run.core).ready, 1)
})
