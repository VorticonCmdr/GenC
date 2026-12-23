// Generated cartridges for the trace check. No copyrighted code or data.
//
// stage()  draws two scrolling planes, a window and 40 sprites, and moves
//          data with every kind of VDP DMA. V-int and H-int are both busy.
//          The 68000 plays one FM voice. A Z80 program plays another, the
//          PSG and the DAC. Pads 1 and 2 steer sprites and scrolling.
// faults() takes every exception a cartridge can cause, once a frame.
// banks()  has 5 MiB and switches all of it through $A130F3 to $A130FF, with
//          battery RAM behind $A130F1.
// saver()  keeps a count in a serial EEPROM, one clock edge at a time.
// split()  has two chips with a gap between them. Not a trace case.
// mouser() reads a Sega Mouse in either port.
// aimer()  has a cursor that a pointing profile can move. Not a trace case.
// meter()  times what the VDP does for a list of transfers. Not a trace case.
import { bits, steps, wander } from '../lab/pads.js'
import { assemble } from './m68k.js'

const REGIONS = { U: 1, J: 2, E: 3 }
const TILES = 0x4000
const PALETTE = 0x4800
const SINE = 0x4900
const Z80 = 0x4b00
const VOICE = 0x4e00

const words = (list) => Uint8Array.from(list.flatMap((word) => [(word >> 8) & 255, word & 255]))
const list = (bytes) => Array.from(bytes, (byte) => '$' + byte.toString(16)).join(',')

function image(program, vectors, region, title, blocks = {}) {
  const rom = new Uint8Array(0x8000)
  const view = new DataView(rom.buffer)
  view.setUint32(0, 0x00fffe00)
  for (let vector = 1; vector < 64; vector++) view.setUint32(vector * 4, vectors[vector] ?? vectors.other)
  const text = (at, string) => rom.set(new TextEncoder().encode(string), at)
  text(0x100, 'SEGA GENESIS    ')
  text(0x120, title)
  view.setUint32(0x1a4, rom.length - 1)
  text(0x1f0, region.padEnd(3))
  if (program.length > TILES - 0x200) throw Error('The program is too long')
  rom.set(program, 0x200)
  for (const [at, bytes] of Object.entries(blocks)) rom.set(bytes, Number(at))
  return rom
}

// VDP command words.
export const command = (code, address) =>
  '#$' + ((((code & 3) << 30) | ((address & 0x3fff) << 16) | ((code & 0x3c) << 2) | (address >> 14)) >>> 0).toString(16)
const VRAM = 1
const CRAM = 3
const VSRAM = 5
const DMA = 0x20
const COPY = 0x30

const dmaRegisters = (count, source, kind = 0) => `
  move.w #$${(0x9300 | (count & 255)).toString(16)},(a4)
  move.w #$${(0x9400 | (count >> 8)).toString(16)},(a4)
  move.w #$${(0x9500 | (source & 255)).toString(16)},(a4)
  move.w #$${(0x9600 | ((source >> 8) & 255)).toString(16)},(a4)
  move.w #$${(0x9700 | kind | ((source >> 16) & 0x7f)).toString(16)},(a4)`
// Lengths are in words, source and target in bytes.
export const dma = (source, count, code, target) => `${dmaRegisters(count, source >> 1)}
  move.l ${command(code | DMA, target)},(a4)`

// 64 tiles. Every other one is mostly colour 0 so that the layers show through.
const tiles = Uint8Array.from({ length: 64 * 32 }, (_, i) => {
  const tile = i >> 5
  const row = (i >> 2) & 7
  const pixel = (x) => (tile & 1 ? (x ^ row) & (tile & 6 || 3) : x + row === 7) ? ((x * (1 + (tile >> 3)) + row + tile) & 15) : 0
  return (pixel((i & 3) * 2) << 4) | pixel((i & 3) * 2 + 1)
})
const palette = words(
  Array.from({ length: 64 }, (_, i) => ((i * 3) & 14) | (((i * 5 + 4) & 14) << 4) | (((i >> 2) & 14) << 8)),
)
const sine = words(Array.from({ length: 256 }, (_, i) => Math.round(24 * Math.sin((i * Math.PI) / 128))))

// Register and value pairs for one voice on channel 1 or 2: algorithm 4,
// feedback, detune, all envelope stages and vibrato from the LFO.
function voice(channel) {
  const pairs = []
  const operators = (base, values) => values.forEach((value, i) => pairs.push(base + i * 4 + channel, value))
  operators(0x30, [0x71, 0x32, 0x13, 0x01])
  operators(0x40, [0x23, 0x10, 0x2d, 0x08])
  operators(0x50, [0x5f, 0x99, 0x5f, 0x94])
  operators(0x60, [0x05, 0x85, 0x05, 0x07])
  operators(0x70, [0x02, 0x02, 0x02, 0x02])
  operators(0x80, [0x11, 0x16, 0x11, 0xa6])
  operators(0x90, [0x00, 0x00, 0x00, 0x0a])
  return [...pairs, 0xb0 + channel, 0x2c, 0xb4 + channel, 0xe3, 0xa4 + channel, 0x22, 0xa0 + channel, 0x69]
}
// LFO on, timer A running, then the voice. The caller keys it on.
const mainVoice = [0x22, 0x0b, 0x24, 0x80, 0x25, 0x02, 0x27, 0x05, ...voice(0)]

