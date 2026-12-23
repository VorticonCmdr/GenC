// Finds where a game keeps its cursor, by experiment. From one frame of a
// recording the console goes on in several ways that differ in one thing: a
// direction held, or one field of work RAM changed. The cursor is what then
// moves in the picture. Nothing here reads profiles/.
import { compile, pointing } from '../web/pointing.js'
import { poke } from '../web/recording.js'
import { loadState, saveState } from '../web/state.js'
import { boot, sha1 } from './trace.js'

const DIRECTIONS = [4, 8, 1, 2] // left, right, up, down
const SETTLE = 8
const hex = (n) => n.toString(16).padStart(4, '0').toUpperCase()
const byte = (ram, at) => (ram[at >> 1] >> (at & 1 ? 0 : 8)) & 255
const word = (ram, at) => ram[at >> 1]
const setByte = (ram, at, value) => (ram[at >> 1] = at & 1 ? (ram[at >> 1] & 0xff00) | value : (ram[at >> 1] & 255) | (value << 8))
const view = (core) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)

function picture(core) {
  const [width, height, stride] = [core.frame_width(), core.frame_height(), core.frame_stride()]
  const pixels = new Uint32Array(width * height)
  const rows = new Uint32Array(core.memory.buffer, core.framebuffer(), stride * height)
  for (let y = 0; y < height; y++) pixels.set(rows.subarray(y * stride, y * stride + width), y * width)
  return { width, height, pixels }
}

function experiment(module, { image, region, frames }, frame, hold) {
  if (!Number.isSafeInteger(frame) || frame < 1 || frame > frames.length) throw Error(`Choose a frame from 1 to ${frames.length}.`)
  if (!Number.isSafeInteger(hold) || hold < 4 || hold > 60) throw Error('Hold must be from 4 to 60 frames.')
  const { core } = boot(module, image, region)
  for (const ports of frames.slice(0, frame)) core.run_frame(...ports)
  const state = saveState(core).slice()
  const initial = view(core).slice()
  // Every branch starts from the whole console, and all are equally long.
  function branch({ mask = 0, edit, profile, point, length = hold + SETTLE } = {}) {
    loadState(core, state)
    edit?.(view(core))
    const input = profile && pointing(profile)
    input?.aim(point)
    const trace = []
    for (let i = 0; i < length; i++) {
      const made = input?.frame(view(core), core.frame_width(), core.frame_height())
      if (made) poke(core, made.writes)
      core.run_frame((i < length - SETTLE ? mask : 0) | (made?.pads ?? 0), 0)
      if (mask) trace.push(view(core).slice())
    }
    return { trace, ram: view(core).slice(), ...picture(core) }
  }
  return { frame, hold, branch, initial }
}

// Equally long branches show the same animation. What is gone from the
// picture in all four directions is the cursor. Its colours have to show up again at the
// far end of each movement, and little else may have changed.
function track(idle, moves) {
  const { width, height } = idle
  if (moves.some((move) => move.width !== width || move.height !== height)) throw Error('The size of the picture changes. Try another frame.')
  const x = (i) => i % width
  const y = (i) => Math.floor(i / width)
  const common = []
  const edges = [width, -1, height, -1]
  const counts = [0, 0, 0, 0]
  for (let i = 0; i < idle.pixels.length; i++) {
    let n = 0
    for (let k = 0; k < 4; k++) {
      if (moves[k].pixels[i] === idle.pixels[i]) continue
      n++
      counts[k]++
      const v = k < 2 ? x(i) : y(i)
      edges[k] = k % 2 ? Math.max(edges[k], v) : Math.min(edges[k], v)
    }
    if (n === 4) common.push(i)
  }
  if (common.length < 4 || common.length > 2048) throw Error('No cursor stands out. Choose a frame where it is visible, at rest and away from the edges.')
  let box = [width, -1, height, -1]
  for (const i of common) box = [Math.min(box[0], x(i)), Math.max(box[1], x(i)), Math.min(box[2], y(i)), Math.max(box[3], y(i))]
  if (box[1] - box[0] >= 48 || box[3] - box[2] >= 48) throw Error('What moves is too large for a cursor. Try another frame.')
  const shifts = edges.map((v, k) => v - box[k])
  const targets = shifts.map((distance, k) => {
    const delta = distance * (k < 2 ? 1 : width)
    const { pixels } = moves[k]
    const hits = common.filter((i) => pixels[i + delta] === idle.pixels[i] && idle.pixels[i + delta] !== idle.pixels[i])
    if (distance * (k % 2 ? 1 : -1) <= 0 || hits.length < common.length * 0.8 || counts[k] > common.length * 2.5)
      throw Error('More than a cursor moves. Try another frame or hold length.')
    return [...common, ...hits.map((i) => i + delta)]
  })
  return {
    width,
    height,
    box,
    shifts,
    matches: (k, { pixels }) => targets[k].every((i) => moves[k].pixels[i] === pixels[i]),
  }
}

