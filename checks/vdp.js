// How long the VDP takes, and what the 68000 and the Z80 see of it. The tests
// named after patch c07 fail without it:
//   python3 build.py --without c07-vdp-timing
//   GENC_SITE=build/without node --test checks/vdp.js
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { boot, publicFrame, sha1 } from '../lab/trace.js'
import { finish, mixWords } from '../web/recording.js'
import { session } from '../web/session.js'
import { loadState, saveState } from '../web/state.js'
import { assemble } from './m68k.js'
import { JOB, TURN, meter } from './scenes.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))
const word = (core, at) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)[at >> 1]
const long = (core, at) => word(core, at) * 0x10000 + word(core, at + 2)

// Accesses a line, with the display on and in blanking. The table in
// docs/m7-video.md says where they come from.
const RATES = {
  40: { dma: [18, 204], fill: [17, 204], copy: [9, 102] },
  32: { dma: [16, 166], fill: [15, 166], copy: [8, 83] },
}
const LINE = 3420 / 7 // 68000 cycles
const CRAM = 3

// Runs every job after one that does nothing in the same place. Returns how
// many lines each took, how often it was seen busy, and the status words.
function measure(jobs) {
  const { core } = boot(module, meter(jobs.flatMap((job) => [{ ...job, kind: 'none' }, job])))
  for (let i = 0; !word(core, 0); i++) {
    assert.ok(i < 1000, 'the cartridge never finished')
    core.run_frame(0, 0)
  }
  const at = (i) => 0x1000 + i * JOB
  return jobs.map((_, i) => ({
    lines: ((long(core, at(i * 2)) - long(core, at(i * 2 + 1))) * TURN) / LINE,
    busy: long(core, at(i * 2 + 1) + 4),
    status: Array.from({ length: 8 }, (_, n) => word(core, at(i * 2 + 1) + 8 + n * 2)),
  }))
}
const within = (value, low, high, what) => assert.ok(value >= low && value <= high, `${what}: ${value.toFixed(2)}, not ${low.toFixed(2)} to ${high.toFixed(2)}`)
const places = [32, 40].flatMap((width) => [
  { width, h40: width === 40, blank: true, off: 1, where: 'VBlank' },
  { width, h40: width === 40, blank: false, off: 0, where: 'display' },
  { width, h40: width === 40, blank: false, on: false, off: 1, where: 'display switched off' },
])

test('c07-vdp-timing: transfers take as long as the table says', () => {
  const jobs = places.flatMap((place) =>
    ['dma', 'fill', 'copy'].map((kind) => ({ ...place, kind, count: place.off ? 1024 : 128, target: 0x4000 })))
  measure(jobs).forEach(({ lines, busy }, i) => {
    const { kind, count, off, width, where } = jobs[i]
    const expected = (count * (kind === 'dma' ? 2 : 1)) / RATES[width][kind][off]
    // Writing the registers takes less than a line.
    within(lines, expected - 0.1, expected + 0.7, `${kind} of ${count}, H${width}, ${where}`)
    // The 68000 is stopped for the first kind, and sees the others go on.
    if (kind === 'dma') assert.equal(busy, 0)
    else assert.ok(busy > expected * 8, `${kind} seen busy ${busy} times in ${expected.toFixed(1)} lines`)
  })
})

test('c07-vdp-timing: a transfer changes speed where blanking begins or ends', () => {
  const [late, early] = measure([
    { kind: 'dma', count: 5200, blank: true, until: 2 },
    { kind: 'dma', count: 3840, blank: false, until: 2 },
  ])
  // 37 lines of blanking take 7,548 of 10,400 bytes. A start that is a tenth
  // of a line later makes the end a line later.
  within(late.lines, 193, 202, 'out of VBlank')
  within(early.lines, 241, 245, 'into VBlank')
})