// The Z80 has the 60 or 50 Hz interrupt as its clock.
function soundProgram() {
  const code = []
  const labels = {}
  const fixes = []
  const at = (name) => (labels[name] = code.length)
  const put = (...bytes) => code.push(...bytes)
  const word = (opcode, name) => {
    fixes.push([code.length + opcode.length, name])
    put(...opcode, 0, 0)
  }
  const jr = (opcode, name) => put(opcode, (labels[name] - code.length - 2) & 255)
  const pairs = voice(1)

  put(0xf3) //                     di
  put(0x31, 0xf0, 0x1f) //         ld   sp,$1FF0
  word([0xc3], 'main') //          jp   main
  while (code.length < 0x38) put(0)
  put(0xf5, 0xe5) //               push af, push hl
  put(0x21, 0x00, 0x1f) //         ld   hl,$1F00      tick
  put(0x34) //                     inc  (hl)
  put(0xe1, 0xf1, 0xfb, 0xc9) //   pop  hl, pop af, ei, ret
  at('main')
  word([0x21], 'patch') //         ld   hl,patch
  put(0x06, pairs.length / 2) //   ld   b,pairs
  at('copy')
  put(0x7e, 0x32, 0x00, 0x40, 0x23) // ld a,(hl); ld ($4000),a; inc hl
  put(0x7e, 0x32, 0x01, 0x40, 0x23) // ld a,(hl); ld ($4001),a; inc hl
  jr(0x10, 'copy') //              djnz copy
  put(0x21, 0x00, 0x60) //         ld   hl,$6000      bank 0 of the 68000 bus
  put(0x06, 0x09) //               ld   b,9
  at('bank')
  put(0x36, 0x00) //               ld   (hl),0
  jr(0x10, 'bank') //              djnz bank
  put(0xfb) //                     ei
  at('wait')
  put(0x3a, 0x00, 0x1f) //         ld   a,($1F00)
  put(0x21, 0x01, 0x1f) //         ld   hl,$1F01      last tick seen
  put(0xbe) //                     cp   (hl)
  jr(0x28, 'wait') //              jr   z,wait
  put(0x77) //                     ld   (hl),a
  put(0xe6, 0x1f, 0x4f) //         and  31; ld c,a
  put(0xf6, 0xb0) //               or   $B0
  put(0x32, 0x11, 0x7f) //         ld   ($7F11),a     PSG channel 1 volume
  put(0x3e, 0xaa) //               ld   a,$AA
  put(0x32, 0x11, 0x7f) //         ld   ($7F11),a     PSG channel 1 period
  put(0x3a, 0x02, 0x1f) //         ld   a,($1F02)     pad 2, from the 68000
  put(0xe6, 0x3f) //               and  $3F
  put(0x32, 0x11, 0x7f) //         ld   ($7F11),a
  put(0x3e, 0xe5, 0x32, 0x11, 0x7f) // ld a,$E5; ld ($7F11),a   white noise
  put(0x79, 0x0f, 0xf6, 0xf0) //   ld   a,c; rrca; or $F0
  put(0x32, 0x11, 0x7f) //         ld   ($7F11),a     noise volume
  put(0x3e, 0x28, 0x32, 0x00, 0x40) // ld a,$28; ld ($4000),a   key register
  put(0x79, 0xb7) //               ld   a,c; or a
  put(0x3e, 0x01) //               ld   a,1           channel 2, all off
  put(0x20, 0x02) //               jr   nz,+2
  put(0x3e, 0xf1) //               ld   a,$F1         every 32 ticks: all on
  put(0x32, 0x01, 0x40) //         ld   ($4001),a
  put(0x3e, 0x2b, 0x32, 0x00, 0x40) // ld a,$2B; ld ($4000),a   DAC on
  put(0x3e, 0x80, 0x32, 0x01, 0x40) // ld a,$80; ld ($4001),a
  put(0x3e, 0x2a, 0x32, 0x00, 0x40) // ld a,$2A; ld ($4000),a   DAC data
  put(0x26, 0x80 | (SINE >> 8), 0x69) // ld h,$80+; ld l,c      ROM through the bank window
  put(0x11, 0x00, 0x1e) //         ld   de,$1E00
  put(0x06, 0x40) //               ld   b,64
  at('sample')
  put(0x7e, 0x12) //               ld   a,(hl); ld (de),a
  put(0xc6, 0x80) //               add  a,$80
  put(0x32, 0x01, 0x40) //         ld   ($4001),a
  put(0x23, 0x13) //               inc  hl; inc de
  jr(0x10, 'sample') //            djnz sample
  put(0x3a, 0x00, 0x40) //         ld   a,($4000)     YM2612 status
  put(0x32, 0x03, 0x1f) //         ld   ($1F03),a
  word([0xc3], 'wait') //          jp   wait
  at('patch')
  put(...pairs)
  for (const [offset, name] of fixes) {
    code[offset] = labels[name] & 255
    code[offset + 1] = labels[name] >> 8
  }
  return Uint8Array.from(code)
}

const SYMBOLS = {
  ctrl: 0xc00004, port: 0xc00000, psg: 0xc00011,
  busreq: 0xa11100, zreset: 0xa11200, zram: 0xa00000, ym: 0xa04000,
  tiles: TILES, palette: PALETTE, sine: SINE, z80: Z80, voice: VOICE,
  // Work RAM
  frame: 0xff0000, lines: 0xff0002, status: 0xff0004, hv: 0xff0006,
  pads: 0xff0010, held: 0xff0020, position: 0xff0024, timer: 0xff0030,
  hscroll: 0xff0400, vscroll: 0xff0900, sprites: 0xff0a00, churn: 0xff2000,
}

