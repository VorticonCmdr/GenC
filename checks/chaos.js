// Random cartridges for lab/stress.js. No copyrighted code or data.
//
// chaos(seed) strings together what shortcuts in the core could get wrong:
// reads and code at the edges of pages, banks and the ROM, writes that move
// banks or map battery RAM, odd addresses, code in work RAM that changes, wait
// loops that end by an interrupt, by the VDP, by the Z80 or by a pad, STOP, and
// noise for the YM2612 and the PSG. A random Z80 program runs next to it.
// Work RAM: $FF2000 to $FFBFFF gets random writes, $FFE000 has code,
//   $FFF000 frames  $FFF002 laps  $FFF004 a flag of the interrupt handler
//   $FFF006 address errors  $FFF008 a sum of all that was read
//
// waits is one cartridge for each way out of a wait loop. It notes the HV
// counter after each, so a loop that ends a round early or late shows.
import { bits } from '../lab/pads.js'
import { assemble } from './m68k.js'
import { EEPROMS } from './scenes.js'

const BLOCK = 0x80000
const MARK = 0x1000 // In every 512 KiB: a word to know the block by, then a function.
const hex = (n) => '$' + (n >>> 0).toString(16)

export function random(seed) {
  let state = (seed * 0x9e3779b1) >>> 0
  // splitmix32
  const next = () => {
    state = (state + 0x9e3779b9) >>> 0
    let z = Math.imul(state ^ (state >>> 16), 0x21f0aaad)
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97)
    return (z ^ (z >>> 15)) >>> 0
  }
  const below = (n) => next() % n
  return { next, below, pick: (list) => list[below(list.length)], chance: (n) => below(n) === 0 }
}

// Registers of the YM2612 with values that tend to make a sound, or to end one.
function tone({ below, pick, chance }) {
  if (chance(4)) return [0, 0x28, pick([0, 1, 2, 4, 5, 6]) | pick([0x00, 0xf0, 0xf0, 0x50, 0xa0])]
  if (chance(8)) return [0, 0x27, pick([0x00, 0x15, 0x2a, 0x3f, 0x40, 0x80, 0x95, 0xbf])] // CSM is 0x80
  if (chance(8)) return [0, 0x22, below(16)]
  if (chance(10)) return [0, pick([0x24, 0x25, 0x26]), pick([0xff, 0xfe, 0xf0, below(256)])]
  if (chance(10)) return [0, pick([0x2a, 0x2b, 0x2c]), below(256)]
  const operator = below(3) + below(4) * 4
  return [below(2), ...pick([
    () => [0x30 + operator, below(128)],
    () => [0x40 + operator, pick([0, 8, 32, 80, 127])],
    () => [0x50 + operator, pick([31, 31, 0xdf, below(256), 0])],
    () => [0x60 + operator, pick([0, 0x80 + below(32), below(32)])],
    () => [0x70 + operator, pick([0, below(32)])],
    () => [0x80 + operator, pick([0xff, 0x0f, 0x1f, below(256), 0xf0])],
    () => [0x90 + operator, pick([0, 0, 8 + below(8), below(16)])],
    () => [0xa4 + below(3), below(64)],
    () => [0xa0 + below(3), below(256)],
    () => [0xac + below(3), below(64)],
    () => [0xa8 + below(3), below(256)],
    () => [0xb0 + below(3), below(64)],
    () => [0xb4 + below(3), 0xc0 | below(64)],
  ])()]
}
// All of a channel, and key on.
function voice({ below, pick }) {
  const port = below(2), channel = below(3)
  const slow = () => pick([0, 0, 1, 4, 9, 18])
  const operators = [0, 4, 8, 12].flatMap((operator) => [
    [0x30, below(128)], [0x40, below(40)], [0x50, 31 - slow()], [0x60, below(2) * 128 + slow()], [0x70, slow()], [0x80, below(256)], [0x90, pick([0, 0, 0, 8 + below(8)])],
  ].map(([register, value]) => [port, register + operator + channel, value]))
  return [...operators, [port, 0xb0 + channel, below(64)], [port, 0xb4 + channel, 0xc0 | below(64)],
    [port, 0xa4 + channel, 0x10 + below(24)], [port, 0xa0 + channel, below(256)], [0, 0x28, 0xf0 + port * 4 + channel]]
}
// Periods of 0 and 1 are special, and so is noise at the rate of tone 3.
const beep = ({ below, pick }) =>
  pick([[0x90 | below(4) << 5 | below(16)], [0x90 | below(4) << 5 | 15], [0xe0 | below(8)], [0xe3, 0xc0, 0], [0xe7, 0xc0 | below(16), below(64)],
    [0x80 | below(3) << 5 | below(3), 0], [0x80 | below(3) << 5 | below(16), below(64)]])