test('c07-vdp-timing: the 68000 waits for a full FIFO, but not in blanking', () => {
  const jobs = places.flatMap((place) => [
    { ...place, kind: 'burst', count: 64, target: 0x7000 },
    { ...place, kind: 'write', count: 64, target: 0x7000 },
    { ...place, kind: 'write', count: 64, code: CRAM, target: 0 },
  ])
  measure(jobs).forEach(({ lines, status }, i) => {
    const { kind, off, width, where, code } = jobs[i]
    const what = `${kind}, H${width}, ${where}`
    const [empty, full] = [9, 8].map((bit) => status.map((word) => (word >> bit) & 1))
    if (off) {
      within(lines, 1.3, 2.7, what)
      if (kind === 'write') assert.deepEqual([empty.includes(0), full.includes(1)], [false, false], what)
      return
    }
    // The last four stay in the FIFO.
    const slots = 60 * (code === CRAM ? 1 : 2)
    within(lines, slots / RATES[width].dma[0] - 0.1, slots / RATES[width].dma[0] + 0.7, what)
    if (kind !== 'write') return
    assert.ok(!empty.includes(1), `${what}: never empty`)
    // Between two looks the VDP gets nearly two of these out, and one byte.
    assert.equal(full[0], 0, what)
    if (code !== CRAM) assert.deepEqual(full.slice(4), [1, 1, 1, 1], what)
  })
})

// ---- Interrupts and the Z80

// `load` puts the Z80 program into its RAM and leaves it in reset, with the bus
// taken. `turns` reads its count into d1.
function cartridge(source, program) {
  const { bytes, labels } = assemble(`${source}
  load: move.w #$100,$a11100
    move.w #$100,$a11200
    lea program(pc),a0
    lea $a00000,a1
    moveq #63,d0
  byte: move.b (a0)+,(a1)+
    dbra d0,byte
    move.w #0,$a11200
    moveq #40,d0
  pause: dbra d0,pause
    rts
  turns: move.w #$100,$a11100
  wait: btst #0,$a11100
    bne wait
    move.b $a01c81,d1
    lsl.w #8,d1
    move.b $a01c80,d1
    move.w #0,$a11100
    rts
  program: nop`, { base: 0x200 })
  const rom = new Uint8Array(0x4000)
  const view = new DataView(rom.buffer)
  rom.set(bytes, 0x200)
  rom.set(program, labels.program)
  view.setUint32(0, 0xfffe00)
  for (let vector = 1; vector < 64; vector++) view.setUint32(vector * 4, labels.other)
  view.setUint32(4, labels.start)
  view.setUint32(30 * 4, labels.vint)
  rom.set(new TextEncoder().encode('SEGA GENESIS    '), 0x100)
  rom.set(new TextEncoder().encode('U  '), 0x1f0)
  return rom
}

// Counts in $1C80 of Z80 RAM: inc hl, store, and with `bus` a read of the
// 68000's bus in every turn.
const looper = (bus) => [
  0xf3, 0x21, 0x00, 0x00, //              di; ld hl,0
  0x23, 0x22, 0x80, 0x1c, //        turn: inc hl; ld ($1C80),hl
  ...(bus ? [0x3a, 0x00, 0x80] : []), // ld a,($8000)
  0x18, bus ? 0xf7 : 0xfa, //             jr turn
]