export function stage({ region = 'U', h40 = true, v30 = false, interlace = false, shadow = false, lines = true, columns = true } = {}) {
  const hex = (n) => '$' + n.toString(16)
  const registers = [
    0x8014, //                           H-int on
    0x8164 | (v30 ? 8 : 0) | 0x10, //    display, V-int and DMA on
    0x8230, 0x8334, 0x8407, //           plane A $C000, window $D000, plane B $E000
    0x857c, //                           sprites $F800
    0x8700, 0x8a07, //                   backdrop colour 0, H-int every 8 lines
    0x8b00 | (columns ? 4 : 0) | (lines ? 3 : 0),
    0x8c00 | (h40 ? 0x81 : 0) | (shadow ? 8 : 0) | (interlace ? 6 : 0),
    0x8d3f, 0x8f02, 0x9001, //           scroll table $FC00, step 2, planes 64 by 32
    0x9190, 0x9298, //                   window: right of column 32 and below row 24
  ]
  const { bytes, labels } = assemble(`
start:
  move.w #$2700,sr
  lea ctrl,a4
  lea port,a5
  lea registers(pc),a0
  moveq #${registers.length - 1},d0
setup:
  move.w (a0)+,(a4)
  dbra d0,setup
  lea $ff0000,a0
  move.w #$3eff,d0
wipe:
  clr.l (a0)+
  dbra d0,wipe
  move.l #$12345678,churn
  ${dma(PALETTE, 64, CRAM, 0)}
  ${dma(TILES, 1024, VRAM, 0)}
  move.l ${command(VRAM, 0xc000)},(a4)
  move.w #2047,d7
  moveq #0,d0
map:                              ; plane A: scattered tiles, flips, palettes and priority
  move.w d0,d1
  mulu.w #$9e5,d1
  andi.w #$f83f,d1
  move.w d1,(a5)
  addq.w #1,d0
  dbra d7,map
  move.w #$8f01,(a4)              ; copy plane A to plane B inside VRAM
  ${dmaRegisters(0x1000, 0xc000, 0xc0)}
  move.l ${command(COPY, 0xe000)},(a4)
copying:
  move.w (a4),d0
  btst #1,d0
  bne.s copying
  ${dmaRegisters(0x0fff, 0, 0x80)}
  move.l ${command(VRAM | DMA, 0xd000)},(a4)
  move.w #$2020,(a5)              ; fill the window plane
filling:
  move.w (a4),d0
  btst #1,d0
  bne.s filling
  move.w #$8f02,(a4)

  move.w #$100,busreq             ; load the sound program
  move.w #$100,zreset
granted:
  btst #0,busreq
  bne.s granted
  lea z80,a0
  lea zram,a1
  move.w #$2ff,d0
load:
  move.b (a0)+,(a1)+
  dbra d0,load
  move.w #0,zreset                ; the same line resets the YM2612
  moveq #40,d0
pause:
  dbra d0,pause
  move.w #$100,zreset
  lea voice,a0                    ; one FM voice from the 68000
  lea ym,a1
  moveq #${mainVoice.length / 2 - 1},d0
tune:
  move.b (a0)+,(a1)
  nop
  move.b (a0)+,1(a1)
  nop
  nop
  dbra d0,tune
  move.b #$28,(a1)
  nop
  move.b #$f0,1(a1)
  move.w #0,busreq
  move.b #$40,$a10009
  move.b #$40,$a1000b
  move.w #$2000,sr

main:                             ; arithmetic over 1 KiB of RAM, for the CPU's sake
  lea churn,a2
  move.w #255,d6
  move.l (a2),d5
mill:
  move.l d5,d0
  mulu.w #$4e6d,d0
  add.l d0,d5
  addx.l d5,d0
  ror.l #7,d5
  eor.l d6,d5
  move.w d5,d1
  ori.w #1,d1
  move.l d0,d2
  lsr.l #8,d2
  divu.w d1,d2
  bvs.s wide
  swap d2
wide:
  muls.w d1,d2
  abcd d2,d0
  move.l d0,(a2)+
  add.w d2,-2(a2)
  movem.w -4(a2),d3-d4            ; word MOVEM extends the sign to 32 bits
  muls.w d4,d3
  exg d3,d4
  roxr.l d3,d4
  addx.l d4,d5
  roxl.b #3,d2
  not.b -(a2)
  addq.l #1,a2
  tst.b d2
  dbmi d6,mill
  dbra d6,mill
  move.l d5,churn
  bra main

vint:
  movem.l d0-d7/a0-a3,-(sp)
  move.w (a4),status
  move.w $c00008,hv
  addq.w #1,frame
  clr.w lines
  ${dma(0xff0400, 480, VRAM, 0xfc00)}
  ${dma(0xff0900, 40, VSRAM, 0)}
  ${dma(0xff0a00, 160, VRAM, 0xf800)}
  move.w #$2300,sr                ; let H-int nest while the next frame is prepared

  lea $a10003,a0
  lea pads,a1
  bsr readpad
  lea $a10005,a0
  bsr readpad

  lea held,a0                     ; direction bits, 1 while held
  move.b pads,d0
  not.b d0
  move.b d0,(a0)+
  move.b pads+8,d1
  not.b d1
  move.b d1,(a0)
  lea position,a0
  bsr steer
  move.b d1,d0
  bsr steer

  lea hscroll,a0                  ; one wave a line for plane A, pad 2 for plane B
  lea sine,a1
  move.w frame,d2
  move.w position+4,d3
  neg.w d3
  move.w #239,d7
wave:
  move.w d2,d1
  andi.w #$ff,d1
  add.w d1,d1
  move.w 0(a1,d1.w),d0
  sub.w frame,d0
  move.w d0,(a0)+
  move.w d3,(a0)+
  addq.w #3,d2
  dbra d7,wave
  lea vscroll,a0
  move.w frame,d2
  moveq #19,d7
column:
  move.w d2,d1
  andi.w #$1ff,d1
  move.b 1(a1,d1.w),d0
  ext.w d0
  move.w d0,(a0)+
  move.w position+6,(a0)+
  addi.w #10,d2
  dbra d7,column

  lea sprites,a0                  ; 40 sprites of every size
  moveq #0,d7
build:
  move.w d7,d0
  mulu.w #29,d0
  add.w frame,d0
  andi.w #$ff,d0
  addi.w #$78,d0
  move.w d0,(a0)+
  move.w d7,d1
  andi.w #15,d1
  lsl.w #8,d1
  move.w d7,d2
  addq.w #1,d2
  cmpi.w #40,d2
  bne.s linked
  moveq #0,d2
linked:
  or.w d2,d1
  move.w d1,(a0)+
  move.w d7,d1
  mulu.w #$1b85,d1
  andi.w #$f83f,d1
  move.w d1,(a0)+
  move.w d7,d0
  mulu.w #53,d0
  sub.w frame,d0
  andi.w #$1ff,d0
  move.w d0,(a0)+
  addq.w #1,d7
  cmpi.w #40,d7
  bne build
  lea sprites,a0                  ; the first two follow the pads
  lea position,a1
  moveq #1,d7
follow:
  move.w (a1)+,d0
  addi.w #$100,d0
  move.w d0,6(a0)
  move.w (a1)+,d0
  addi.w #$e0,d0
  move.w d0,(a0)
  move.b #$0f,2(a0)
  move.w #$8009,4(a0)
  addq.l #8,a0
  dbra d7,follow

  move.w #$100,busreq             ; talk to the sound program
owned:
  btst #0,busreq
  bne.s owned
  move.b held+1,zram+$1f02
  move.b zram+$1f03,timer
  move.w frame,d0
  andi.w #63,d0
  bne.s quiet
  move.b #$a4,ym                  ; new pitch and key on once a second
  move.b frame+1,d1
  lsr.b #5,d1
  addi.b #$20,d1
  move.b d1,ym+1
  move.b #$a0,ym
  move.b #$69,ym+1
  move.b #$28,ym
  move.b #0,ym+1
  move.b #$28,ym
  move.b #$f0,ym+1
quiet:
  move.w #0,busreq
  movem.l (sp)+,d0-d7/a0-a3
  rte

steer:                            ; d0 holds direction bits, a0 an x and a y
  btst #2,d0
  beq.s noleft
  subq.w #2,(a0)
noleft:
  btst #3,d0
  beq.s noright
  addq.w #2,(a0)
noright:
  addq.l #2,a0
  btst #0,d0
  beq.s noup
  subq.w #1,(a0)
noup:
  btst #1,d0
  beq.s nodown
  addq.w #1,(a0)
nodown:
  addq.l #2,a0
  rts

readpad:                          ; the eight reads of the six-button protocol
  moveq #3,d7
toggle:
  move.b #$40,(a0)
  nop
  nop
  move.b (a0),(a1)+
  move.b #0,(a0)
  nop
  nop
  move.b (a0),(a1)+
  dbra d7,toggle
  move.b #$40,(a0)
  rts

hint:                             ; a new backdrop colour every eight lines
  move.l d0,-(sp)
  addq.w #1,lines
  move.w lines,d0
  add.w d0,d0
  andi.w #$0e,d0
  lsl.w #4,d0
  move.l ${command(CRAM, 0)},(a4)
  move.w d0,(a5)
  move.l (sp)+,d0
  rte

other:
  bra.s other
registers:
  dc.w ${registers.map(hex).join(',')}
`, { base: 0x200, symbols: SYMBOLS })
  return image(bytes, { 1: labels.start, 28: labels.hint, 30: labels.vint, other: labels.other }, region, 'GENC TRACE STAGE', {
    [TILES]: tiles, [PALETTE]: palette, [SINE]: sine, [Z80]: soundProgram(), [VOICE]: mainVoice,
  })
}

// Exceptions whose stacked address already points past the instruction, and
// those that stack the instruction itself. The second kind returns through a6.
const AFTER = [5, 6, 7, 9, 32, 33, 47]
const AT = [4, 8, 10, 11]

