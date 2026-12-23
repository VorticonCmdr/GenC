// A generated Mega CD disc. No copyrighted code or data: it lacks the Sega
// security code that every licensed disc starts with, and the core's own boot
// ROM does not ask for it.
//
// Two programs run on it. The one for the main 68000 (IP) shows a picture that
// the graphics chip turns, and a backdrop: black until the disc has been read,
// red if that went wrong, else green, with more blue the higher the count in
// backup RAM. The one for the sub 68000 (SP) answers to pad 1:
//   A      CD audio on and off, track 2 again and again
//   Start  plays tracks 2 and 3 and stops
//   B      adds one to the count in backup RAM
//   C      a tone from the PCM chip, on and off
//   Right  reads two sectors in every frame, in order, while held
//   Left   reads one sector in every frame from all over the file
//   Up     fades CD audio out
//   Down   sets the master volume of CD audio to 0, and back to full
// Work RAM from $FF8000 on has what the SP reports, see REPORT.
import { bits } from '../lab/pads.js'
import { assemble } from './m68k.js'
import { command, dma } from './scenes.js'

export const FILE = 64 // first sector of the data file
export const FILE_SECTORS = 256
const TRACK_SECTORS = FILE + FILE_SECTORS
const SP = 0x8000 // on the disc
export const REPORT = { ready: 0, count: 1, sumHigh: 2, sumLow: 3, sectors: 4, errors: 5, ticks: 6, header: 7, frames: 8 }
export const LEFT = 750 // Hz, in track 2
export const RIGHT = 1125
export const THIRD = 441 // in track 3
export const CHIP = 12500000 / 0x180 / 33 // the PCM tone: 32 samples a period, and the core counts the end mark too

const VRAM = 1
const CRAM = 3
const IMAGE = 0xa000 // in Word RAM
const words = (list) => Uint8Array.from(list.flatMap((word) => [(word >> 8) & 255, word & 255]))
const text = (bytes, at, string) => bytes.set(new TextEncoder().encode(string), at)

