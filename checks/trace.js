// Tests the trace tooling and shows that the generated cartridges do what
// they claim. The comparison against the oracle is npm run m1:check.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { bits } from '../lab/pads.js'
import { STREAMS, boot, compare, compress, digest, drift, expand, finish, mixWords, publicFrame } from '../lab/trace.js'
import { assemble } from './m68k.js'
import { faults, scenes, stage } from './scenes.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))
const ram = (core) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)
const signed = (word) => (word << 16) >> 16

function play(image, frames, pad1 = '', pad2 = '') {
  const { core, loaded } = boot(module, image)
  let last, peak = 0
  for (let i = 0; i < frames; i++) {
    last = publicFrame(core, bits(pad1), bits(pad2))
    for (const sample of new Int16Array(core.memory.buffer, core.audio_buffer(), 1600)) peak = Math.max(peak, Math.abs(sample))
  }
  return { core, loaded, last, peak, ram: ram(core) }
}

test('the assembler encodes known instructions', () => {
  const source = `
    here: move.l #$c0000000,(a4)
    move.b 1(a1,d1.w),d0
    movem.l d0-d7/a0-a3,-(sp)
    movem.l (sp)+,d0-d7/a0-a3
    lea there(pc),a0
    cmpi.w #40,d2
    btst #4,d0
    divu.w d1,d2
    roxl.b #3,d2
    bne.s here
    dbra d0,here
    there: jmp $ff0000`
  const { bytes } = assemble(source, { base: 0x200 })
  assert.equal(
    Buffer.from(bytes).toString('hex').replace(/(....)/g, '$1 ').trim(),
    '28bc c000 0000 1031 1001 48e7 fff0 4cdf 0fff 41fa 0014 0c42 0028 0800 0004 84c1 e712 66dc 51c8 ffda 4ef9 00ff 0000',
  )
  assert.throws(() => assemble('bra.s missing'), /unknown symbol missing/)
})

test('the hash is MurmurHash3', () => {
  // The library folds in the length last. Here it is the seed.
  assert.equal(finish(mixWords(0, [0x74736574]) ^ 4), 0xba6bd213)
})

test('pad streams survive compression', () => {
  const frames = [[0, 0], [0, 0], [32, 0], [32, 4], [32, 4], [0, 0]]
  assert.deepEqual(compress(frames), [[2, 0, 0], [1, 32, 0], [2, 32, 4], [1, 0, 0]])
  assert.deepEqual(expand(compress(frames)), frames)
})

test('a changed hash, a trap and a changed oracle are all reported', () => {
  const frames = Array.from({ length: 130 }, () => [0, 0])
  const rows = Uint32Array.from({ length: 130 * STREAMS.length }, (_, i) => i * 7919)
  let frame = 0
  const replay = (change) => {
    frame = 0
    return compare(() => {
      const row = rows.slice(frame * STREAMS.length, ++frame * STREAMS.length)
      change(row, frame)
      return row
    }, frames, rows)
  }
  assert.equal(replay(() => {}), undefined)
  const one = replay((row, n) => n === 100 && (row[1] ^= 1))
  assert.equal(one.frame, 100)
  assert.deepEqual(one.streams.map(({ stream }) => stream), ['audio'])
  assert.equal(one.streams[0].actual, (one.streams[0].expected ^ 1) >>> 0)
  assert.deepEqual(replay((_, n) => { if (n === 3) throw Error('unreachable') }), { frame: 3, trap: 'unreachable', streams: [] })

  const before = digest(rows)
  assert.equal(drift(before, digest(rows)), undefined)
  rows[99 * STREAMS.length + 2] ^= 1
  const { from, to, stream } = drift(before, digest(rows))
  assert.deepEqual([from, to, stream], [61, 120, 'ram'])
})

test('the scenes cover both video standards, widths and interlace', () => {
  const shapes = scenes.map(({ name, image, chosen }) => {
    const { core, loaded } = play(image, 3)
    assert.equal(loaded, chosen, name)
    return [name, core.is_pal(), core.frame_width(), core.frame_height()].join()
  })
  assert.deepEqual(shapes, ['stage,0,320,224', 'stage-pal,1,256,240', 'stage-interlace,0,320,448', 'faults,0,256,224', 'banks,0,320,224', 'eeprom-sega,0,256,224',
    'eeprom-ea,0,256,224', 'eeprom-codemasters,0,256,224', 'mouse,0,320,224'])
})

test('the stage runs both interrupts, both sound programs and both pads', () => {
  const idle = play(stage(), 90)
  assert.ok(idle.ram[0] > 80, `${idle.ram[0]} V-ints`)
  assert.ok(idle.ram[1] >= 27, `${idle.ram[1]} H-ints a frame`)
  // The Z80 passes on the YM2612 status: busy, and timer A has expired.
  assert.equal(idle.ram[0x18] >> 8, 0x81)
  assert.ok(idle.peak > 3000, `peak ${idle.peak}`)
  // $FF0024 holds x and y for each pad. The second pair is pad 2.
  assert.deepEqual([...idle.ram.slice(0x12, 0x16)], [0, 0, 0, 0])
  const one = play(stage(), 90, 'right+down')
  const two = play(stage(), 90, '', 'left+up')
  assert.ok(one.ram[0x12] > 150 && one.ram[0x13] > 75 && !one.ram[0x14] && !one.ram[0x15])
  assert.ok(signed(two.ram[0x14]) < -150 && signed(two.ram[0x15]) < -75 && !two.ram[0x12])
  assert.equal(new Set([idle, one, two].map(({ last }) => last[0])).size, 3, 'the picture follows both pads')
  // Pad 2 also sets the PSG pitch, by way of the Z80.
  assert.notEqual(idle.last[1], two.last[1])
})

test('the fault program takes every exception and can halt', () => {
  const run = play(faults(), 60)
  const seen = {}
  for (let at = 0x800; at < 0x2800; at += 8) if (run.ram[at]) seen[run.ram[at]] = (seen[run.ram[at]] ?? 0) + 1
  // Bus errors (2) cannot be provoked and the core has no trace mode (9).
  assert.deepEqual(Object.keys(seen).map(Number), [3, 4, 5, 6, 7, 8, 10, 11, 32, 33, 47])
  const laps = run.ram[0]
  assert.ok(laps > 50)
  for (let i = 0; i < 5; i++) run.core.run_frame(bits('c'), 0)
  const halted = run.ram[0]
  for (let i = 0; i < 5; i++) run.core.run_frame(0, 0)
  assert.equal(run.ram[0], halted)
})