// From line 0 on: reads the Z80's count, sends `count` words to VRAM, and
// reads it again. $FF0002 is the line on which the V-int came, $FF0004 how
// many turns the Z80 has made meanwhile.
function crossing({ count, bus }) {
  return cartridge(`
  start: move.w #$2700,sr
    lea $c00004,a4
    move.w #$8004,(a4)
    move.w #$8174,(a4)
    move.w #$8c81,(a4)
    move.w #$8f02,(a4)
    bsr load
    move.w #$100,$a11200
    move.w #0,$a11100
    move.w #$2500,sr
    moveq #0,d6
  again: move.w (a4),d0
    btst #3,d0
    beq again
  top: move.w (a4),d0
    btst #3,d0
    bne top
    moveq #0,d5
    bsr turns
    move.w d1,d2
    move.w #$${(0x9300 | (count & 255)).toString(16)},(a4)
    move.w #$${(0x9400 | (count >> 8)).toString(16)},(a4)
    move.w #$9500,(a4)
    move.w #$96c0,(a4)
    move.w #$977f,(a4)
    move.l #$40000080,(a4)
  seen: tst.w d5
    beq seen
    bsr turns
    sub.w d2,d1
    move.w d1,$ff0004
    move.w d5,$ff0002
    addq.w #1,$ff0000
    bra again
  vint: move.w $c00008,d5
    lsr.w #8,d5
    rte
  other: bra other`, looper(bus))
}
function crossed(options) {
  const { core } = boot(module, crossing(options))
  for (let i = 0; i < 12; i++) core.run_frame(0, 0)
  assert.ok(word(core, 0) > 3)
  return { line: word(core, 2), turns: word(core, 4) }
}

test('c07-vdp-timing: an interrupt waits for the end of a transfer', () => {
  assert.equal(crossed({ count: 16, bus: false }).line, 224)
  // 225 lines at 18 bytes leave 3,630 of 7,680, which take 17.8 lines more. The
  // counter goes on with 229 after 234, so it shows 235 or 236 on lines 241 and 242.
  within(crossed({ count: 3840, bus: false }).line, 235, 236, 'line')
})

test('c07-vdp-timing: the Z80 runs during a transfer until it needs the bus', () => {
  // 243 lines of 228 cycles, 34 a turn, or 47 when it reads the bus.
  const [free, stopped] = [false, true].map((bus) => crossed({ count: 3840, bus }).turns)
  within(free, 1600, 1660, 'turns')
  within(stopped, 0, 20, 'turns with the bus')
  // Without a long transfer the bus is no hindrance.
  assert.ok(crossed({ count: 16, bus: true }).turns > 1000)
})

// The 68000 sets the registers for a transfer of `count` words and lets the Z80
// send the command, if `go`. After that it only counts turns of 30 cycles.
function started({ count, go }) {
  return cartridge(`
  start: move.w #$2700,sr
    lea $c00004,a4
    move.w #$8004,(a4)
    move.w #$8154,(a4)
    move.w #$8c81,(a4)
    move.w #$8f02,(a4)
    lea $ff8000,a0
    move.w #${count - 1},d0
  stuff: move.w d0,(a0)+
    dbra d0,stuff
    move.w #$${(0x9300 | (count & 255)).toString(16)},(a4)
    move.w #$${(0x9400 | (count >> 8)).toString(16)},(a4)
    move.w #$9500,(a4)
    move.w #$96c0,(a4)
    move.w #$977f,(a4)
    bsr load
    move.w #$100,$a11200
    move.w #0,$a11100
  other: addq.w #1,$ff0000
    bra other
  vint: rte`, [
    0xf3, 0x21, 0x00, 0x60, 0xaf, //        di; ld hl,$6000; xor a
    0x06, 0x07, 0x77, 0x10, 0xfd, //        the bank register: seven zeros
    0x3c, 0x77, 0x77, //                    and two ones for $C00000
    0x3e, 0x40, 0x32, 0x04, 0x80, //        ld a,$40; ld ($8004),a   the upper byte
    0x3e, go ? 0x80 : 0, 0x32, 0x05, 0x80, // ld a,$80; ld ($8005),a   the lower one
    0x21, 0x00, 0x00, //                    ld hl,0
    0x23, 0x22, 0x80, 0x1c, 0x18, 0xfa, //  turn: inc hl; ld ($1C80),hl; jr turn
  ])
}