// Eight by eight tiles, column after column, in the middle of the screen.
const plane = Array.from({ length: 8 }, (_, y) => `
  move.l ${command(VRAM, 0xc000 + (10 + y) * 128 + 32)},(a4)
  ${Array.from({ length: 8 }, (_, x) => `move.w #${1 + x * 8 + y},(a5)`).join('\n')}`).join('\n')

const main = (splash) => `
  start: bra begin
  fill: dc.w 0
  begin: move.w #$2700,sr
  ${splash ? 'jsr $364\n move.w #$2700,sr' : ''}
  lea $c00004,a4
  lea $c00000,a5
  lea registers(pc),a0
  moveq #18,d0
  set: move.w (a0)+,(a4)
  dbra d0,set
  move.l ${command(VRAM, 0)},(a4)
  move.w #$7fff,d0
  clear: move.w #0,(a5)
  dbra d0,clear
  ${plane}
  move.l ${command(CRAM, 2)},(a4)
  move.l #$0eee0e00,(a5)
  move.l #$00ee0e0e,(a5)
  move.b #$40,$a10009
  move.b #$40,$a10003
  move.l #vint,$fffffd08
  move.w #$8174,(a4)
  lea $ff8000,a3
  move.w #0,16(a3)
  move.w #$2000,sr
  idle: bra idle

  vint: movem.l d0-d7/a0-a2,-(sp)
  move.b #$40,$a10003
  nop
  nop
  move.b $a10003,d0
  move.b #0,$a10003
  nop
  nop
  move.b $a10003,d1
  move.b #$40,$a10003
  andi.w #$3f,d0
  andi.w #$30,d1
  lsl.w #2,d1
  or.w d1,d0
  not.b d0
  move.w d0,$a12010
  move.b #1,$a12000
  addq.w #1,16(a3)
  lea $a12020,a0
  movem.l (a0),d0-d3
  movem.l d0-d3,(a3)

  btst #0,$a12003 ; has the sub 68000 drawn a picture?
  beq show
  ${dma(0x200000 + IMAGE + 2, 1024, VRAM, 0x20)} ; Word RAM is a word late in DMA
  move.l ${command(VRAM, 0x20)},(a4)
  move.w $${(0x200000 + IMAGE).toString(16)},(a5)
  move.b #2,$a12003

  show: moveq #0,d0
  tst.w (a3)
  beq paint
  moveq #$e,d0
  tst.w 10(a3)
  bne paint
  move.w 2(a3),d0
  andi.w #7,d0
  lsl.w #8,d0
  add.w d0,d0
  ori.w #$e0,d0
  paint: move.l ${command(CRAM, 0)},(a4)
  move.w d0,(a5)
  movem.l (sp)+,d0-d7/a0-a2
  rte
  registers: dc.w $8004,$8144,$8230,$8328,$8407,$8578,$8600,$8700,$8800,$8900,$8aff,$8b00,$8c81,$8d3f,$8e00,$8f02,$9001,$9100,$9200`

// Calls of the BIOS go to $5F22 with a number in d0, those for backup RAM to
// $5F16. a5 points at the status words for the main 68000.
const sub = `
  init: lea drives(pc),a0
  move.w #$10,d0 ; DRVINIT
  jsr $5f22
  lea $20000,a0
  lea $20400,a1
  moveq #0,d0 ; BRMINIT
  jsr $5f16
  bclr #2,$ff8003 ; Word RAM in one piece, which is the main 68000's now
  rts

  int2: addq.w #1,tick
  rts

  main: lea $ff8020,a5
  lea vars,a6
  moveq #0,d7
  move.w d7,2(a5)
  lea name(pc),a0
  moveq #2,d0 ; BRMSERCH
  jsr $5f16
  bcs blank
  lea name(pc),a0
  lea saved,a1
  moveq #3,d0 ; BRMREAD
  jsr $5f16
  bcs blank
  move.w saved,2(a5)
  blank: bsr picture

  ; Sixteen sectors through CDCTRN. Then the same through DMA into PRG-RAM.
  moveq #0,d6
  move.l #${FILE},d4
  moveq #16,d5
  bsr read
  move.l d6,d3
  moveq #0,d6
  move.l #${FILE},d4
  moveq #16,d5
  move.w #1,direct
  bsr read
  move.w #0,direct
  cmp.l d3,d6
  beq alike
  bset #0,11(a5)
  alike: bsr wave
  move.w #1,(a5)

  loop: move.w tick,d0
  still: cmp.w tick,d0
  beq still
  move.w tick,12(a5)
  bsr turn
  move.w $ff8010,d0 ; the pad
  move.w held,d1
  move.w d0,held
  not.w d1
  and.w d0,d1 ; what was just pressed
  move.w d1,pressed

  btst #6,d1 ; A
  beq noplay
  lea second(pc),a0
  move.w #$13,d0 ; MSCPLAYR
  not.w music
  bne call
  move.w #2,d0 ; MSCSTOP
  call: jsr $5f22
  noplay: move.w pressed,d1
  btst #7,d1 ; Start
  beq nostart
  lea second(pc),a0
  move.w #$11,d0 ; MSCPLAY
  jsr $5f22
  nostart: move.w pressed,d1
  btst #4,d1 ; B
  beq nocount
  addq.w #1,2(a5)
  lea saved,a1
  move.w 2(a5),(a1)
  lea name(pc),a0
  moveq #4,d0 ; BRMWRITE
  jsr $5f16
  lea name(pc),a0
  lea saved,a1
  moveq #8,d0 ; BRMVERIFY
  jsr $5f16
  bcc nocount
  bset #1,11(a5)
  nocount: move.w pressed,d1
  btst #5,d1 ; C
  beq notone
  eori.b #1,tone
  move.b tone,$ff0011
  notone: move.w pressed,d1
  btst #0,d1 ; Up
  beq nofade
  move.l #$00000010,d1
  move.w #$86,d0 ; FDRCHG
  jsr $5f22
  nofade: move.w pressed,d1
  btst #1,d1 ; Down
  beq nomaster
  eori.w #$400,master
  move.l #$8000,d1
  or.w master,d1
  move.w #$85,d0 ; FDRSET
  jsr $5f22
  nomaster: move.w held,d1
  btst #3,d1 ; Right
  beq noread
  moveq #2,d5
  move.w place,d4
  addq.w #2,place
  bra where
  noread: btst #2,d1 ; Left
  beq loop
  moveq #1,d5
  move.w place,d4
  mulu.w #77,d4
  addi.w #45,d4
  move.w d4,place
  where: andi.l #${FILE_SECTORS - 1},d4
  addi.l #${FILE},d4
  move.l 4(a5),d6
  bsr read
  bra loop

  ; Reads d5 sectors from d4 on and adds them to the sum in d6.
  read: move.l d4,(a6)
  move.l d5,4(a6)
  move.b #3,$ff8004 ; for this 68000
  tst.w direct
  beq ask
  move.b #5,$ff8004 ; to PRG-RAM
  ask: movea.l a6,a0
  move.w #$20,d0 ; ROMREADN
  jsr $5f22
  one: tst.w direct
  beq ready
  move.w #$${(0x30000 / 8).toString(16)},$ff800a
  ready: move.w #$8a,d0 ; CDCSTAT
  jsr $5f22
  bcs ready
  move.w #$8b,d0 ; CDCREAD
  jsr $5f22
  bcs ready
  move.l d0,d1
  move.w d1,14(a5)
  tst.w direct
  bne moved
  lea $30000,a0
  lea $20800,a1
  move.w #$8c,d0 ; CDCTRN
  jsr $5f22
  moved: move.w #$8d,d0 ; CDCACK
  jsr $5f22
  lea $30000,a0
  move.w #511,d0
  add: add.l (a0)+,d6
  rol.l #1,d6
  dbra d0,add
  addq.w #1,8(a5)
  subq.w #1,d5
  bne one
  move.l d6,4(a5)
  rts

  ; A triangle in sign and magnitude, then the mark that says "from the start".
  wave: move.b #$80,$ff000f
  lea $ff2001,a0
  lea shape(pc),a1
  moveq #32,d0
  sample: move.w (a1)+,d1
  move.b d1,(a0)
  addq.l #2,a0
  dbra d0,sample
  move.b #$c0,$ff000f
  move.b #$ff,$ff0001 ; volume
  move.b #$ff,$ff0003 ; both sides
  move.b #0,$ff0005
  move.b #8,$ff0007 ; one sample a step
  move.b #0,$ff0009
  move.b #0,$ff000b
  move.b #0,$ff000d
  move.b #$ff,tone
  move.b tone,$ff0011
  rts

  ; Two stamps of 16 by 16 pixels, in a map of 16 by 16 that repeats.
  picture: btst #1,$ff8003
  bne mine
  btst #0,$ff8003
  bne picture
  mine: lea $80080,a0
  moveq #31,d0
  first: move.l #$11112222,(a0)+
  dbra d0,first
  moveq #31,d0
  other: move.l #$34343434,(a0)+
  dbra d0,other
  lea $88000,a0
  move.w #127,d0
  tiles: move.l #$00010002,(a0)+
  dbra d0,tiles
  rts

  ; Draws the map turned a little further, and hands Word RAM over.
  turn: btst #0,$ff8003
  bne later
  addq.w #1,angle
  move.w angle,d0
  andi.w #63,d0
  add.w d0,d0
  lea sine(pc),a0
  move.w (a0,d0.w),d1 ; the sine
  addi.w #32,d0
  andi.w #127,d0
  move.w (a0,d0.w),d2 ; the cosine
  move.l #$40000,d3 ; where a line starts, in 1/2048 of a pixel
  move.l d3,d4
  ext.l d1
  ext.l d2
  lea $89000,a0
  moveq #63,d0
  line: move.l d3,d5
  asr.l #8,d5
  move.w d5,(a0)+
  move.l d4,d5
  asr.l #8,d5
  move.w d5,(a0)+
  move.w d2,(a0)+
  move.w d1,(a0)+
  sub.l d1,d3
  add.l d2,d4
  dbra d0,line
  move.w #1,$ff8058
  move.w #$${(0x8000 / 4).toString(16)},$ff805a
  move.w #7,$ff805c
  move.w #$${(IMAGE / 4).toString(16)},$ff805e
  move.w #0,$ff8060
  move.w #64,$ff8062
  move.w #64,$ff8064
  move.w #$${(0x9000 / 4).toString(16)},$ff8066
  move.b #1,$ff8003
  later: rts

  drives: dc.w $01ff
  second: dc.w 2
  name: dc.w $4745,$4e43,$5f54,$4553,$545f,$5f00,$0001 ; GENC_TEST__, not protected, one block
  sine: dc.w ${Array.from({ length: 64 }, (_, i) => Math.round(2048 * Math.sin((i * Math.PI) / 32)) & 0xffff).join(',')}
  shape: dc.w ${[...Array.from({ length: 32 }, (_, i) => {
    const level = i < 8 ? i : i < 24 ? 16 - i : i - 32
    return level < 0 ? -level * 15 : 0x80 | (level * 15)
  }), 0xff].join(',')}
  dc.w 0
  vars: dc.l 0,0
  tick: dc.w 0
  held: dc.w 0
  pressed: dc.w 0
  music: dc.w 0
  master: dc.w $400
  tone: dc.w 0
  place: dc.w 0
  direct: dc.w 0
  angle: dc.w 0
  saved: ${'dc.l 0\n'.repeat(16)}`

// What the file on the disc has in it: noise, another in every sector.
export function fileSector(number) {
  const out = new Uint32Array(512)
  let state = number + 1
  for (let i = 0; i < 512; i++) out[i] = state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  const bytes = new Uint8Array(2048)
  const view = new DataView(bytes.buffer)
  out.forEach((word, i) => view.setUint32(i * 4, word))
  return bytes
}

// What the SP adds up from such sectors.
export function checksum(sectors, sum = 0) {
  for (const number of sectors) {
    const view = new DataView(fileSector(number).buffer)
    for (let i = 0; i < 512; i++) {
      sum = (sum + view.getUint32(i * 4)) >>> 0
      sum = ((sum << 1) | (sum >>> 31)) >>> 0
    }
  }
  return sum
}

// Sums of the first words that the boot ROM knows licensed discs by. With
// `splash` the disc calls it as those do, and has to add up to the same.
const SPLASH = { J: [0xab, 0xb1e2], U: [0x2c2, 0x35f9], E: [0x2b7, 0x4351] }

export function dataTrack({ region = 'U', splash = false, sectors = TRACK_SECTORS, title = 'GENC TEST DISC' } = {}) {
  const disc = new Uint8Array(sectors * 2048)
  const view = new DataView(disc.buffer)
  text(disc, 0, 'SEGADISCSYSTEM  GENCTEST    ')
  view.setUint32(0x1c, 0x01000001)
  text(disc, 0x20, 'GENC       ')
  const ip = assemble(main(splash), { base: 0xff0000 })
  if (ip.bytes.length > 0x3600) throw Error('The IP is too long')
  // Its first $600 bytes are in sector 0, the rest follows from sector 1 on.
  disc.set(ip.bytes, 0x200)
  view.setUint32(0x30, 0x800)
  view.setUint32(0x34, 0x3000)
  if (splash) {
    const [length, wanted] = SPLASH[region]
    let sum = 0
    for (let i = 0; i < length; i++) sum += view.getUint16(0x200 + i * 2)
    view.setUint16(0x200 + ip.labels.fill - 0xff0000, wanted - sum)
  }
  const sp = assemble(sub, { base: 0x6040 })
  view.setUint32(0x40, SP)
  view.setUint32(0x44, 0x1800)
  text(disc, 0x100, 'SEGA MEGA DRIVE (C)GENC 2026.DEC')
  text(disc, 0x120, title.padEnd(48))
  text(disc, 0x150, title.padEnd(48))
  text(disc, 0x1f0, region.padEnd(16))
  text(disc, SP, 'MAIN       ')
  view.setUint32(SP + 0x18, 0x20)
  view.setUint32(SP + 0x14, 0x1800)
  const { init, main: begin, int2 } = sp.labels
  disc.set(words([init, begin, int2, 0].map((label) => label && label - 0x6020)), SP + 0x20)
  if (sp.bytes.length > 0x17c0) throw Error('The SP is too long')
  disc.set(sp.bytes, SP + 0x40)
  for (let i = 0; i < Math.min(FILE_SECTORS, sectors - FILE); i++) disc.set(fileSector(i), (FILE + i) * 2048)
  return disc
}

// Little-endian stereo at 44,100 Hz, `sectors` long.
export function toneTrack(left, right, sectors) {
  const samples = new Int16Array(sectors * 588 * 2)
  for (let i = 0; i < samples.length / 2; i++) {
    samples[i * 2] = Math.round(12000 * Math.sin((2 * Math.PI * left * i) / 44100))
    samples[i * 2 + 1] = Math.round(12000 * Math.sin((2 * Math.PI * right * i) / 44100))
  }
  return new Uint8Array(samples.buffer)
}

// Track 2 holds a whole number of periods, so that it repeats without a click.
export function testDisc(options) {
  return { data: dataTrack(options), audio: [toneTrack(LEFT, RIGHT, 150), toneTrack(THIRD, THIRD, 75)] }
}

const PAUSE = 30 // sectors before track 3
const bcd = (n) => ((n / 10) << 4) | n % 10
export const time = (sector) =>
  [Math.floor(sector / 4500), Math.floor(sector / 75) % 60, sector % 75].map((n) => String(n).padStart(2, '0')).join(':')

// Sectors as a drive reads them: sync, address and mode, data, and a tail
// that holds check codes on a real disc and zeros here.
export function raw(data) {
  const sectors = data.length / 2048
  const out = new Uint8Array(sectors * 2352)
  for (let i = 0; i < sectors; i++) {
    out.fill(255, i * 2352 + 1, i * 2352 + 11)
    const at = i + 150
    out.set([bcd(Math.floor(at / 4500)), bcd(Math.floor(at / 75) % 60), bcd(at % 75), 1], i * 2352 + 12)
    out.set(data.subarray(i * 2048, (i + 1) * 2048), i * 2352 + 16)
  }
  return out
}

export function wav(samples) {
  const out = new Uint8Array(samples.length + 44)
  const view = new DataView(out.buffer)
  text(out, 0, 'RIFF    WAVEfmt ')
  text(out, 36, 'data')
  view.setUint32(4, out.length - 8, true)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, 44100, true)
  view.setUint32(28, 176400, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  view.setUint32(40, samples.length, true)
  out.set(samples, 44)
  return out
}

const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  parts.reduce((at, part) => (out.set(part, at), at + part.length), 0)
  return out
}