function soundProgram(dice) {
  const { below, pick, chance } = dice
  const code = []
  const put = (...bytes) => code.push(...bytes.map((byte) => byte & 255))
  const near = (at) => [at & 255, at >> 8]
  // Data is from $1000 to $1BFF, and again $2000 above that.
  const data = () => near(0x1000 + below(0xbf0) + (chance(2) ? 0x2000 : 0))
  const bank = (number) => {
    put(0x21, 0x00, 0x60)
    for (let bit = 0; bit < 9; bit++) put(0x36, (number >> bit) & 1)
  }
  put(0xf3, 0x31, 0xf0, 0x1f + (chance(2) ? 0x20 : 0)) // di; ld sp,$1FF0 or $3FF0
  put(0xed, 0x56, 0xc3, 0x80, 0x00) // im 1; jp $80
  while (code.length < 0x38) put(0)
  put(0xf5, 0x3a, 0x00, 0x1c, 0x3c, 0x32, 0x00, 0x1c, 0xf1, 0xfb, 0xed, 0x4d) // count at $1C00; reti
  while (code.length < 0x60) put(0)
  put(0x7e, 0xa9, 0x12, 0x23, 0x13, 0xc9) // $60: ld a,(hl); xor c; ld (de),a; inc hl; inc de; ret
  while (code.length < 0x80) put(0)
  bank(below(0x1ff))
  const fm = ([port, register, value]) => put(0x3e, register, 0x32, port * 2, 0x40, 0x3e, value, 0x32, port * 2 + 1, 0x40)
  for (let i = 3; i; i--) voice(dice).forEach(fm)
  if (!chance(4)) put(0xfb)
  const loop = code.length
  for (let i = 10 + below(30); i; i--)
    pick([
      () => put(0x3a, ...data(), 0x32, ...data()), // ld a,(nn); ld (nn),a
      () => put(0x21, ...data(), 0xcb, 0x46 | below(8) << 3, 0x34, 0xae, 0x77), // ld hl,nn; bit n,(hl); inc (hl); xor (hl); ld (hl),a
      () => put(0xdd, 0x21, ...near(0x1100 + below(0x800)), 0xdd, 0x7e, below(256), 0xdd, 0x86, below(256), 0xdd, 0x77, below(256)), // ix
      () => put(0x21, ...data(), 0x11, ...data(), 0xcd, 0x60, chance(2) ? 0x20 : 0x00), // call $60, or its mirror
      () => put(0x21, ...near(0x1000 + below(0x800)), 0x11, ...near(0x3000 + below(0x800)), 0x01, 1 + below(100), 0, 0xed, pick([0xb0, 0xb0, 0xb1])), // ldir, cpir
      () => put(0xe5, 0xf5, 0xd5, 0xe1, 0xf1, 0xe1), // push and pop
      () => put(0x06, 1 + below(60), 0x10, 0xfe), // djnz *
      () => bank(chance(2) ? 0x1c0 + below(64) : below(0x100)),
      () => put(0x3a, below(256), 0x80 + below(128), 0x32, ...data()), // the window
      () => { bank(0x1c0 | below(32) << 1); put(0x3a, ...data(), 0x32, below(256), 0xa0 + below(0x60)) }, // work RAM
      () => { bank(0x1c1); put(0x3e, 1 + below(255), 0x32, 0x04, 0xf0) }, // the flag that the 68000 may be waiting for
      () => put(0x3a, 0x00, 0x40, 0x32, ...data()), // YM2612 status
      () => beep(dice).forEach((byte) => put(0x3e, byte, 0x32, 0x11, 0x7f)),
      () => fm(tone(dice)),
      () => fm(tone(dice)),
      () => chance(6) && put(0x76), // halt
    ])()
  put(0xc3, ...near(loop))
  if (code.length > 0x1000) throw Error('The Z80 program is too long')
  return code
}

