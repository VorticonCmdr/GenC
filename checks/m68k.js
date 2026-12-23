// A two-pass 68000 assembler for test cartridges. It covers the subset the
// checks need. Addresses are absolute long unless written as `label.w`, and
// branches are word sized unless written as `bra.s`.
const SIZE = { b: 0, w: 1, l: 2 }
const CONDITIONS = 't f hi ls cc cs ne eq vc vs pl mi ge lt gt le'.split(' ')
const FIXED = { illegal: 0x4afc, reset: 0x4e70, nop: 0x4e71, rte: 0x4e73, rts: 0x4e75, trapv: 0x4e76, rtr: 0x4e77 }
const IMMEDIATE = { ori: 0x0000, andi: 0x0200, subi: 0x0400, addi: 0x0600, eori: 0x0a00, cmpi: 0x0c00 }
const DYADIC = { or: 0x8000, sub: 0x9000, cmp: 0xb000, and: 0xc000, add: 0xd000 }
const UNARY = { negx: 0x4000, clr: 0x4200, neg: 0x4400, not: 0x4600, tst: 0x4a00 }
const CONTROL = { pea: 0x4840, tas: 0x4ac0, jsr: 0x4e80, jmp: 0x4ec0 }
const WORD_TO_D = { chk: 0x4180, divu: 0x80c0, divs: 0x81c0, mulu: 0xc0c0, muls: 0xc1c0 }
const SHIFTS = { as: 0, ls: 1, rox: 2, ro: 3 }
const BITS = { btst: 0, bchg: 0x40, bclr: 0x80, bset: 0xc0 }

export function assemble(source, { base = 0, symbols = {} } = {}) {
  const lines = source.split('\n').map((text) => text.replace(/;.*/, '').trim())
  const labels = { ...symbols }
  let words
  for (const final of [false, true]) {
    words = []
    lines.forEach((text, number) => {
      const [, label, rest] = text.match(/^(?:([\w.]+):)?\s*(.*)$/)
      if (label) labels[label] = base + words.length * 2
      if (!rest) return
      try {
        words.push(...encode(rest, base + words.length * 2, labels, final))
      } catch (error) {
        throw Error(`Line ${number + 1}, "${text}": ${error.message}`)
      }
    })
  }
  return { bytes: Uint8Array.from(words.flatMap((word) => [(word >> 8) & 255, word & 255])), labels }
}