// The disc as people have it: 'bin' is one file for all tracks, 'bins' one a
// track, 'wav' has the audio in WAV files, 'iso' has only the data. The first
// three describe the same disc. Returns { name: bytes }.
export function discFiles({ data, audio }, kind = 'bin', name = 'test') {
  if (kind === 'iso') return { [`${name}.iso`]: data }
  const sectors = data.length / 2048
  const [second, third] = audio
  const long = second.length / 2352
  const silence = new Uint8Array(PAUSE * 2352)
  if (kind === 'bin')
    return {
      [`${name}.cue`]: `FILE "${name}.bin" BINARY
  TRACK 01 MODE1/2352
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    INDEX 01 ${time(sectors)}
  TRACK 03 AUDIO
    INDEX 00 ${time(sectors + long)}
    INDEX 01 ${time(sectors + long + PAUSE)}\n`,
      [`${name}.bin`]: join(raw(data), second, silence, third),
    }
  if (kind === 'bins')
    return {
      [`${name}.cue`]: `REM one file a track\r\nFILE "${name} (Track 1).bin" BINARY\r\n  TRACK 01 MODE1/2352\r\n    INDEX 01 00:00:00\r
FILE "${name} (Track 2).bin" BINARY\r\n  TRACK 02 AUDIO\r\n    INDEX 01 00:00:00\r
FILE "${name} (Track 3).bin" BINARY\r\n  TRACK 03 AUDIO\r\n    INDEX 00 00:00:00\r\n    INDEX 01 ${time(PAUSE)}\r\n`,
      [`${name} (Track 1).bin`]: raw(data),
      [`${name} (Track 2).bin`]: second,
      [`${name} (Track 3).bin`]: join(silence, third),
    }
  return {
    [`${name}.cue`]: `FILE "${name}.iso" BINARY
  TRACK 01 MODE1/2048
    INDEX 01 00:00:00
FILE "${name} 02.wav" WAVE
  TRACK 02 AUDIO
    INDEX 01 00:00:00
FILE "${name} 03.wav" WAVE
  TRACK 03 AUDIO
    PREGAP ${time(PAUSE)}
    INDEX 01 00:00:00\n`,
    [`${name}.iso`]: data,
    [`${name} 02.wav`]: wav(second),
    [`${name} 03.wav`]: wav(third),
  }
}

