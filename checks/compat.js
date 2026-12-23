// What M4 changed on purpose: cartridge boards that the unpatched core does
// not run. The tests named after a patch fail without it:
//   python3 build.py --without c02-eeprom
//   GENC_SITE=build/without node --test checks/compat.js
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { cases } from '../lab/cases.js'
import { steps } from '../lab/pads.js'
import { boot, sha1 } from '../lab/trace.js'
import { session } from '../web/session.js'
import { byteSwapped, cartridge, interleaved } from './cartridge.js'
import { BANK, BANKS, CHIP, EEPROMS, PINS, bankOf, banks, markOf, pins, saver, split } from './scenes.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))
// Big-endian bytes of work RAM, as the 68000 sees them.
const work = (core, at, length) => {
  const ram = new Uint16Array(core.memory.buffer, core.wram(), 0x8000)
  return Array.from({ length }, (_, i) => (at + i) & 1 ? ram[(at + i) >> 1] & 255 : ram[(at + i) >> 1] >> 8)
}
const word = (core, at) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)[at >> 1]
const play = (game, frames) => frames.forEach((pads) => game.frame(...pads))
const opened = (image, saved) => {
  const { exports: core } = new WebAssembly.Instance(module)
  const game = session(core)
  assert.ok(game.open(image, sha1(image), 0, saved))
  return { core, game }
}

// ---- Two ROM chips

const FROM = [0, CHIP, 0x100000, 0x101000, 0x9000, 0x49000, 0x89000, 0xc9000, 0x109000, 0x149000, 0x189000, 0x1c9000]

test('c01-split-rom: the second chip answers at $100000, and both repeat', () => {
  const { core } = boot(module, split(FROM))
  for (let i = 0; i < 3; i++) core.run_frame(0, 0)
  assert.equal(word(core, 0), 0x600d, 'code in the second chip ran')
  const read = FROM.map((_, i) => word(core, 2 + i * 2))
  assert.deepEqual(read, [0x00ff, 0x00ff, 0, 0x2222, ...Array(4).fill(0x1111), ...Array(4).fill(0x2233)])
})

test('a 512 KiB cartridge whose header lists no gap is mapped straight', () => {
  const { core } = boot(module, split(FROM, { gap: false }))
  for (let i = 0; i < 3; i++) core.run_frame(0, 0)
  assert.equal(word(core, 0), 0x600d)
  assert.equal(word(core, 2 + 5 * 2), 0x2233)
  assert.equal(word(core, 2 + 8 * 2), 0)
})

const quackshot = (await cases()).find(({ name, image }) => name === 'quackshot' && image)
test('c01-split-rom: QuackShot plays, with sound', { skip: !quackshot && 'the private ROM or recording is absent' }, () => {
  const { core } = boot(module, quackshot.image)
  const pictures = new Set()
  const sounds = new Set()
  quackshot.frames.forEach((pads, i) => {
    const count = core.run_frame(...pads)
    if (i < 1200 || i % 30) return
    const pixels = new Uint32Array(core.memory.buffer, core.framebuffer(), 320 * 224)
    pictures.add(new Set(pixels).size)
    sounds.add(sha1(new Uint8Array(core.memory.buffer, core.audio_buffer(), count * 4)))
  })
  assert.ok(Math.max(...pictures) > 30, `${Math.max(...pictures)} colours`)
  assert.ok(sounds.size > 100, `${sounds.size} different sounds`)
})

// ---- Bank switching

const seen = (core) => {
  const frame = word(core, 0)
  const slots = [1, 2, 3, 4, 5, 6, 7]
  const expected = slots.map((slot) => markOf(bankOf(frame, slot)))
  assert.deepEqual(slots.map((slot) => word(core, 0x10 + slot * 2)), expected, `ends of the banks, frame ${frame}`)
  assert.deepEqual(slots.map((slot) => word(core, 0x20 + slot * 2)), expected, `starts of the banks, frame ${frame}`)
  // Battery RAM counts the frames. Under it is a byte of the slot's bank.
  assert.deepEqual(work(core, 0x30, 2), [frame & 255, markOf(bankOf(frame, 4)) & 255])
  assert.equal(word(core, 2), 0)
  return frame
}