export function faults({ region = 'U' } = {}) {
  const handlers = [...AFTER, ...AT, 2, 3]
  const { bytes, labels } = assemble(`
start:
  move.w #$2700,sr
  lea ctrl,a4
  lea port,a5
  move.w #$8004,(a4)
  move.w #$8164,(a4)
  move.w #$8700,(a4)
  move.w #$8c00,(a4)
  move.w #$8f02,(a4)
  move.b #$40,$a10009
  move.b #$88,psg                 ; PSG channel 0
  move.b #$08,psg
  move.b #$92,psg
  lea $ff0000,a0
  move.w #$1fff,d0
wipe:
  clr.l (a0)+
  dbra d0,wipe
  lea $ff1000,a3                  ; log of vectors and stack frames
  moveq #0,d4
  lea $fff800,a0
  move.l a0,usp

main:
  addq.w #1,$ff0000
  moveq #0,d1
  move.l #$123456,d0
  divu.w d1,d0                    ; 5: division by zero
  divs.w d1,d0
  move.w #-1,d2
  chk.w #10,d2                    ; 6: CHK, below and above
  moveq #11,d2
  chk.w #10,d2
  chk.w #12,d2                    ; in range, no exception
  move.w #2,ccr
  trapv                           ; 7: TRAPV, taken and not
  move.w #0,ccr
  trapv
  trap #0
  trap #1
  trap #15
  lea after1(pc),a6
  illegal                         ; 4
after1:
  lea after2(pc),a6
  dc.w $a123                      ; 10: line A
after2:
  lea after3(pc),a6
  dc.w $f456                      ; 11: line F
after3:
  andi.w #$dfff,sr                ; to user mode
  move.l d0,-(sp)
  move.l (sp)+,d0
  lea after4(pc),a6
  move.w #$2700,sr                ; 8: privilege violation. The handler restores supervisor mode.
after4:
  lea after5(pc),a6               ; 3: address errors
  lea $ff0101,a0
  move.w (a0),d0
after5:
  lea after6(pc),a6
  move.l d0,2(a0)
after6:
  lea after7(pc),a6
  movem.l d0-d3,-(a0)
after7:
  lea after8(pc),a6
  lea $ff0101,a0
  move.w (a0)+,$ff0200
after8:
  lea after9(pc),a6
  jmp after9+1
after9:
  lea aftera(pc),a6
  move.w d0,(a0)+
aftera:
  ori.w #$8000,sr                 ; 9: trace
  nop
  nop
  andi.w #$7fff,sr

  move.w d4,d0                    ; show and sound the running checksum
  move.l ${command(CRAM, 0)},(a4)
  move.w d0,(a5)
  andi.b #$3f,d0
  move.b #$8a,psg
  move.b d0,psg
  move.b #$40,$a10003
  nop
  nop
  move.b $a10003,d0
  btst #5,d0                      ; C on pad 1 ends the show: an exception on an odd stack
  bne.s alive
  lea $fff001,sp
  illegal
alive:
  stop #$2000                     ; sleep until V-int
  move.w #$2700,sr
  bra main

${handlers.map((vector) => `on${vector}:
  movem.l d0-d1/a0,-(sp)
  move.w #${vector},d0
  bra ${AFTER.includes(vector) ? 'resume' : AT.includes(vector) ? 'skip' : 'address'}`).join('\n')}

address:                          ; drop the four extra words of the long frame
  bsr record
  movem.l (sp)+,d0-d1/a0
  addq.l #8,sp
  move.l a6,2(sp)
  rte
skip:
  bsr record
  movem.l (sp)+,d0-d1/a0
  move.l a6,2(sp)
  ori.w #$2000,(sp)
  rte
resume:
  bsr record
  movem.l (sp)+,d0-d1/a0
  andi.w #$7fff,(sp)
  rte
record:                           ; vector and seven words from the stacked frame
  move.w d0,(a3)+
  add.w d0,d4
  rol.w #3,d4
  lea 16(sp),a0
  moveq #6,d1
frameword:
  move.w (a0)+,d0
  move.w d0,(a3)+
  eor.w d0,d4
  dbra d1,frameword
  cmp.l #$ff5000,a3
  bcs.s room
  lea $ff1000,a3
room:
  rts
vint:
  addq.w #1,$ff0002
  rte
`, { base: 0x200, symbols: SYMBOLS })
  const vectors = { 1: labels.start, 30: labels.vint, other: labels.on4 }
  for (const vector of handlers) vectors[vector] = labels[`on${vector}`]
  return image(bytes, vectors, region, 'GENC TRACE FAULTS')
}

// Every frame all seven slots get another bank. The program reads marks at
// both ends of each, through the 68000 and by DMA, and leaves in work RAM:
//   $FF0000 frames, $FF0002 differences from what it expected,
//   $FF0010 one word a slot from the end of the bank, $FF0020 from its start,
//   $FF0030 a byte of battery RAM, $FF0031 the byte of ROM that it hides.
export const BANK = 0x80000
export const BANKS = 10
export const bankOf = (frame, slot) => (frame * 3 + slot * 7) % BANKS
export const markOf = (bank) => 0xb000 + bank * 0x111
export function banks() {
  const { bytes, labels } = assemble(`
start:
  move.w #$2700,sr
  lea ctrl,a4
  lea port,a5
  lea $a130f1,a3
  move.w #$8004,(a4)
  move.w #$8154,(a4)
  move.w #$8700,(a4)
  move.w #$8c81,(a4)
  move.w #$8f02,(a4)
  lea $ff0000,a0
  move.w #255,d0
wipe:
  clr.l (a0)+
  dbra d0,wipe
main:
  move.w (a4),d0
  btst #3,d0
  beq.s main
  addq.w #1,$ff0000
  moveq #1,d7
switch:
  bsr wanted
  move.w d7,d2
  add.w d2,d2
  btst #0,d7
  bne.s bytewise
  move.w d0,-1(a3,d2.w)           ; as a word, to the even address
  bra.s switched
bytewise:
  move.b d0,0(a3,d2.w)
switched:
  addq.w #1,d7
  cmpi.w #8,d7
  bne.s switch

  lea $80000,a0
  lea $ff0012,a1
  moveq #1,d7
look:
  bsr wanted
  mulu.w #$111,d0
  addi.w #$b000,d0
  move.w $20(a0),d1
  move.w d1,16(a1)
  cmp.w d1,d0
  beq.s start_right
  addq.w #1,$ff0002
start_right:
  add.l #$7fffe,a0
  move.w (a0)+,d1
  move.w d1,(a1)+
  cmp.w d1,d0
  beq.s end_right
  addq.w #1,$ff0002
end_right:
  addq.w #1,d7
  cmpi.w #8,d7
  bne.s look

  move.b #1,(a3)                  ; battery RAM over slots 4 to 7
  move.b $200021,d3
  addq.b #1,d3
  move.b d3,$200021
  move.b $200021,$ff0030
  move.b #0,(a3)
  move.b $200021,d1               ; ROM again, where writes do nothing
  not.b d1
  move.b d1,$200021
  move.b $200021,$ff0031
  ${dma(0x80022, 1, CRAM, 0)}
wait:
  move.w (a4),d0
  btst #3,d0
  bne.s wait
  bra main

wanted:                           ; d0 = the bank for slot d7
  move.w $ff0000,d0
  mulu.w #3,d0
  move.w d7,d1
  mulu.w #7,d1
  add.l d1,d0
  divu.w #${BANKS},d0
  swap d0
  rts
other:
  bra.s other
`, { base: 0x200, symbols: SYMBOLS })
  const rom = new Uint8Array(BANK * BANKS)
  rom.set(image(bytes, { 1: labels.start, other: labels.other }, 'U', 'GENC BANK TEST'))
  const view = new DataView(rom.buffer)
  view.setUint32(0x1a4, rom.length - 1)
  rom.set([0x52, 0x41, 0xf8, 0x20, 0x00, 0x20, 0x00, 0x01, 0x00, 0x20, 0x3f, 0xff], 0x1b0) // RA
  for (let bank = 0; bank < BANKS; bank++) {
    view.setUint16(bank * BANK + 0x20, markOf(bank))
    view.setUint16(bank * BANK + 0x22, (bank << 1) | (15 - bank) << 5 & 0xe0)
    view.setUint16((bank + 1) * BANK - 2, markOf(bank))
  }
  return rom
}

