// The Z80 inside the console: HALT, mode 2, the length of the interrupt line,
// ports, and save states that have to carry all of it. checks/cpu/z80-cases.c
// has the same instructions without the console.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { boot, publicFrame } from '../lab/trace.js'
import { loadState, saveState } from '../web/state.js'
import { assemble } from './m68k.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const module = await WebAssembly.compile(await readFile(new URL('player.wasm', site)))

// Counters in Z80 RAM. The 68000 copies them to $FF0000 in the middle of every frame.
const TICKS = 0, WAKES = 1, STRAY = 2, PORT = 3, FLAGS = 4, RETURN = 6, LENGTH = 16
// The core keeps 68000 RAM as 16-bit words, which are little-endian here.
const counters = (core) => new Uint8Array(core.memory.buffer, core.wram(), LENGTH).map((_, i, ram) => ram[i ^ 1])
const at = (offset) => [0x80 + offset, 0x1c]

// `main` is the loop, `pause` the number of 13-cycle turns that the handler waits.
// It takes 136 cycles, or 159 + 13 * pause, accepting the interrupt included.
// With `hold` the 68000 keeps the Z80 off its bus from the middle of a frame until
// the interrupt line is released, so that every interrupt but the first few is lost.
function cartridge({ mode, main, pause, hold = false }) {
  const program = new Uint8Array(0x100)
  const handler = [
    0xe3, 0x22, ...at(RETURN), 0xe3, //  ex (sp),hl; ld (return),hl; ex (sp),hl
    0xf5, 0x3a, ...at(TICKS), 0x3c, 0x32, ...at(TICKS), // push af; count
    ...(pause ? [0xc5, 0x06, pause, 0x10, 0xfe, 0xc1] : []), // push bc; ld b,n; djnz *; pop bc
    0xf1, 0xfb, 0xed, 0x4d, //           pop af; ei; reti
  ]
  const stray = [0xf5, 0x3a, ...at(STRAY), 0x3c, 0x32, ...at(STRAY), 0xf1, 0xfb, 0xed, 0x4d]
  program.set([
    0xf3, 0x31, 0x80, 0x1c, //           di; ld sp,$1C80
    0x3e, 0x1b, 0xed, 0x47, //           ld a,$1B; ld i,a
    0x21, 0x80, 0x00, 0x22, 0xff, 0x1b, // ld hl,$80; ld ($1BFF),hl   the vector at I:FF
    0xdb, 0x10, 0x32, ...at(PORT), //    in a,($10); ld (port),a
    0xd3, 0x10, //                       out ($10),a
    0xed, mode === 2 ? 0x5e : 0x56, //   im 2 or im 1
    0xfb, 0xc3, 0xc0, 0x00, //           ei; jp main
  ])
  program.set(mode === 2 ? stray : handler, 0x38)
  program.set(mode === 2 ? handler : stray, 0x80)
  program.set(main, 0xc0)

  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea $c00004,a4
    move.w #$8004,(a4)
    move.w #$8144,(a4)
    move.w #$100,$a11100
    move.w #$100,$a11200
    lea program(pc),a0
    lea $a00000,a1
    move.w #255,d0
    load: move.b (a0)+,(a1)+
    dbra d0,load
    lea $a01c80,a1
    moveq #15,d0
    clear: clr.b (a1)+
    dbra d0,clear
    move.w #0,$a11200
    moveq #40,d0
    pause: dbra d0,pause
    move.w #$100,$a11200
    move.w #0,$a11100
    frame: move.w (a4),d0
    btst #3,d0
    beq frame
    ${hold ? `moveq #60,d0
    late: dbra d0,late
    move.w #0,$a11100` : ''}
    display: move.w (a4),d0
    btst #3,d0
    bne display
    move.w #$100,$a11100
    wait: btst #0,$a11100
    bne wait
    lea $a01c80,a1
    lea $ff0000,a2
    moveq #15,d0
    copy: move.b (a1)+,(a2)+
    dbra d0,copy
    ${hold ? '' : 'move.w #0,$a11100'}
    bra frame
    program: nop`, { base: 0x200 })
  const rom = new Uint8Array(0x4000)
  const view = new DataView(rom.buffer)
  rom.set(bytes, 0x200)
  rom.set(program, labels.program)
  view.setUint32(0, 0xfffe00)
  for (let vector = 1; vector < 64; vector++) view.setUint32(vector * 4, labels.start)
  rom.set(new TextEncoder().encode('SEGA GENESIS    '), 0x100)
  rom.set(new TextEncoder().encode('U  '), 0x1f0)
  return rom
}

// halt; count a wake; ld a,i; push af; pop hl; ld (flags),hl; again
const sleeper = [0x76, 0x3a, ...at(WAKES), 0x3c, 0x32, ...at(WAKES), 0xed, 0x57, 0xf5, 0xe1, 0x22, ...at(FLAGS), 0x18, 0xef]
// ei; nop; again. An interrupt can only come after the nop or the jump.
const enabler = [0xfb, 0x00, 0x18, 0xfc]
// ld a,i; push af; pop hl; ld (flags),hl; count a wake; again
const reader = [0xed, 0x57, 0xf5, 0xe1, 0x22, ...at(FLAGS), 0x3a, ...at(WAKES), 0x3c, 0x32, ...at(WAKES), 0x18, 0xf0]

function run(options, frames) {
  const { core } = boot(module, cartridge(options))
  for (let i = 0; i < frames; i++) core.run_frame(0, 0)
  return counters(core)
}

test('HALT sleeps until the vertical interrupt, in modes 1 and 2', () => {
  for (const mode of [1, 2]) {
    const seen = run({ mode, main: sleeper, pause: 20 }, 103)
    const more = run({ mode, main: sleeper, pause: 20 }, 203)
    assert.equal((more[TICKS] - seen[TICKS]) & 255, 100, `mode ${mode}: one interrupt a frame`)
    assert.equal((more[WAKES] - seen[WAKES]) & 255, 100, `mode ${mode}: HALT ends once a frame`)
    assert.equal(more[STRAY], 0, `mode ${mode}: the other vector is not used`)
    assert.deepEqual([...more.slice(RETURN, RETURN + 2)], [0xc1, 0x00], 'the handler returns behind HALT')
    assert.equal(more[PORT], 0xff, 'ports read as FF')
    assert.equal(more[FLAGS] & 4, 4, 'LD A,I shows that interrupts are on')
  }
})

test('the interrupt line lasts 171 cycles: a handler that is done sooner runs twice', () => {
  const ticks = (pause) => (run({ mode: 1, main: sleeper, pause }, 203)[TICKS] - run({ mode: 1, main: sleeper, pause }, 103)[TICKS]) & 255
  assert.equal(ticks(0), 200) // 136 cycles
  assert.equal(ticks(1), 100) // 172 cycles
})

test('an interrupt is lost while the 68000 holds the bus', () => {
  const [seen, more] = [103, 203].map((frames) => run({ mode: 1, main: reader, pause: 20, hold: true }, frames))
  assert.equal(more[TICKS], seen[TICKS])
  assert.notEqual(more[WAKES], seen[WAKES])
  assert.equal(more[FLAGS] & 4, 4, 'interrupts are still on')
})

// A frame begins with the interrupt, so a state from between EI and the next
// instruction shows at once if that is missing. HALT and IFF2 only show when the
// interrupt is lost.
test('a console that was never on continues these programs exactly from a state', () => {
  for (const mode of [1, 2])
    for (const hold of [false, true])
      for (const [name, main] of Object.entries({ sleeper, enabler, reader })) {
        const image = cartridge({ mode, main, pause: 20, hold })
        const { core } = boot(module, image)
        const frame = (console) => [publicFrame(console, 0, 0).join(), ...counters(console)]
        for (let i = 0; i < 10; i++) frame(core)
        for (let i = 0; i < 25; i++) {
          const state = saveState(core)
          const other = boot(module, image).core
          loadState(other, state)
          for (let n = 0; n < 3; n++) assert.deepEqual(frame(other), frame(core), `${name}, mode ${mode}, hold ${hold}, state ${i}, frame ${n}`)
          loadState(core, state)
          frame(core)
        }
      }
})