test('a 5 MiB cartridge reaches every bank through every slot', () => {
  const { core, game } = opened(banks())
  const reached = new Set()
  for (let i = 0; i < 40; i++) {
    game.frame(0, 0)
    const frame = seen(core)
    for (let slot = 1; slot < 8; slot++) reached.add(slot * BANKS + bankOf(frame, slot))
  }
  assert.equal(reached.size, 7 * BANKS)
  assert.equal(game.ram, 'battery')
  assert.equal(game.battery()[0x21], word(core, 0) & 255)
})

test('banks come back with a state and with rewind', () => {
  const image = banks()
  const { core, game } = opened(image)
  play(game, steps([41, '']))
  const then = seen(core)
  const state = game.save()
  play(game, steps([4, '']))
  assert.equal(seen(core), then + 4)
  game.load(state)
  play(game, steps([1, '']))
  assert.equal(seen(core), then + 1)
  // Into a console that has only just been switched on.
  const other = opened(image)
  other.game.load(state)
  play(other.game, steps([1, '']))
  assert.equal(seen(other.core), then + 1)
  play(game, steps([30, '']))
  assert.equal(game.rewind(17), 17)
  assert.equal(seen(core), then + 14)
  play(game, steps([1, '']))
  assert.equal(seen(core), then + 15)
})

test('the largest file is 16 MiB, with or without a copier header', () => {
  const last = new Uint8Array(0x1000000)
  last.set(banks())
  last.set([0xbe, 0xef], last.length - 2)
  // Every bank is in the file, so the program runs as before.
  for (const image of [last, interleaved(last)]) {
    const { core, game } = opened(image)
    play(game, steps([3, '']))
    seen(core)
    const words = new Uint16Array(core.memory.buffer, core.rom_buffer(), last.length / 2)
    assert.equal(words.at(-1), 0xbeef)
    assert.equal(words[BANK * 9 / 2 + 0x10], markOf(9))
    assert.equal(game.open(new Uint8Array(last.length + 1024), 'a'.repeat(40), 0), 0)
    play(game, steps([1, '']))
    seen(core)
  }
})

test('files are decoded in place, whatever their size', () => {
  const rom = new Uint8Array(0x8000)
  rom.set(cartridge())
  for (let i = 0x4000; i < rom.length; i++) rom[i] = (i * 7) ^ (i >> 8)
  const odd = rom.slice(0, -1)
  const headered = new Uint8Array(512 + rom.length)
  headered.set(rom, 512)
  for (const image of [rom, byteSwapped(rom), interleaved(rom), headered, odd]) {
    const { core } = boot(module, image)
    const words = new Uint16Array(core.memory.buffer, core.rom_buffer(), rom.length / 2)
    const expected = rom.slice()
    if (image === odd) expected[expected.length - 1] = 0
    assert.deepEqual([...words], Array.from(words, (_, i) => (expected[i * 2] << 8) | expected[i * 2 + 1]))
  }
})

// ---- Serial EEPROMs, as their data sheets describe them

// Writes the wires step by step like a cautious program, and remembers what
// SDA has to read after some of the steps.
function bus({ scl, sda }) {
  const bytes = []
  const expected = [] // [step, level, why]
  let [clock, data] = [1, 1]
  const put = (c, d) => {
    ;[clock, data] = [c, d]
    bytes.push((c << scl) | (d << sda))
  }
  const see = (level, why) => expected.push([bytes.length - 1, level, why])
  const self = {
    bytes, expected, put, see,
    start() {
      if (!data) put(clock, 1)
      put(1, 1), put(1, 0), put(0, 0)
    },
    stop() {
      put(0, 0), put(1, 0), put(1, 1)
    },
    clock(level) {
      put(0, level), put(1, level), put(0, level)
    },
    // Sends a byte and expects it to be acknowledged, or not.
    send(byte, answer = true) {
      for (let bit = 7; bit >= 0; bit--) self.clock((byte >> bit) & 1)
      put(0, 1), put(1, 1)
      see(answer ? 0 : 1, `acknowledgement of ${byte.toString(16)}`)
      put(0, 1)
    },
    // Reads a byte and acknowledges it unless it is the last.
    receive(byte, last = false) {
      for (let bit = 7; bit >= 0; bit--) {
        put(0, 1), put(1, 1)
        see((byte >> bit) & 1, `bit ${bit} of ${byte.toString(16)}`)
      }
      put(0, 1)
      self.clock(last ? 1 : 0)
      put(0, 1)
    },
  }
  return self
}