// Where each kind of board has the wires of its EEPROM, which chip it has,
// and a product code from core/boards.h that selects it.
export const EEPROMS = {
  sega: { product: 'G-4060', size: 128, page: 4, addressed: false, write: 0x200001, read: 0x200001, scl: 1, sda: 0, out: 0 },
  ea: { product: 'T-50396', size: 128, page: 4, addressed: false, write: 0x200001, read: 0x200001, scl: 6, sda: 7, out: 7 },
  codemasters: { product: 'T-120096', size: 1024, page: 16, addressed: true, write: 0x300000, read: 0x380001, scl: 1, sda: 0, out: 7 },
  'codemasters-8k': { product: 'T-120106', size: 1024, page: 16, addressed: true, write: 0x300000, read: 0x380001, scl: 1, sda: 0, out: 7 },
}
const product = (rom, code) => (rom.set(new TextEncoder().encode(`GM ${code} -00`.slice(0, 14)), 0x180), rom)

// Shows a count as a colour: red at 0, green after that, and brighter blue the higher.
const paint = `
    move.w d0,$ff0000
    beq none
    andi.w #7,d0
    lsl.w #8,d0
    add.w d0,d0
    ori.w #$00e0,d0
    bra paint
    none: move.w #$000e,d0
    paint: move.l ${command(CRAM, 0)},(a4)
    move.w d0,(a5)`
// Sets d2 to a bit mask that is not 0 when B on pad 1 went down. Uses d1 and d3.
const pressed = `
    move.b #$40,$a10003
    nop
    nop
    move.b $a10003,d1
    not.b d1
    andi.b #$10,d1
    move.b d1,d2
    eor.b d3,d2
    and.b d1,d2
    move.b d1,d3`

// Like counter() below, with an EEPROM. Every frame it reads eight bytes in a
// row, and after each press of B it writes four in one page, polls until the
// chip answers and reads them back. Work RAM:
//   $FF0000 the count, $FF0002 wrong acknowledgements and bytes,
//   $FF0010 the eight bytes.
export function saver(board = 'sega') {
  const { product: code, size, addressed, write, read, scl, sda, out } = EEPROMS[board]
  const at = size - 8
  // Leaves the chip in the middle of a conversation, about to receive data or to send it.
  const address = (reading) => addressed
    ? `
    bsr begin
    move.b #$${(0xa0 | (at >> 8) << 1).toString(16)},d0
    bsr send
    move.b #${at & 255},d0
    bsr send${reading ? `
    bsr begin
    move.b #$${(0xa1 | (at >> 8) << 1).toString(16)},d0
    bsr send` : ''}`
    : `
    bsr begin
    move.b #${(at << 1) | (reading ? 1 : 0)},d0
    bsr send`
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea $c00004,a4
    lea $c00000,a5
    lea wires,a2
    move.w #$8004,(a4)
    move.w #$8144,(a4)
    move.w #$8700,(a4)
    move.b #$40,$a10009
    clr.l $ff0000
    moveq #0,d3
    moveq #0,d6
    bsr end
    frame: move.w (a4),d0
    btst #3,d0
    beq frame
    bsr fetch
    ${pressed}
    tst.b d2
    beq show
    addq.b #1,d4                    ; the new count, its complement and two more
    ${address(false)}
    move.b d4,d0
    bsr send
    move.b d4,d0
    not.b d0
    bsr send
    move.b #$5a,d0
    bsr send
    move.b d4,d0
    add.b d0,d0
    bsr send
    bsr end
    poll: bsr begin                 ; until it acknowledges again
    move.b #$${(addressed ? 0xa0 : at << 1).toString(16)},d0
    bsr transfer
    tst.b d1
    bne poll
    bsr end
    move.b d4,d5
    bsr fetch
    cmp.b d4,d5
    beq show
    addq.w #1,$ff0002
    show: moveq #0,d0
    move.b d4,d0
    ${paint}
    leave: move.w (a4),d0
    btst #3,d0
    bne leave
    bra frame

    fetch: ${address(true)}         ; d4 = the count, 0 if the chip is blank
    lea $ff0010,a0
    moveq #7,d7
    more: tst.w d7                  ; the last byte gets no acknowledgement
    seq d1
    bsr receive
    move.b d0,(a0)+
    dbra d7,more
    bsr end
    move.b $ff0010,d4
    move.b $ff0011,d0
    not.b d0
    cmp.b d4,d0
    beq fetched
    moveq #0,d4
    cmpi.l #$ffffffff,$ff0010       ; neither a count nor blank
    beq fetched
    addq.w #1,$ff0002
    fetched: rts

    begin: bset #${sda},d6
    move.b d6,(a2)
    bset #${scl},d6
    move.b d6,(a2)
    bclr #${sda},d6
    move.b d6,(a2)
    bclr #${scl},d6
    move.b d6,(a2)
    rts
    end: bclr #${sda},d6
    move.b d6,(a2)
    bset #${scl},d6
    move.b d6,(a2)
    bset #${sda},d6
    move.b d6,(a2)
    rts
    send: bsr transfer              ; d0, and counts a missing acknowledgement
    tst.b d1
    beq sent
    addq.w #1,$ff0002
    sent: rts
    transfer: moveq #7,d2           ; d0, and returns the ninth bit in d1
    bit: bclr #${sda},d6
    add.b d0,d0
    bcc low
    bset #${sda},d6
    low: move.b d6,(a2)
    bset #${scl},d6
    move.b d6,(a2)
    bclr #${scl},d6
    move.b d6,(a2)
    dbra d2,bit
    bset #${sda},d6
    move.b d6,(a2)
    bset #${scl},d6
    move.b d6,(a2)
    move.b data,d1
    andi.b #${1 << out},d1
    bclr #${scl},d6
    move.b d6,(a2)
    rts
    receive: moveq #7,d2            ; d0, and answers with the lowest bit of d1
    bset #${sda},d6
    move.b d6,(a2)
    moveq #0,d0
    next: bset #${scl},d6
    move.b d6,(a2)
    add.b d0,d0
    move.b data,$ff0008
    btst #${out},$ff0008
    beq zero
    addq.b #1,d0
    zero: bclr #${scl},d6
    move.b d6,(a2)
    dbra d2,next
    tst.b d1
    bne quiet
    bclr #${sda},d6
    move.b d6,(a2)
    quiet: bset #${scl},d6
    move.b d6,(a2)
    bclr #${scl},d6
    move.b d6,(a2)
    rts
    other: rte`, { base: 0x200, symbols: { wires: write, data: read } })
  return product(image(bytes, { 1: labels.start, other: labels.other }, 'U', 'GENC EEPROM TEST'), code)
}

// Puts each byte of `bytes` on the wires and notes what the port reads after
// that, from $FF1000 on. Work RAM starts with $600D when it is through.
export const PINS = 0x3000
export function pins(board, bytes) {
  const { product: code, write, read } = EEPROMS[board]
  if (bytes.length > PINS) throw Error('Too many steps')
  const program = assemble(`
    start: move.w #$2700,sr
    lea script,a0
    lea $ff1000,a1
    lea wires,a2
    lea data,a3
    move.w #${bytes.length - 1},d7
    step: move.b (a0)+,(a2)
    nop
    move.b (a3),(a1)+
    dbra d7,step
    move.w #$600d,$ff0000
    other: bra other`, { base: 0x200, symbols: { wires: write, data: read, script: TILES } })
  const { start, other } = program.labels
  return product(image(program.bytes, { 1: start, other }, 'U', 'GENC EEPROM PINS', { [TILES]: Uint8Array.from(bytes) }), code)
}

// Two 256 KiB chips at $000000 and $100000 in a 512 KiB file. The header says
// so in the way QuackShot (Rev A) does, unless `gap` is off. Work RAM gets
// what each of the `from` addresses reads, from $FF0002 on.
export const CHIP = 0x40000
export function split(from, { gap = true } = {}) {
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea $ff0002,a1
    ${from.map((at) => `move.w $${at.toString(16)},(a1)+`).join('\n')}
    jsr $${(gap ? 0x100200 : CHIP + 0x200).toString(16)}
    move.w d0,$ff0000
    other: bra other`, { base: 0x200 })
  const rom = new Uint8Array(CHIP * 2)
  rom.set(image(bytes, { 1: labels.start, other: labels.other }, 'U', 'GENC SPLIT TEST'))
  // The second chip starts with a mark and has a function that returns $600D.
  rom.set(assemble('move.w #$600d,d0\nrts').bytes, CHIP + 0x200)
  rom.set([0x22, 0x22], CHIP + 0x1000)
  rom.set([0x11, 0x11], 0x9000)
  rom.set([0x22, 0x33], CHIP + 0x9000)
  const view = new DataView(rom.buffer)
  view.setUint32(0x1a4, 0x13ffff)
  if (gap) view.setUint32(0x1e0, 0x40000), view.setUint32(0x1e4, 0xfffff)
  return rom
}