// A counter beside the position can go along with the D-pad too. Half a unit
// more in a real fraction stays a difference of just that, and carries over
// into the position at some time.
function fractional(at, { branch, initial }, base, positive) {
  if (at & 1 || !positive.trace.some((ram) => byte(ram, at + 1) !== byte(initial, at + 1))) return false
  const test = branch({ mask: DIRECTIONS[base + 1], edit: (ram) => setByte(ram, at + 1, byte(ram, at + 1) ^ 128) })
  const difference = byte(initial, at + 1) & 128 ? -128 : 128
  let carry = false
  for (const [i, ram] of positive.trace.entries()) {
    if (word(test.trace[i], at) - word(ram, at) !== difference) return false
    if (byte(test.trace[i], at) !== byte(ram, at)) carry = true
  }
  return carry
}

function axis(base, trial, idle, moves, cursor) {
  const name = base ? 'Y' : 'X'
  const { initial, branch } = trial
  const [a, b] = moves.slice(base, base + 2)
  const still = [idle, ...moves.slice(2 - base, 4 - base)]
  const found = []
  for (let at = 0; at < 0x10000; at++)
    for (const wide of [false, true]) {
      // A word whose upper half is always 0 is taken for a word. The 68000
      // has no reason to keep a lone byte at an odd address.
      const upper = [initial, a.ram, b.ram].map((ram) => byte(ram, at & 0xfffe))
      if (wide ? at & 1 : at & 1 && (upper.every((n) => n === 0) || upper[1] !== upper[2])) continue
      const value = wide ? word : byte
      const [low, start, high] = [a.ram, initial, b.ram].map((ram) => value(ram, at))
      if (low >= start || high <= start || still.some(({ ram }) => value(ram, at) !== start)) continue
      const scale = cursor.shifts[base] / (low - start)
      if (!Number.isInteger(scale) || scale < 1 || scale * (high - start) !== cursor.shifts[base + 1]) continue
      const centre = Math.floor((cursor.box[base] + cursor.box[base + 1] + 1) / 2)
      const offset = centre - start * scale
      if (Math.abs(offset) > 512) continue
      found.push({ at, end: at + (wide ? 2 : 1), type: wide ? 'uint16' : 'uint8', scale, offset, values: [low, start, high] })
      if (found.length > 32) throw Error(`Too much of the work RAM moves like ${name}. Try another frame.`)
    }
  // Copies, such as the table of sprites, go along but move nothing. So each
  // field is changed alone, with the pad released.
  const active = found.filter(({ at, end }) =>
    [base, base + 1].every((k) => {
      const edit = (ram) => {
        for (let i = at; i < end; i++) setByte(ram, i, byte(moves[k].ram, i))
      }
      return cursor.matches(k, branch({ edit }))
    }),
  )
  if (active.length > 1) throw Error(`More than one field moves the cursor in ${name}: ${active.map(({ at }) => hex(at)).join(', ')}.`)
  if (!active.length) throw Error(`No single field moves the cursor in ${name}. Try another frame.`)
  const [field] = active
  if (field.type === 'uint8' && fractional(field.at, trial, base, b)) field.type = 'fixed8.8'
  // How far the pad takes it, if that is less than 400 frames away.
  const limits = [base, base + 1].map((k) => (field.type === 'uint16' ? word : byte)(branch({ mask: DIRECTIONS[k], length: 400 }).ram, field.at))
  return { ...field, tested: found.length, limits }
}