// The same disc as the module takes it, without cue sheet or files:
// the table of insert_disc() in core/disc.h, and all sectors in a row.
export function pack({ data, audio: [second, third] }) {
  const sectors = data.length / 2048
  const long = second.length / 2352
  const end = sectors + long + PAUSE + third.length / 2352
  const toc = Uint32Array.from([3, end, 0, sectors, 0, sectors, sectors + long, 1, sectors + long + PAUSE, end, 1])
  const bytes = new Uint8Array(end * 2352)
  for (let i = 0; i < sectors; i++) bytes.set(data.subarray(i * 2048, (i + 1) * 2048), i * 2352)
  bytes.set(second, sectors * 2352)
  bytes.set(third, (sectors + long + PAUSE) * 2352)
  return { toc, bytes }
}

// For lab/check.js: everything the test disc can do, and the boot of a
// licensed disc in 50 Hz with some of it. Down is only pressed once: raising
// the master volume again kills an unpatched build on some processors, see
// patches/c07-cdda-mute.patch.
export function discCases() {
  const play = (list) => list.flatMap(([count, pad = '']) => Array.from({ length: count }, () => [bits(pad), 0]))
  return [
    {
      name: 'disc',
      image: pack(testDisc()),
      region: 0,
      frames: play([[60], [2, 'a'], [130], [2, 'c'], [30], [2, 'b'], [5], [2, 'b'], [30, 'right'], [40, 'left'], [2, 'start'], [215], [2, 'a'], [20], [2, 'up'], [56]]),
    },
    {
      name: 'disc-pal',
      image: pack(testDisc({ region: 'E', splash: true })),
      region: 0,
      frames: play([[130], [2, 'a'], [20], [2, 'down'], [27], [2, 'c'], [40, 'left'], [30, 'right'], [2, 'b'], [15]]),
    },
  ]
}