// The core lets the Z80 run behind the 68000, so when exactly is not looked at.
// Without c07 this passes too, but a native build writes through a null pointer.
test('a transfer that the Z80 starts stops the 68000 and not the Z80', () => {
  const count = 2048
  const [idle, sent] = [false, true].map((go) => {
    const { core } = boot(module, started({ count, go }))
    for (let i = 0; i < 5; i++) core.run_frame(0, 0)
    const state = saveState(core)
    return { turns: word(core, 0), video: state.subarray(36 + 0x10000), z80: state.subarray(36 + 0x20000, 36 + 0x22000) }
  })
  // 4,096 bytes take 20 lines in blanking and 228 with the display on.
  within(((idle.turns - sent.turns) * 30) / LINE, 20, 229, 'lines without the 68000')
  assert.deepEqual([...sent.z80.slice(0x1c80, 0x1c82)], [...idle.z80.slice(0x1c80, 0x1c82)])
  for (let i = 0; i < count; i++) assert.equal(sent.video[i * 2] * 256 + sent.video[i * 2 + 1], count - 1 - i)
})

// ---- States

// Writes, two-slot writes, progress, kind of DMA, its slots, its progress.
const TIMING = 36 + 0x22000 + 2204
const LENGTH = 15
const timing = (state) => {
  const view = new DataView(state.buffer, state.byteOffset + TIMING, LENGTH)
  return { writes: view.getUint8(0), kind: view.getUint8(6), slots: view.getUint32(7, true), progress: view.getUint32(11, true) }
}
// Each of these is still going on when a frame ends, which is at line 224.
const crossers = meter([
  { kind: 'fill', count: 6000, blank: false, target: 0x4000, until: 2 },
  { kind: 'copy', count: 3000, blank: false, target: 0x4000, until: 2 },
  { kind: 'dma', count: 3840, blank: false, until: 2 },
  { kind: 'burst', count: 4000, blank: false, target: 0x4000, until: 2 },
])

test('c07-vdp-timing: a state taken during a transfer or with a filled FIFO is exact', () => {
  const { core } = boot(module, crossers)
  const other = boot(module, crossers).core
  const seen = new Set()
  const frames = (console, n) => Array.from({ length: n }, () => [publicFrame(console, 0, 0).join(), sha1(saveState(console))].join())
  for (let i = 0; i < 40; i++) {
    core.run_frame(0, 0)
    const state = saveState(core)
    const { writes, kind, slots, progress } = timing(state)
    if (slots) {
      seen.add(['dma', 'fill', 'copy'][kind])
      assert.ok(progress > 0 && progress < slots * 3420)
    }
    if (writes) seen.add('writes')
    loadState(other, state)
    const expected = frames(other, 3)
    loadState(other, state)
    assert.deepEqual(frames(other, 3), expected, `loaded again, frame ${i}`)
    // The console that never stopped agrees.
    if (i % 4 === 0) {
      const same = boot(module, crossers).core
      for (let n = 0; n <= i; n++) same.run_frame(0, 0)
      assert.deepEqual(frames(same, 3), expected, `frame ${i}`)
    }
    if (!slots && !writes) continue
    // Forgetting it makes a difference, so it is this that was tested.
    const forged = state.slice()
    forged.fill(0, TIMING, TIMING + LENGTH)
    const words = new Uint32Array(forged.buffer)
    words[3] = finish(mixWords(forged.length - 16, words.subarray(4)))
    loadState(other, forged)
    assert.notDeepEqual(frames(other, 3), expected, `frame ${i} without it`)
  }
  assert.deepEqual([...seen].sort(), ['copy', 'dma', 'fill', 'writes'])
})

test('c07-vdp-timing: rewind lands inside a transfer', () => {
  const { exports: core } = new WebAssembly.Instance(module)
  const game = session(core)
  assert.ok(game.open(crossers, sha1(crossers), 0))
  const states = []
  for (let i = 0; i < 60; i++) {
    game.frame(0, 0)
    states.push(sha1(game.save()))
  }
  let inside = 0
  for (let i = 1; i <= 40; i++) {
    assert.equal(game.rewind(1), 1)
    const state = game.save()
    const { writes, slots } = timing(state)
    if (writes || slots) inside++
    assert.equal(sha1(state), states[59 - i])
  }
  assert.ok(inside > 5, `${inside} of them`)
})