function verify(profile, digest, trial, axes, cursor) {
  const compiled = compile(profile)
  if (profile.sha1 !== digest) throw Error('The profile is for another cartridge.')
  if (compiled.width !== cursor.width || compiled.height !== cursor.height) throw Error('The profile is for another size of picture.')
  for (const [i, key] of ['x', 'y'].entries()) {
    const { at, type, scale, values } = axes[i]
    const tag = key.toUpperCase()
    const centre = profile.display[`offset${tag}`] + values[1] * profile.display[`scale${tag}`]
    if (compiled[key].at !== at || profile[key].type !== type || profile.display[`scale${tag}`] !== scale || centre < cursor.box[2 * i] || centre > cursor.box[2 * i + 1])
      throw Error(`The profile does not agree with how the cursor moves in ${tag}.`)
  }
  if (!compiled.guard(trial.initial)) throw Error('The guard does not hold at this frame.')
  for (let k = 0; k < 4; k++) {
    const place = axes.map(({ values }, i) => values[i === k >> 1 ? (k % 2) * 2 : 1])
    const { offsetX, offsetY, scaleX, scaleY } = profile.display
    const point = { x: place[0] * scaleX + offsetX, y: place[1] * scaleY + offsetY }
    if (!cursor.matches(k, trial.branch({ profile: compiled, point }))) throw Error('The profile does not repeat all four movements.')
  }
}

// `item` is { image, region, frames } as from lab/cases.js. With a
// `profile` that is tested too.
export function discover(module, item, { frame = item.frames.length, hold = 16, profile } = {}) {
  const trial = experiment(module, item, frame, hold)
  const idle = trial.branch()
  const moves = DIRECTIONS.map((mask) => trial.branch({ mask }))
  const cursor = track(idle, moves)
  const axes = [0, 2].map((base) => axis(base, trial, idle, moves, cursor))
  const [x, y] = axes
  const digest = sha1(item.image)
  if (profile) verify(profile, digest, trial, axes, cursor)
  const field = ({ at, type }) => ({ address: hex(at), type, min: null, max: null })
  // What was not measured stays empty. It is never guessed.
  return {
    status: 'unverified',
    candidate: {
      name: null,
      mode: null,
      sha1: digest,
      guard: null,
      x: field(x),
      y: field(y),
      display: { width: cursor.width, height: cursor.height, offsetX: x.offset, offsetY: y.offset, scaleX: x.scale, scaleY: y.scale },
      button: null,
      clickFrames: null,
    },
    evidence: {
      frame,
      hold,
      box: cursor.box,
      shifts: cursor.shifts,
      x: { values: x.values, limits: x.limits, tested: x.tested },
      y: { values: y.values, limits: y.limits, tested: y.tested },
      profileMovement: profile ? 'repeated' : undefined,
    },
  }
}

// Words that have one value in all frames `inside` and never that one in
// any frame `outside`. Both are lists of [first, last]. The guard of a
// profile has to be one that the game itself goes by, so look it up in the
// program before trusting it.
export function guards(module, { image, region, frames }, inside, outside) {
  const { core } = boot(module, image, region)
  const within = (list, n) => list.some(([first, last]) => n >= first && n <= last)
  let value
  const good = new Uint8Array(0x8000).fill(1)
  const early = [] // outside frames before the value is known
  const rule = (ram) => {
    for (let i = 0; i < 0x8000; i++) if (ram[i] === value[i]) good[i] = 0
  }
  frames.forEach((pads, n) => {
    core.run_frame(...pads)
    const ram = view(core)
    if (within(inside, n + 1)) {
      if (!value) {
        value = ram.slice()
        early.forEach(rule)
      }
      for (let i = 0; i < 0x8000; i++) if (ram[i] !== value[i]) good[i] = 0
    } else if (within(outside, n + 1)) {
      if (value) rule(ram)
      else if (n % 8 === 0) early.push(ram.slice())
    }
  })
  if (!value) throw Error('No frame is inside.')
  return [...good.keys()].filter((i) => good[i]).map((i) => ({ address: hex(i * 2), equals: hex(value[i]) }))
}