// Lets a program run once a picture. It clobbers d0.
const wait = (name) => `
    ${name}on: move.w (a4),d0
    btst #3,d0
    bne ${name}on
    ${name}off: move.w (a4),d0
    btst #3,d0
    beq ${name}off`

// Asks both ports for a report once a frame, the way Sega's documentation
// has it: TH low, then TR up and down, and after each a wait for TL. Port 1
// is only asked if its peripheral ID is 3. Port 2 always is, so with a pad
// there the program runs into its own limit. Every eighth frame it gives up
// after the first five nybbles. If `slow`, it takes a frame for each nybble.
// Mouse 1 moves a sprite and its buttons set the backdrop.
// Work RAM: $FF0000 frames, then at $FF0010 and $FF0030 for each port
//   0 result: 0 a report, 1 no answer, 2 no mouse, 3 gave up   2 peripheral ID
//   4 overflow and sign bits   6 buttons   8 and 10 movement, up is positive
//   12 reports   14 times without an answer   16 the longest wait, in polls
//   18 and 20 position, down is positive
export const MOUSE_PORTS = [0x10, 0x30]
export function mouser({ slow = false, region = 'U' } = {}) {
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea ctrl,a4
    lea port,a5
    lea registers(pc),a0
    moveq #9,d0
    setup: move.w (a0)+,(a4)
    dbra d0,setup
    lea $ff0000,a0
    moveq #63,d0
    wipe: clr.l (a0)+
    dbra d0,wipe
    move.l ${command(VRAM, 0x20)},(a4)
    moveq #7,d0
    tile: move.l #$11111111,(a5)
    dbra d0,tile
    move.l ${command(CRAM, 2)},(a4)
    move.w #$0eee,(a5)
    move.w #160,$ff0022
    move.w #112,$ff0024

    main: ${wait('v')}
    addq.w #1,$ff0000
    lea $a10003,a0
    lea $ff0010,a1
    moveq #1,d2
    bsr mouse
    lea $a10005,a0
    lea $ff0030,a1
    moveq #0,d2
    bsr mouse
    move.l ${command(VRAM, 0xf800)},(a4)
    move.w $ff0024,d0
    addi.w #$80,d0
    andi.w #$1ff,d0
    move.w d0,(a5)
    move.w #0,(a5)
    move.w #1,(a5)
    move.w $ff0022,d0
    addi.w #$80,d0
    andi.w #$1ff,d0
    move.w d0,(a5)
    move.w $ff0016,d0
    lsl.w #1,d0
    move.l ${command(CRAM, 0)},(a4)
    move.w d0,(a5)
    bra main

    mouse: move.b #$60,6(a0)        ; TH and TR are outputs
    move.b #$60,(a0)
    moveq #0,d4
    nop
    nop
    move.b (a0),d0
    move.b #$20,(a0)
    bsr id
    nop
    move.b (a0),d0
    bsr id
    move.w d4,2(a1)
    tst.w d2
    beq ask
    cmpi.w #3,d4
    beq ask
    move.w #2,(a1)
    move.b #$60,(a0)
    rts
    ask: moveq #$20,d5
    moveq #0,d6
    moveq #7,d7
    nybble: ${slow ? wait('s') : ''}
    eori.b #$20,d5
    move.b d5,(a0)
    move.w #199,d3
    poll: move.b (a0),d0
    move.b d0,d1
    add.b d1,d1
    eor.b d0,d1
    btst #5,d1                      ; TL is as TR was set
    beq answer
    dbra d3,poll
    move.w #1,(a1)
    addq.w #1,14(a1)
    move.b #$60,(a0)
    rts
    answer: move.w #199,d1
    sub.w d3,d1
    cmp.w 16(a1),d1
    bls short
    move.w d1,16(a1)
    short: lsl.l #4,d6
    andi.w #15,d0
    or.w d0,d6
    cmpi.w #4,d7
    bne on
    move.w $ff0000,d0
    andi.w #7,d0
    bne on
    move.w #3,(a1)
    move.b #$60,(a0)
    rts
    on: dbra d7,nybble
    move.b #$60,(a0)
    move.w #0,(a1)
    addq.w #1,12(a1)
    moveq #0,d0                     ; the lower bytes, then their signs
    move.b d6,d0
    move.l d6,d1
    lsr.l #8,d1
    andi.w #$ff,d1
    btst #20,d6
    beq right
    ori.w #$ff00,d1
    right: btst #21,d6
    beq up
    ori.w #$ff00,d0
    up: move.w d1,8(a1)
    move.w d0,10(a1)
    add.w d1,18(a1)
    sub.w d0,20(a1)
    swap d6
    move.w d6,d0
    andi.w #15,d0
    move.w d0,6(a1)
    lsr.w #4,d6
    andi.w #15,d6
    move.w d6,4(a1)
    rts
    id: moveq #1,d1                 ; two bits of it into d4, from d0
    pair: add.w d4,d4
    move.b d0,d3
    andi.b #$0c,d3
    beq clear
    addq.w #1,d4
    clear: lsl.b #2,d0
    dbra d1,pair
    rts
    registers: dc.w $8004,$8144,$8230,$8407,$857c,$8700,$8b00,$8c81,$8d3f,$8f02
    other: rte`, { base: 0x200, symbols: SYMBOLS })
  return image(bytes, { 1: labels.start, other: labels.other }, region, 'GENC MOUSE TEST')
}

// A mouse as a word for run_frame: how far it goes right and down.
export const mouse = (x, y, buttons = 0) => (0x80000000 | ((y & 0x1fff) << 17) | ((x & 0x1fff) << 4) | buttons) >>> 0
function rolling(frames, seed) {
  let state = seed
  const next = (n) => (((state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 12) % n)
  const word = () => {
    const far = next(16) ? 24 : 700
    return mouse(next(2 * far + 1) - far, next(2 * far + 1) - far, next(3) ? 0 : next(16))
  }
  // A mouse in port 1, then in 2, then in both, with a pad in the other.
  return Array.from({ length: frames }, (_, i) => {
    const pads = [next(40) ? 0 : next(4096), next(40) ? 0 : next(4096)]
    return pads.map((pad, port) => ((Math.floor((i * 3) / frames) + 1) >> port) & 1 ? word() : pad)
  })
}

// A white cursor of 8 by 8 pixels, moved by the pad in the V-int. Like many games,
// the program itself looks at the buttons only every third frame, and acts on
// the cursor as it was at the turn before. Start leads from the blue title,
// which is 256 pixels wide, to the game, which is 320, and back.
// Work RAM: $FF0100 $1234 in the game, $FF0104 the width
//   $FF0200 X, a word   $FF0212 Y, a byte and a fraction. The pad moves it by 1.5
//   $FF0300 a copy of X, which moves nothing unless the program is `ambiguous`
//   $FF0110 clicks with C   $FF0112 and $FF0114 where the last one was
//   $FF0116 turns with C held   $FF0118 how far right was pressed at the right edge, less left at the left
export function aimer({ ambiguous = false, region = 'U' } = {}) {
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea ctrl,a4
    lea port,a5
    lea registers(pc),a0
    moveq #9,d0
    setup: move.w (a0)+,(a4)
    dbra d0,setup
    lea $ff0000,a0
    move.w #255,d0
    wipe: clr.l (a0)+
    dbra d0,wipe
    move.l ${command(VRAM, 0x20)},(a4)
    moveq #7,d0
    tile: move.l #$11111111,(a5)
    dbra d0,tile
    move.l ${command(CRAM, 0)},(a4)
    move.l #$0c000eee,(a5)
    move.b #$40,$a10009
    move.w #320,$ff0104
    moveq #0,d5                     ; the pad at the last turn
    title: move.w #0,$ff0100
    move.w #$8c00,(a4)
    entry: bsr turn
    btst #7,d2
    beq entry
    move.w #160,$ff0200
    move.w #160,$ff0300
    move.w #$7000,$ff0212
    move.w #$8c81,(a4)
    move.w #$1234,$ff0100
    game: move.w $ff0200,d3
    move.w $ff0212,d4
    lsr.w #8,d4
    bsr turn
    btst #7,d2
    bne title
    btst #5,d5
    beq game
    addq.w #1,$ff0116
    btst #5,d2
    beq game
    addq.w #1,$ff0110
    move.w d3,$ff0112
    move.w d4,$ff0114
    bra game

    turn: moveq #3,d0               ; three frames, then d5 = the pad and d2 = what is new
    add.w $ff0002,d0
    pass: move.w #$2000,sr
    nop
    move.w #$2700,sr
    cmp.w $ff0002,d0
    bne pass
    move.w $ff0004,d1
    move.w d5,d2
    not.w d2
    and.w d1,d2
    move.w d1,d5
    rts

    vint: movem.l d0-d7/a0-a3,-(sp)
    addq.w #1,$ff0002
    move.b #$40,$a10003
    nop
    nop
    move.b $a10003,d0
    move.b #0,$a10003
    nop
    nop
    move.b $a10003,d1
    andi.w #$3f,d0
    lsl.b #2,d1
    andi.w #$c0,d1
    or.w d1,d0
    not.b d0
    move.w d0,$ff0004
    cmpi.w #$1234,$ff0100
    bne done
    lea $ff0200,a0
    lea $ff0300,a1
    btst #3,d0
    beq noright
    cmpi.w #311,(a0)
    bcs right
    addq.w #1,$ff0118
    bra noright
    right: addq.w #2,(a0)
    addq.w #2,(a1)
    noright: btst #2,d0
    beq noleft
    cmpi.w #2,(a0)
    bcc left
    subq.w #1,$ff0118
    bra noleft
    left: subq.w #2,(a0)
    subq.w #2,(a1)
    noleft: btst #1,d0
    beq nodown
    cmpi.w #$d600,$ff0212
    bcc nodown
    addi.w #$180,$ff0212
    nodown: btst #0,d0
    beq noup
    cmpi.w #$200,$ff0212
    bcs noup
    subi.w #$180,$ff0212
    noup: move.l ${command(VRAM, 0xf800)},(a4)
    move.w $ff0212,d1
    lsr.w #8,d1
    addi.w #$80,d1
    move.w d1,(a5)
    move.w #0,(a5)
    move.w #1,(a5)
    move.w (a0),d1
    ${ambiguous ? 'cmpi.w #160,d1\nbne moved\nmove.w (a1),d1\nmoved:' : 'move.w d1,(a1)'}
    addi.w #$80,d1
    move.w d1,(a5)
    done: movem.l (sp)+,d0-d7/a0-a3
    other: rte
    registers: dc.w $8004,$8164,$8230,$8407,$857c,$8700,$8b00,$8c00,$8d3f,$8f02`, { base: 0x200, symbols: SYMBOLS })
  return image(bytes, { 1: labels.start, 30: labels.vint, other: labels.other }, region, 'GENC POINTING TEST')
}