// Runs a script on a cartridge. Returns its EEPROM.
function talk(board, script, before) {
  const wires = EEPROMS[board]
  const line = bus(wires)
  script(line, wires)
  assert.ok(line.bytes.length <= PINS)
  const { core, game } = opened(pins(board, line.bytes), before)
  for (let i = 0; i < 12; i++) game.frame(0, 0)
  assert.equal(word(core, 0), 0x600d, 'the script is through')
  const read = work(core, 0x1000, line.bytes.length)
  for (const [step, level, why] of line.expected) assert.equal((read[step] >> wires.out) & 1, level, `${board}, step ${step}: ${why}`)
  assert.equal(game.battery().length, wires.size)
  return game.battery().slice()
}

// The bytes that select an address, and the one that turns to reading.
const select = (line, { addressed }, at) => {
  line.start()
  if (addressed) line.send(0xa0 | (at >> 8) << 1), line.send(at & 255)
  else line.send(at << 1)
}
const read = (line, { addressed }, at) => {
  if (!addressed) return line.start(), line.send((at << 1) | 1)
  select(line, { addressed }, at)
  line.start()
  line.send(0xa1 | (at >> 8) << 1)
}

for (const [board, wires] of Object.entries(EEPROMS)) {
  const { size, page, addressed } = wires
  test(`c02-eeprom: ${board}, writing and reading`, () => {
    const memory = talk(board, (line) => {
      // A blank chip, then a page, then one byte.
      read(line, wires, 5)
      line.receive(0xff, true)
      line.stop()
      select(line, wires, page * 3)
      for (let i = 0; i < page; i++) line.send(0x30 + i)
      line.stop()
      select(line, wires, size - 1)
      line.send(0xa5)
      line.stop()
      // A row that runs over the page's end, and one over the chip's.
      read(line, wires, page * 3 - 1)
      line.receive(0xff)
      for (let i = 0; i < page; i++) line.receive(0x30 + i)
      line.receive(0xff, true)
      line.stop()
      read(line, wires, size - 1)
      line.receive(0xa5)
      line.receive(0xff, true)
      line.stop()
    })
    const expected = new Uint8Array(size).fill(0xff)
    for (let i = 0; i < page; i++) expected[page * 3 + i] = 0x30 + i
    expected[size - 1] = 0xa5
    assert.deepEqual(memory, expected)
  })

  test(`c02-eeprom: ${board}, what is not stored`, () => {
    const memory = talk(board, (line) => {
      // Too many bytes wrap around in the page.
      select(line, wires, page + 1)
      for (let i = 0; i <= page; i++) line.send(i)
      line.stop()
      // No stop condition, no write. A start abandons the page.
      select(line, wires, 0)
      line.send(0x11)
      read(line, wires, 0)
      line.receive(0xff, true)
      line.stop()
      // A byte cut short does not count, the one before it does.
      select(line, wires, page * 4)
      line.send(0x22)
      for (let i = 0; i < 5; i++) line.clock(0)
      line.stop()
      // Without a start nobody listens.
      line.put(0, 1)
      line.send(0xa0, false)
      line.send(0x00, false)
      line.stop()
    })
    const expected = new Uint8Array(size).fill(0xff)
    for (let i = 0; i <= page; i++) expected[page + ((1 + i) % page)] = i
    expected[page * 4] = 0x22
    assert.deepEqual(memory, expected)
  })

  if (addressed)
    test(`c02-eeprom: ${board}, device addresses`, () => {
      const before = Uint8Array.from({ length: size }, (_, i) => (i ^ (i >> 8) * 37) & 255)
      const after = talk(board, (line) => {
        // Another kind of device is not answered, and neither is what follows.
        line.start()
        line.send(0x50, false)
        line.send(0x00, false)
        line.stop()
        // The block bits are the high part of the address.
        for (const at of [0x012, 0x112, 0x2fe, size - 2]) {
          read(line, wires, at)
          line.receive(before[at])
          line.receive(before[(at + 1) % size])
          line.receive(before[(at + 2) % size], true)
          line.stop()
        }
        // Reading without an address goes on after the last byte.
        line.start()
        line.send(0xa1 | ((size - 1) >> 8) << 1)
        line.receive(before[(((size - 1) >> 8) << 8) | 1], true)
        line.stop()
        // Polling after a write: answered at once.
        select(line, wires, 0x120)
        line.send(0x77)
        line.stop()
        line.start()
        line.send(0xa0)
        line.stop()
      }, before)
      before[0x120] = 0x77
      assert.deepEqual(after, before)
    })
}