function encode(text, pc, labels, final) {
  const [, name, suffix, rest] = text.match(/^([a-z]+)(?:\.([bwls]))?\s*(.*)$/)
  // Commas inside brackets belong to an indexed address.
  const args = rest ? rest.split(/,(?![^(]*\))/).map((arg) => arg.trim()) : []
  const size = SIZE[suffix ?? 'w']
  const long = (value) => [(value >>> 16) & 0xffff, value & 0xffff]

  function value(expression) {
    let sum = 0
    for (const [, sign, term] of expression.replace(/\s/g, '').matchAll(/([+-]?)([^+-]+)/g)) {
      const known = /^\$/.test(term) ? parseInt(term.slice(1), 16) : /^\d/.test(term) ? Number(term) : labels[term]
      if (known === undefined && final) throw Error(`unknown symbol ${term}`)
      sum += (sign === '-' ? -1 : 1) * (known ?? 0)
    }
    return sum
  }
  const immediate = (arg, at = size) => {
    const n = value(arg.slice(1))
    return at === 2 ? long(n) : [at === 0 ? n & 255 : n & 0xffff]
  }
  const register = (arg) => (arg === 'sp' ? 15 : /^[da][0-7]$/.test(arg) ? (arg[0] === 'a' ? 8 : 0) + Number(arg[1]) : -1)
  const data = (arg) => {
    const n = register(arg)
    if (n < 0 || n > 7) throw Error(`${arg} is not a data register`)
    return n
  }
  // Returns the six mode bits and the extension words that follow.
  // `at` is the number of words between the opcode and those extensions.
  function ea(arg, at = 1) {
    const direct = register(arg)
    if (direct >= 0) return { mode: direct, more: [] }
    if (arg[0] === '#') return { mode: 0x3c, more: immediate(arg) }
    const plain = arg.match(/^(-?)\((a[0-7]|sp)\)(\+?)$/)
    if (plain) return { mode: (plain[1] ? 0x20 : plain[3] ? 0x18 : 0x10) | (register(plain[2]) & 7), more: [] }
    const offset = arg.match(/^(.*)\((a[0-7]|sp|pc)(?:,([ad][0-7])\.([wl]))?\)$/)
    if (offset) {
      const relative = offset[2] === 'pc'
      const n = value(offset[1] || '0') - (relative ? pc + at * 2 : 0)
      const index = offset[3] && (register(offset[3]) << 12) | (offset[4] === 'l' ? 0x800 : 0)
      const mode = relative ? 0x3a + (offset[3] ? 1 : 0) : (offset[3] ? 0x30 : 0x28) | (register(offset[2]) & 7)
      return { mode, more: [offset[3] ? index | (n & 255) : n & 0xffff] }
    }
    const short = arg.match(/^(.*)\.w$/)
    return short ? { mode: 0x38, more: [value(short[1]) & 0xffff] } : { mode: 0x39, more: long(value(arg)) }
  }
  const one = (opcode, arg) => {
    const { mode, more } = ea(arg)
    return [opcode | mode, ...more]
  }
  const list = (arg) =>
    arg.split('/').reduce((mask, part) => {
      const [from, to = from] = part.split('-').map(register)
      for (let n = from; n <= to; n++) mask |= 1 << n
      return mask
    }, 0)

  if (name === 'dc')
    return size === 2 ? args.flatMap((arg) => long(value(arg))) : args.map((arg) => value(arg) & 0xffff)
  if (name in FIXED) return [FIXED[name]]
  if (name === 'stop') return [0x4e72, ...immediate(args[0])]
  if (name === 'trap') return [0x4e40 | value(args[0].slice(1))]
  if (name === 'moveq') return [0x7000 | (data(args[1]) << 9) | (value(args[0].slice(1)) & 255)]
  if (name === 'link') return [0x4e50 | (register(args[0]) & 7), ...immediate(args[1], 1)]
  if (name === 'unlk') return [0x4e58 | (register(args[0]) & 7)]
  if (name === 'swap') return [0x4840 | data(args[0])]
  if (name === 'ext') return [(size === 2 ? 0x48c0 : 0x4880) | data(args[0])]
  if (name === 'exg') return [0xc140 | (data(args[0]) << 9) | data(args[1])]
  if (name === 'abcd' || name === 'sbcd')
    return [(name === 'abcd' ? 0xc100 : 0x8100) | (data(args[1]) << 9) | data(args[0])]
  if (name === 'addx' || name === 'subx')
    return [(name === 'addx' ? 0xd100 : 0x9100) | (data(args[1]) << 9) | (size << 6) | data(args[0])]
  if (name === 'lea') return one(0x41c0 | ((register(args[1]) & 7) << 9), args[0])
  if (name in CONTROL) return one(CONTROL[name], args[0])
  if (name in UNARY) return one(UNARY[name] | (size << 6), args[0])
  if (name in WORD_TO_D) return one(WORD_TO_D[name] | (data(args[1]) << 9), args[0])

  if (name === 'move' || name === 'movea') {
    const [from, to] = args
    if (to === 'usp') return [0x4e60 | (register(from) & 7)]
    if (from === 'usp') return [0x4e68 | (register(to) & 7)]
    if (to === 'sr') return one(0x46c0, from)
    if (to === 'ccr') return one(0x44c0, from)
    if (from === 'sr') return one(0x40c0, to)
    const source = ea(from)
    const target = ea(to, 1 + source.more.length)
    const opcode = [0x1000, 0x3000, 0x2000][size]
    return [opcode | ((target.mode & 7) << 9) | ((target.mode & 0x38) << 3) | source.mode, ...source.more, ...target.more]
  }
  if (name === 'movem') {
    const store = !args[0].includes('(') && register(args[0].slice(0, 2)) >= 0
    const { mode, more } = ea(args[store ? 1 : 0], 2)
    let mask = list(args[store ? 0 : 1])
    if ((mode & 0x38) === 0x20) mask = Array.from({ length: 16 }, (_, n) => ((mask >> n) & 1) << (15 - n)).reduce((a, b) => a | b)
    return [(store ? 0x4880 : 0x4c80) | (size === 2 ? 0x40 : 0) | mode, mask, ...more]
  }
  if (name in IMMEDIATE) {
    if (args[1] === 'sr') return [IMMEDIATE[name] | 0x7c, ...immediate(args[0], 1)]
    if (args[1] === 'ccr') return [IMMEDIATE[name] | 0x3c, ...immediate(args[0], 0)]
    const { mode, more } = ea(args[1])
    return [IMMEDIATE[name] | (size << 6) | mode, ...immediate(args[0]), ...more]
  }
  if (name === 'addq' || name === 'subq')
    return one((name === 'addq' ? 0x5000 : 0x5100) | ((value(args[0].slice(1)) & 7) << 9) | (size << 6), args[1])
  if (name in DYADIC) {
    const target = register(args[1])
    if (target > 7) return one(DYADIC[name] | ((target & 7) << 9) | (size === 2 ? 0x1c0 : 0xc0), args[0])
    if (target >= 0) return one(DYADIC[name] | (target << 9) | (size << 6), args[0])
    return one(DYADIC[name] | 0x100 | (data(args[0]) << 9) | (size << 6), args[1])
  }
  if (name === 'eor') return one(0xb100 | (data(args[0]) << 9) | (size << 6), args[1])
  if (name in BITS) {
    if (args[0][0] !== '#') return one(0x0100 | BITS[name] | (data(args[0]) << 9), args[1])
    const { mode, more } = ea(args[1])
    return [0x0800 | BITS[name] | mode, ...immediate(args[0], 0), ...more]
  }
  const shift = name.match(/^(as|ls|rox|ro)([lr])$/)
  if (shift) {
    const count = args[0][0] === '#' ? (value(args[0].slice(1)) & 7) << 9 : 0x20 | (data(args[0]) << 9)
    return [0xe000 | count | (shift[2] === 'l' ? 0x100 : 0) | (size << 6) | (SHIFTS[shift[1]] << 3) | data(args[1])]
  }
  const branch = name === 'bra' ? 0 : name === 'bsr' ? 1 : name[0] === 'b' ? CONDITIONS.indexOf(name.slice(1)) : -1
  if (branch >= 0) {
    const distance = value(args[0]) - pc - 2
    if (suffix !== 's') return [0x6000 | (branch << 8), distance & 0xffff]
    if (final && (distance === 0 || distance < -128 || distance > 127)) throw Error('short branch out of range')
    return [0x6000 | (branch << 8) | (distance & 255)]
  }
  const loop = name === 'dbra' ? 1 : name.startsWith('db') ? CONDITIONS.indexOf(name.slice(2)) : -1
  if (loop >= 0) return [0x50c8 | (loop << 8) | data(args[0]), (value(args[1]) - pc - 2) & 0xffff]
  const set = name[0] === 's' ? CONDITIONS.indexOf(name.slice(1)) : -1
  if (set >= 0) return one(0x50c0 | (set << 8), args[0])
  throw Error('unknown instruction')
}