export function chaos(seed) {
  const dice = random(seed)
  const { next, below, pick, chance } = dice
  const board = pick(['plain', 'plain', 'battery', 'banks', 'banks', 'split', 'eeprom'])
  const size = {
    plain: () => pick([0x10000, 0x10000 + below(0x8000) * 2, 0x18002, 0x17ffe, 0x100000, 0x200000, 0x200000 + below(0x100000) * 2, 0x3f8002, 0x400000]),
    battery: () => pick([0x20000, 0x200000, 0x300000]),
    banks: () => pick([0x400000, 0x480000, 0x500000, 0x4c0000 + below(0x20000) * 2, 0x600000]),
    split: () => 0x80000,
    eeprom: () => pick([0x20000, 0x100000, 0x200000]),
  }[board]()
  const chip = board === 'eeprom' && EEPROMS[pick(Object.keys(EEPROMS))]

  // Even addresses at which something changes.
  const edge = () =>
    pick([
      () => size, () => size, () => 0x200000, () => 0x400000, () => below(8) * BLOCK, () => below(128) * 0x8000,
      () => 0x100000 + pick([0, 0x40000]), () => 0x40000, () => 0xe00000 + below(64) * 0x8000, () => 0x800000, () => 0x1000000,
      () => 0xa00000 + below(0x2000), () => 0xa10000 + below(16) * 2, () => pick([0xa11100, 0xa11200, 0xa130f0, 0xa14000]),
    ])() + (below(9) - 4) * 2
  // Reading the VDP is something for the loops: its data port is in write mode here.
  const from = () => {
    const at = edge() & 0xfffffe
    return at >= 0xc00000 && at < 0xe00000 ? 0xc00004 : at
  }
  const scratch = () => 0xe00000 + below(32) * 0x10000 + 0x2000 + below(0x4f00) * 2
  let count = 0
  // Address errors come back at a6.
  const risky = (text) => { const on = `on${count++}`; return `lea ${on}(pc),a6\n${text}\n${on}:` }
  // `@` is the start of the loop, `!` the first line after it.
  const loop = (text) => { const on = count++; return text.replaceAll('@', `loop${on}`).replaceAll('!', `end${on}`) + `\nend${on}:` }
  const add = 'add.l d0,d6'
  const sizes = () => pick(['b', 'w', 'l'])
  const slot = () => 1 + below(7)
  const switched = () => {
    const value = pick([below(16), below(16), below(256)])
    return pick([`move.b #${value},$a130f1+${slot() * 2}`, `move.w #${value},$a130f0+${slot() * 2}`, `move.b #${pick([0, 1, 1, 3])},$a130f1`])
  }

  const actions = [
    () => `moveq #0,d0\nmove.${sizes()} ${hex(from())},d0\n${add}`,
    () => `moveq #0,d0\nmove.${sizes()} ${hex(from())},d0\n${add}`,
    () => risky(`move.b ${hex(from() + 1)},d0\n${add}`),
    () => risky(`lea ${hex(from() + (chance(4) ? 1 : 0))},a0\nmove.${sizes()} (a0)+,d0\n${add}\nmove.${sizes()} (a0)+,d0\n${add}\nmove.${sizes()} -(a0),d0\n${add}`),
    () => risky(`lea ${hex(from() + (chance(6) ? 1 : 0))},a0\nmovem.${pick(['w', 'l'])} (a0)+,d0-d3\n${add}\nadd.l d3,d6\nmove.l a0,d0\n${add}`),
    () => `lea ${hex(from())},a0\nlea ${hex(scratch())},a1\nmoveq #${below(40)},d1\n${loop('@: move.w (a0)+,(a1)+\ndbra d1,@')}`,
    () => risky(`move.${sizes()} d6,${hex(scratch() + (chance(5) ? 1 : 0))}`),
    () => `move.b d6,${hex(scratch() + below(2))}\nmovem.l d0-d6,${hex(scratch())}`,
    () => `lea ${hex(scratch())},a1\nmovem.l d1-d6,-(a1)\nadd.w d6,(a1)\neor.b d6,3(a1)\nnot.l (a1)+\naddq.b #1,(a1)+`,
    () => `move.${sizes()} d6,${hex(0x8000 + below(size - 0x8000))}`.replace(/[13579bdf]$/, '0'), // to ROM, or battery RAM
    () => switched(),
    () => `${switched()}\n${switched()}\nmove.l ${hex(from())},d0\n${add}`,
    () => { const at = below(8) * BLOCK + 0x20; return `move.l ${hex(at)},d0\n${add}\n${switched()}\nmove.l ${hex(at)},d0\n${add}` },
    // Code in a bank, if one is there.
    () => { const at = below(8) * BLOCK + MARK, no = `no${count++}`; return `cmpi.w #$4d4b,${hex(at)}\nbne ${no}\njsr ${hex(at + 2)}\n${no}:` },
    // Code in work RAM, and new code in the same place.
    () => { const at = 0xe000 + below(16) * 2 + 0x10000 * (0xe0 + below(32)); return `move.l #${hex(0x4e750000 + 0x5280 + (below(8) << 9)).replace('$4e75', '$5286')},${hex(at)}\nmove.w #$4e75,${hex(at + 4)}\njsr ${hex(at)}\nmove.w #${hex(0x7000 + below(256))},${hex(at)}\njsr ${hex(at)}\n${add}` },
    // Loops. The interrupt handlers and the Z80 keep changing what these look at.
    () => loop('clr.w $fff004\n@: tst.w $fff004\nbeq.s @'),
    () => loop('clr.w $fff004\n@: tst.b $fff005.w\nbeq.s @'),
    () => loop('move.w $fff000,d1\n@: move.w $fff000,d0\ncmp.w d0,d1\nbeq.s @'),
    () => loop('lea $fff000,a0\nmove.w (a0),d1\n@: cmp.w (a0),d1\nbeq.s @'),
    () => loop('lea $fff000,a0\nmove.w (a0),d1\n@: cmp.w (a0),d1\nnop\nnop\nbeq.s @'),
    () => loop('lea $fff000,a0\nmove.w (a0),d1\nbra.s @\nnop\n@: cmp.w (a0),d1\nbne.s !\nbra.s @'),
    () => loop(`@: btst #0,$fff001\n${pick(['beq.s', 'bne.s'])} @`),
    () => loop(`clr.w $fff004\nmoveq #0,d1\n@: addq.w #1,d1\ntst.w $fff004\nbeq.s @\nadd.w d1,d6`), // counts, so no two rounds are the same
    () => loop('clr.w $fff004\nmoveq #20,d1\n@: tst.w $fff004\ndbne d1,@\nadd.w d1,d6'),
    () => loop(`@: move.w (a4),d0\nbtst #3,d0\n${pick(['beq.s', 'bne.s'])} @`),
    () => loop(`@: btst #2,1(a4)\n${pick(['beq.s', 'bne.s'])} @`),
    () => loop(`@: cmpi.b #${20 + below(150)},$c00008\nbcs.s @`),
    () => loop('moveq #100,d2\nmove.b $a10003,d1\n@: move.b $a10003,d0\ncmp.b d0,d1\ndbne d2,@\nadd.w d2,d6'),
    () => loop('move.b $a10003,d1\n@: move.b $a10003,d0\ncmp.b d0,d1\nbne.s !\ntst.w $fff004\nbeq.s @'),
    // These have no way out but the handler.
    () => loop(`lea !(pc),a5\nmove.l a5,$fff00c\nmove.w #$7fff,$fff00a\n@: ${pick(['bra.s @', 'nop\nbra.s @', 'tst.w (a5)\nnop\nbra.s @'])}`),
    () => `stop #$${pick(['2000', '2300', '2500'])}`,
    () => loop(`move.w #$${pick(['2100', '2400', '2600', '2700'])},sr\nmove.w $fff000,d0\nmoveq #${below(100)},d1\n@: nop\ndbra d1,@\nmove.w #$2000,sr`),
    () => `move.w #$${pick(['8a00', '8a01', '8a07', '8a30', '8aff', '8004', '8014', '8c00', '8c81', '8b00', '8b03', '8710'])},(a4)`,
    // DMA from ROM and RAM
    () => { const at = pick([below(size >> 1), 0x780000 + (0x1000 + below(0x4000)), from() / 2]) & 0x7fffff; return [0x9300 + 1 + below(64), 0x9400, 0x9500 + (at & 255), 0x9600 + ((at >> 8) & 255), 0x9700 + (at >> 16)].map((word) => `move.w #${hex(word)},(a4)`).join('\n') + `\nmove.l #$${pick(['c0000080', '40000080', '60000083'])},(a4)` },
    () => `move.l #$c0000000,(a4)\nmove.w d6,(a5)\nmove.w d0,(a5)`,
    () => beep(dice).map((byte) => `move.b #${byte},$c00011`).join('\n'),
    // The Z80 off its bus: FM, its RAM.
    () => `move.w #$100,$a11100\n${loop('@: btst #0,$a11100\nbne.s @')}\n${Array.from({ length: 1 + below(12) }, () => tone(dice)).map(([port, register, value]) => `move.b #${register},$a04000+${port * 2}\nmove.b #${value},$a04001+${port * 2}`).join('\n')}\nmove.b $a0${pick(['1', '3'])}${below(12).toString(16)}00,d0\n${add}\nmove.b d6,$a01${below(12).toString(16)}10\nmove.w #0,$a11100`,
    ...(chip ? Array.from({ length: 6 }, () => () => Array.from({ length: 1 + below(10) }, () => `move.b #${below(256)},${hex(chip.write)}\nmove.b ${hex(chip.read)},d0\n${add}`).join('\n')) : []),
  ]
  const body = Array.from({ length: 30 + below(50) }, () => pick(actions)()).join('\n')
  const sound = soundProgram(dice)
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea $c00004,a4
    lea $c00000,a5
    lea registers(pc),a0
    moveq #15,d0
    setup: move.w (a0)+,(a4)
    dbra d0,setup
    lea $ff0000,a0
    move.w #$3f7f,d0
    wipe: clr.l (a0)+
    dbra d0,wipe
    move.w #$100,$a11100
    move.w #$100,$a11200
    lea sound(pc),a0
    lea $a00000,a1
    move.w #${sound.length - 1},d0
    load: move.b (a0)+,(a1)+
    dbra d0,load
    move.w #0,$a11200
    moveq #40,d0
    pause: dbra d0,pause
    move.w #$100,$a11200
    move.w #0,$a11100
    move.b #$40,$a10009
    moveq #0,d6
    move.w #$2000,sr
    main: lea $c00000,a5
    ${body}
    addq.w #1,$fff002
    move.l d6,$fff008
    jmp main
    registers: dc.w $${chance(2) ? '8014' : '8004'},$8174,$8230,$8334,$8407,$857c,$8700,$${chance(2) ? '8a07' : '8aff'},$8b00,$8c81,$8d3f,$8f02,$9001,$9100,$9200,$8f02
    hint: addq.w #1,$fff004
    rte
    vint: addq.w #1,$fff000
    move.w #1,$fff004
    tst.w $fff00a
    beq calm
    clr.w $fff00a                   ; the way out of a loop that has none
    move.l $fff00c,2(sp)
    calm: rte
    odd: addq.w #1,$fff006
    move.w #$2700,sr
    lea $fffe00,sp
    move.w #$2000,sr
    jmp (a6)
    other: rte
    sound: nop`, { base: 0x200 })
  if (bytes.length + sound.length > 0x7000) throw Error('The program is too long')

  const rom = new Uint8Array(size)
  const words = new Uint32Array(rom.buffer, 0, size >> 2)
  for (let i = 0; i < words.length; i++) words[i] = next()
  const view = new DataView(rom.buffer)
  rom.fill(0, 0x100, 0x200)
  view.setUint32(0, 0xfffe00)
  const vectors = { 1: labels.start, 3: labels.odd, 28: labels.hint, 30: labels.vint }
  for (let vector = 1; vector < 64; vector++) view.setUint32(vector * 4, vectors[vector] ?? labels.other)
  const text = (at, string) => rom.set(new TextEncoder().encode(string), at)
  text(0x100, 'SEGA GENESIS    ')
  text(0x120, 'GENC CHAOS')
  text(0x1f0, pick(['U  ', 'E  ', 'J  ']))
  view.setUint32(0x1a4, size - 1)
  rom.set(bytes, 0x200)
  rom.set(sound, labels.sound)
  for (let block = BLOCK; block + MARK + 6 <= size; block += BLOCK)
    [0x4d4b, 0x5286 + (((block / BLOCK) % 7) + 1 << 9), 0x4e75].forEach((word, i) => view.setUint16(block + MARK + i * 2, word))
  if (board === 'battery' || (board === 'banks' && chance(2)))
    rom.set([0x52, 0x41, pick([0xf8, 0xe0, 0xe8]), 0x20, 0x00, 0x20, 0x00, 0x01, 0x00, 0x20, pick([0x3f, 0x0f]), 0xff], 0x1b0)
  if (board === 'split') view.setUint32(0x1a4, 0x13ffff), view.setUint32(0x1e0, 0x40000), view.setUint32(0x1e4, 0xfffff)
  if (chip) text(0x180, `GM ${chip.product} -00`.slice(0, 14))
  // Both pads change now and then.
  const frames = []
  let pads = [0, 0]
  for (let i = 0; i < 90; i++) frames.push((pads = chance(3) ? [below(2048), below(2048)] : pads))
  return { name: `${seed} (${board}, ${hex(size)})`, image: rom, region: 0, frames }
}

// `setup` runs once, `wait` over and over, `vint` in the vertical interrupt
// and `hint` every four lines. Laps are at $FFF002, what they noted from $FF2000 on.
function waiter(name, { setup = '', wait, vint = '', hint = '', z80 = [0x18, 0xfe], pads = [] }) {
  const { bytes, labels } = assemble(`
    start: move.w #$2700,sr
    lea $c00004,a4
    move.w #$8014,(a4)
    move.w #$8164,(a4)
    move.w #$8a03,(a4)
    move.b #$40,$a10009
    lea $ff0000,a0
    move.w #$3f7f,d0
    wipe: clr.l (a0)+
    dbra d0,wipe
    move.w #$100,$a11100
    move.w #$100,$a11200
    lea sound(pc),a0
    lea $a00000,a1
    moveq #${z80.length - 1},d0
    load: move.b (a0)+,(a1)+
    dbra d0,load
    move.w #0,$a11200
    moveq #40,d0
    pause: dbra d0,pause
    move.w #$100,$a11200
    move.w #0,$a11100
    moveq #0,d7
    lea $ff2000,a3
    ${setup}
    move.w #$2000,sr
    main:
    ${wait}
    done: move.w $c00008,0(a3,d7.w)
    addq.w #2,d7
    andi.w #$1fff,d7
    addq.w #1,$fff002
    bra main
    vint: addq.w #1,$fff000
    ${vint}
    rte
    hint: addq.w #1,$fff004
    ${hint}
    rte
    other: rte
    sound: nop`, { base: 0x200 })
  // Two banks of 512 KiB behind the first.
  const rom = new Uint8Array(BLOCK * 3)
  const view = new DataView(rom.buffer)
  view.setUint32(0, 0xfffe00)
  const vectors = { 1: labels.start, 28: labels.hint, 30: labels.vint }
  for (let vector = 1; vector < 64; vector++) view.setUint32(vector * 4, vectors[vector] ?? labels.other)
  rom.set(new TextEncoder().encode('SEGA GENESIS    GENC WAIT'), 0x100)
  rom.set(new TextEncoder().encode('U  '), 0x1f0)
  rom.set([0x52, 0x41, 0xf8, 0x20, 0x00, 0x20, 0x00, 0x01, 0x00, 0x20, 0x3f, 0xff], 0x1b0)
  rom.set(bytes, 0x200)
  rom.set(z80, labels.sound)
  view.setUint16(BLOCK * 2, 1)
  const frames = Array.from({ length: 60 }, (_, i) => [pads[i % pads.length] ?? 0, 0])
  return { name: `wait: ${name}`, image: rom, region: 0, frames }
}

const fm = (...pairs) => pairs.map(([register, value]) => `move.b #${register},$a04000\nmove.b #${value},$a04001`).join('\n')
const flag = 'clr.w $fff010'
// ld a,x; ld ($F010 of work RAM),a in a loop with a delay: bank $1C1 is $E08000.
const z80Writer = [0x21, 0x00, 0x60, ...[1, 0, 0, 0, 0, 0, 1, 1, 1].flatMap((bit) => [0x36, bit]), 0x06, 0x70, 0x10, 0xfe, 0x3e, 0x01, 0x32, 0x10, 0xf0, 0x18, 0xf5]
export const waits = [
  waiter('a flag set by the vertical interrupt', { wait: `${flag}\nloop: tst.w $fff010\nbeq.s loop`, vint: 'move.w #1,$fff010' }),
  waiter('a flag set by the horizontal interrupt', { wait: `${flag}\nloop: tst.b $fff011.w\nbeq.s loop`, hint: 'move.w #1,$fff010' }),
  waiter('a counter that both interrupts move', { wait: 'move.w $fff010,d1\nloop: move.w $fff010,d0\ncmp.w d0,d1\nbeq.s loop', vint: 'addq.w #1,$fff010', hint: 'addq.w #1,$fff010' }),
  waiter('an interrupt that does not end it', { wait: `${flag}\nloop: btst #2,$fff011\nbeq.s loop`, hint: 'addq.w #1,$fff010' }),
  waiter('a register that the handler changes', { wait: 'moveq #0,d5\nloop: tst.w d5\nbeq.s loop', hint: 'moveq #1,d5' }),
  waiter('no way out but the return address', { wait: 'loop: bra.s loop', hint: 'move.l #done,2(sp)' }),
  waiter('no way out, two instructions', { wait: 'loop: nop\nbra.s loop', vint: 'move.l #done,2(sp)' }),
  waiter('STOP', { wait: 'stop #$2000' }),
  waiter('STOP that only the vertical interrupt ends', { wait: 'stop #$2500\nmove.w #$2000,sr' }),
  waiter('a flag set by the Z80', { wait: `${flag}\nloop: tst.w $fff010\nbeq.s loop`, z80: z80Writer }),
  waiter('Z80 RAM', { wait: 'loop: move.w #$100,$a11100\nmove.b $a00100,d0\nmove.w #0,$a11100\ncmp.b d0,d1\nbeq loop\nmove.b d0,d1', z80: [0x21, 0x00, 0x01, 0x34, 0x06, 0x90, 0x10, 0xfe, 0x18, 0xf9] }),
  waiter('vertical blanking', { wait: 'loop: move.w (a4),d0\nbtst #3,d0\nbeq.s loop\nlast: move.w (a4),d0\nbtst #3,d0\nbne.s last' }),
  waiter('horizontal blanking', { wait: 'loop: btst #2,1(a4)\nbeq.s loop\nlast: btst #2,1(a4)\nbne.s last' }),
  waiter('the end of a DMA fill', { setup: 'move.w #$8f01,(a4)', wait: 'move.w #$93ff,(a4)\nmove.w #$9402,(a4)\nmove.w #$9780,(a4)\nmove.l #$40000080,(a4)\nmove.w d7,-4(a4)\nloop: btst #1,1(a4)\nbne.s loop' }),
  waiter('the HV counter', { wait: 'loop: cmpi.b #100,$c00008\nbne.s loop\nlast: cmpi.b #100,$c00008\nbeq.s last' }),
  waiter('a pad, or the vertical interrupt', { setup: 'move.b #$40,$a10003', wait: `${flag}\nmove.b $a10003,d1\nloop: move.b $a10003,d0\ncmp.b d0,d1\nbne done\ntst.w $fff010\nbeq.s loop`, vint: 'btst #2,$fff001\nbeq.s not\nmove.w #1,$fff010\nnot:', pads: [0, 0, bits('b'), bits('b'), bits('b+c')] }),
  waiter('a copy of the pad that the interrupt makes', { setup: 'move.b #$40,$a10003', wait: 'move.b $fff011,d1\nloop: cmp.b $fff011,d1\nbeq.s loop', vint: 'move.b $a10003,$fff011', pads: [0, 0, bits('b'), bits('b+c')] }),
  waiter('another bank', { wait: 'moveq #1,d2\nmove.b d2,$a130f3\nloop: tst.w $80000\nbeq.s loop\nmove.b d2,$a130f3', vint: 'move.b #2,$a130f3' }),
  waiter('battery RAM instead of ROM', { setup: 'move.b #1,$a130f1\nmove.b #1,$200001\nmove.b #0,$a130f1', wait: 'move.b #0,$a130f1\nloop: tst.b $200001\nbeq.s loop', vint: 'move.b #1,$a130f1' }),
  waiter('a loop that the interrupt rewrites', {
    wait: 'move.l #$4e7160fc,$ffe000\nmove.w #$4e75,$ffe004\njsr $ffe000', // nop; bra.s *-2, and its branch turns into a nop
    vint: 'move.w #$4e71,$ffe002',
  }),
  // Not a loop, but as narrow: with SSG-EG a release jumps from 0x200 to 0x3FF. If SSG-EG then goes off
  // within two samples, the channel is idle and still has a sample in its feedback, for the next key-on.
  waiter('SSG-EG switched off as the envelope runs out', {
    setup: `move.w #$100,$a11100\n${fm([0x30, 1], [0x40, 0], [0x50, 31], [0x60, 31], [0x70, 0], [0x80, 0xef], [0x90, 0], [0xa4, 0x22], [0xa0, 0x69], [0xb0, 0x3f], [0xb4, 0xc0])}`,
    wait: `${fm([0x28, 0x10], [0x90, 8])}\nmove.w #2500,d0\nhold: dbra d0,hold\nmove.w $fff002,d0\nmulu.w #37,d0\nandi.w #$1ff,d0\n${fm([0x28, 0])}\nfall: dbra d0,fall\n${fm([0x90, 0])}\nmove.w #60,d0\nidle: dbra d0,idle`,
  }),
]