test('c02-eeprom: only the wired half of the word reaches a Sega board', () => {
  // The same script written to the even address goes nowhere.
  const wires = { ...EEPROMS.sega }
  EEPROMS.sega.write = 0x200000
  try {
    assert.throws(() => talk('sega', (line) => read(line, wires, 0)), /acknowledgement/)
  } finally {
    EEPROMS.sega.write = wires.write
  }
})

const press = steps([8, ''], [4, 'b'], [4, ''], [4, 'b'], [4, ''])
for (const [board, { size }] of Object.entries(EEPROMS))
  test(`c02-eeprom: a program keeps its count on ${board}`, () => {
    const image = saver(board)
    const { core, game } = opened(image)
    assert.equal(game.ram, 'battery')
    play(game, press)
    assert.deepEqual([word(core, 0), word(core, 2)], [2, 0])
    const saved = game.battery().slice()
    assert.equal(saved.length, size)
    assert.deepEqual([...saved.subarray(size - 8, size - 4)], [2, 0xfd, 0x5a, 4])
    // Switched off and on, reset, a state in every phase, and rewind.
    const again = opened(image, saved)
    play(again.game, steps([4, '']))
    assert.equal(word(again.core, 0), 2)
    again.game.reset()
    play(again.game, press)
    assert.equal(word(again.core, 0), 4)
    again.game.load(game.save())
    play(again.game, steps([4, '']))
    assert.deepEqual([word(again.core, 0), word(again.core, 2)], [2, 0])
    play(game, press)
    assert.equal(word(core, 0), 4)
    assert.equal(game.rewind(press.length), press.length)
    assert.deepEqual(game.battery().slice(), saved)
    play(game, press)
    assert.deepEqual([word(core, 0), word(core, 2)], [4, 0])
  })

test('c02-eeprom: a state taken in the middle of a byte carries on', () => {
  // The script takes two to three frames, so the end of the first and second
  // cut it. Each round starts it a little later to cut it elsewhere.
  const wires = EEPROMS.codemasters
  const cuts = new Set()
  for (let round = 0; round < 12; round++) {
    const line = bus(wires)
    for (let i = 0; i < round * 5; i++) line.put(1, 1)
    for (let i = 0; i < 24; i++) {
      select(line, wires, i * 16)
      for (let b = 0; b < 8; b++) line.send(i * 8 + b)
      line.stop()
    }
    const image = pins('codemasters', line.bytes)
    const { game } = opened(image)
    for (let i = 1; i < 4; i++) {
      game.frame(0, 0)
      const state = game.save()
      // Phase and clock count of the chip, see docs/m3.md.
      const [phase, clocks] = state.subarray(36 + 0x22000 + wires.size + 118 + 39 + 3)
      if (phase) cuts.add(`${phase}:${clocks}`)
      const other = opened(image)
      other.game.load(state)
      assert.deepEqual(other.game.save(), state)
      for (let n = i; n < 5; n++) other.game.frame(0, 0)
      assert.equal(word(other.core, 0), 0x600d)
      for (let at = 0; at < 24 * 16; at++) assert.equal(other.game.battery()[at], at % 16 < 8 ? (at >> 4) * 8 + (at % 16) : 0xff)
    }
  }
  assert.ok(cuts.size >= 4, `cut at phase and clock ${[...cuts].join(', ')}`)
})

test('an EEPROM on an unknown board is named, not passed off as working', () => {
  const image = saver('sega')
  image.set(new TextEncoder().encode('GM T-99999 -00'), 0x180)
  assert.equal(opened(image).game.ram, 'none')
  image.set([0x52, 0x41, 0xe8, 0x40, 0x00, 0x20, 0x00, 0x01, 0x00, 0x20, 0x00, 0x01], 0x1b0) // RA
  const { game } = opened(image)
  assert.equal(game.ram, 'eeprom')
  assert.equal(game.battery(), undefined)
  // A longer code that begins like a known one is another game.
  image.set(new TextEncoder().encode('GM G-40601 -00'), 0x180)
  assert.equal(opened(image).game.ram, 'eeprom')
})