const directions = ['', 'left', 'right', 'up', 'down', 'right+down', 'left+up', 'a+b', 'c+start', 'x+y+z+mode']
const roam = (frames, seed) => wander(frames, seed, directions, directions)

// How long the VDP keeps the 68000 waiting, in lines of the picture, and what
// the status register says meanwhile. Each job starts when vertical blanking
// begins or ends. Then the 68000 counts, in turns of 36 cycles, until the
// VBlank flag has changed `until` times. Less counted than without a job is
// time that the job took. Work RAM gets 32 bytes for each job, from $FF1000 on:
//   a long, the count
//   a long, how often the status said that a DMA was running
//   up to eight words of status, one after each write of a `write` job
// $FF0000 counts how often the whole list has been done.
export const TURN = 36
export const JOB = 32
export function meter(jobs, { region = 'U' } = {}) {
  const { bytes, labels } = assemble(`
start:
  move.w #$2700,sr
  lea ctrl,a4
  lea port,a5
  move.w #$8004,(a4)
  move.w #$8154,(a4)
  move.w #$8230,(a4)
  move.w #$8407,(a4)
  move.w #$8578,(a4)
  move.w #$8700,(a4)
  move.w #$8b00,(a4)
  move.w #$8c81,(a4)
  move.w #$8d3f,(a4)
  move.w #$8f02,(a4)
  move.w #$9001,(a4)
  lea $ff0000,a0
  move.w #$1fff,d0
wipe:
  clr.l (a0)+
  dbra d0,wipe
  lea $ff8000,a0                  ; something to send
  move.w #$1fff,d0
  move.l #$12345678,d1
stuff:
  move.l d1,(a0)+
  add.l d1,d1
  addx.l d0,d1
  dbra d0,stuff
again:
${jobs.map((job, i) => meterJob(job, i)).join('')}
  addq.w #1,$ff0000
  bra again
other:
  bra.s other
`, { base: 0x200, symbols: SYMBOLS })
  return image(bytes, { 1: labels.start, other: labels.other }, region, 'GENC VDP METER')
}

function meterJob({ kind, h40 = true, on = true, blank = true, count = 0, code = VRAM, target = 0, until = 1 }, i) {
  const edge = (name, bit) => `
${name}${i}: move.w (a4),d0
  btst #3,d0
  b${bit ? 'eq' : 'ne'}.s ${name}${i}`
  const ticks = (name, bit) => `
${name}${i}: addq.l #1,d7
  move.w (a4),d0
  btst #3,d0
  b${bit ? 'eq' : 'ne'}.s ${name}${i}`
  const busy = `
busy${i}: move.w (a4),d0
  btst #1,d0
  beq.s idle${i}
  addq.l #1,d6
  bra.s busy${i}
idle${i}:`
  const work = {
    none: '',
    dma: dma(0xff8000, count, code, target),
    fill: `
  move.w #$8f01,(a4)${dmaRegisters(count, 0, 0x80)}
  move.l ${command(VRAM | DMA, target)},(a4)
  move.w #$5a5a,(a5)${busy}
  move.w #$8f02,(a4)`,
    copy: `
  move.w #$8f01,(a4)${dmaRegisters(count, 0x4000, 0xc0)}
  move.l ${command(COPY, target)},(a4)${busy}
  move.w #$8f02,(a4)`,
    // The first eight writes are followed by a look at the status.
    write: `
  move.l ${command(code, target)},(a4)
  move.w #$777,d1
${Array.from({ length: Math.min(count, 8) }, (_, n) => `  move.w d1,(a5)\n  move.w (a4),${8 + n * 2}(a3)`).join('\n')}
${count > 8 ? `  move.w #${count - 9},d2\nmore${i}: move.w d1,(a5)\n  dbra d2,more${i}` : ''}`,
    // The same without looking, two words an instruction.
    burst: `
  move.l ${command(code, target)},(a4)
  move.l #$07770777,d1
  move.w #${(count >> 1) - 1},d2
more${i}: move.l d1,(a5)
  dbra d2,more${i}`,
  }[kind]
  return `
  lea $${(0xff1000 + i * JOB).toString(16)},a3
  moveq #0,d6
  moveq #0,d7${edge('leave', !blank)}
  move.w #$${h40 ? '8c81' : '8c00'},(a4)
  move.w #$${on ? '8154' : '8114'},(a4)${edge('enter', blank)}${work}
${Array.from({ length: until }, (_, n) => ticks(`count${'abc'[n]}`, (n & 1) === +blank)).join('')}
  move.l d7,(a3)
  move.l d6,4(a3)
  move.w #$8154,(a4)
`
}

export const scenes = [
  { name: 'stage', image: stage(), frames: roam(600, 11) },
  { name: 'stage-pal', image: stage({ region: 'E', h40: false, v30: true, shadow: true, lines: false }), frames: roam(300, 12) },
  { name: 'stage-interlace', image: stage({ region: 'J', interlace: true, columns: false }), frames: roam(300, 13) },
  // C at the end halts the 68000 for good.
  { name: 'faults', image: faults(), frames: [...roam(240, 14).map((pads) => pads.map((pad) => pad & ~bits('c'))), ...steps([60, 'c'])] },
  { name: 'banks', image: banks(), frames: roam(300, 15) },
  { name: 'eeprom-sega', image: saver('sega'), frames: wander(300, 16, ['', 'b', 'a+b', 'left']) },
  { name: 'eeprom-ea', image: saver('ea'), frames: wander(300, 17, ['', 'b', 'a+b', 'left']) },
  { name: 'eeprom-codemasters', image: saver('codemasters'), frames: wander(300, 18, ['', 'b', 'a+b', 'left']) },
  { name: 'mouse', image: mouser(), frames: rolling(300, 19) },
].map((scene) => ({ ...scene, region: 0, chosen: REGIONS[String.fromCharCode(scene.image[0x1f0])] }))

// Counts presses of B in cartridge RAM and shows the count: the backdrop is
// red at 0, green after that, and brighter blue the higher it is. The RAM
// has 2 KiB on the odd bytes from $200001 on. `kind` is the first byte of
// its description in the header: $F8 has a battery, $B8 forgets, and $E8 is
// an EEPROM. Without `kind` there is no RAM. Not a trace case.
export function counter({ kind = 0xf8, region = 'U' } = {}) {
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea $c00004,a4
    lea $c00000,a5
    lea $200001,a2
    move.w #$8004,(a4)
    move.w #$8144,(a4)
    move.w #$8700,(a4)
    move.b #$40,$a10009
    move.b #1,$a130f1
    moveq #0,d3
    frame: move.w (a4),d0
    btst #3,d0
    beq frame
    ${pressed}
    tst.b d2
    beq show
    addq.b #1,(a2)
    move.b (a2),4094(a2)
    show: moveq #0,d0
    move.b (a2),d0
    ${paint}
    leave: move.w (a4),d0
    btst #3,d0
    bne leave
    bra frame
    other: rte`, { base: 0x200 })
  const rom = image(bytes, { 1: labels.start, other: labels.other }, region, 'GENC BATTERY TEST')
  if (kind) {
    rom.set([0x52, 0x41, kind, 0x20], 0x1b0) // RA
    rom.set([0x00, 0x20, 0x00, 0x01, 0x00, 0x20, 0x0f, 0xff], 0x1b4)
  }
  return rom
}
