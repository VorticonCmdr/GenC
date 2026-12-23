// Recordings: what happened in both controller ports in every frame, with
// hashes to check a replay against. lab/ and recordings/ use the same format and the same
// hashes, see docs/m1-trace.md. This file may only use what Node has too.
export const STREAMS = ['video', 'audio', 'ram']
const EVERY = 60
const LONGEST = 60 * 60 * 60 * 12

export const hex = (hash) => (hash >>> 0).toString(16).padStart(8, '0')

// MurmurHash3 x86_32 over whole words, as in lab/probe.c.
export function mixWords(h, words) {
  for (let i = 0; i < words.length; i++) {
    let k = Math.imul(words[i], 0xcc9e2d51)
    k = (k << 15) | (k >>> 17)
    h ^= Math.imul(k, 0x1b873593)
    h = Math.imul((h << 13) | (h >>> 19), 5) + 0xe6546b64
    h |= 0
  }
  return h
}

export function finish(h) {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

// A port holds the 12 bits of a pad, or a mouse: bit 31 and the rest as in
// run_frame of core/player.c. Bit 30 is never set.
export const isMouse = (word) => word >= 2 ** 31
export const portWord = (word) => (isMouse(word >>> 0) ? word & ~(1 << 30) : word & 0xfff) >>> 0

// Direct pointing changes work RAM just before a frame runs. A write is one
// number, the even address below $10000 times 65536 plus the word to put there.
export const MOST_WRITES = 15 // in one frame
export function poke(core, writes) {
  if (!writes?.length) return
  const ram = new Uint16Array(core.memory.buffer, core.wram(), 0x8000)
  for (const write of writes) ram[write >>> 17] = write
}

// Runs a frame and hashes what a player can see and hear, and work RAM. Only
// a session knows of writes, a bare module ignores them. Returns nothing if the
// frame has to wait for a disc.
export function publicFrame(core, port1, port2, writes) {
  const count = core.run_frame(port1, port2, writes)
  if (!count && core.disc_missing?.() >= 0) return
  const words = (at, length) => new Uint32Array(core.memory.buffer, at, length)
  const [width, height, stride] = [core.frame_width(), core.frame_height(), core.frame_stride()]
  const pixels = words(core.framebuffer(), stride * height)
  let video = (width << 16) | height
  for (let y = 0; y < height; y++) video = mixWords(video, pixels.subarray(y * stride, y * stride + width))
  const hash = (view) => finish(mixWords(view.byteLength, view))
  return [finish(video), hash(words(core.audio_buffer(), count)), hash(words(core.wram(), 0x4000))]
}

// Folds every hash of a stream so far into one, and keeps that once a
// second and after the last frame.
export function digester(streams = STREAMS) {
  const folded = streams.map(() => 0)
  const marks = streams.map(() => [])
  const now = (s) => hex(finish(folded[s]))
  let frames = 0
  return {
    add(row) {
      frames++
      for (let s = 0; s < streams.length; s++) {
        folded[s] = mixWords(folded[s], [row[s]])
        if (frames % EVERY === 0) marks[s].push(now(s))
      }
    },
    digest() {
      const all = streams.map((name, s) => [name, (frames % EVERY ? [...marks[s], now(s)] : marks[s]).join(' ')])
      return { frames, ...Object.fromEntries(all) }
    },
  }
}

// Returns nothing, or the first span of frames where two digests part. Only
// streams that both have count: the player cannot see all that lab/ hashes.
export function drift(expected, actual) {
  if (expected.frames !== actual.frames) return { frames: [expected.frames, actual.frames] }
  let first
  for (const stream of Object.keys(actual)) {
    if (stream === 'frames' || !expected[stream]) continue
    const [a, b] = [expected[stream].split(' '), actual[stream].split(' ')]
    const i = a.findIndex((mark, n) => mark !== b[n])
    if (i < 0 || (first && first.mark <= i)) continue
    first = { mark: i, from: i * EVERY + 1, to: Math.min((i + 1) * EVERY, actual.frames), stream, expected: a[i], actual: b[i] }
  }
  return first
}

// Ports are run-length encoded as [frames, port 1, port 2]. The words are
// those of run_frame in core/player.c.
export function extend(runs, pad1, pad2) {
  const last = runs.at(-1)
  if (last && last[1] === pad1 && last[2] === pad2) last[0]++
  else runs.push([1, pad1, pad2])
}

export function recorder(core) {
  const pads = []
  const pokes = [] // [frame, address, word], counting frames from 0
  const hashes = digester()
  let frame = 0
  return {
    frame(pad1, pad2, writes = []) {
      const row = publicFrame(core, pad1, pad2, writes)
      if (!row) return
      extend(pads, pad1, pad2)
      for (const write of writes) pokes.push([frame, write >>> 16, write & 0xffff])
      hashes.add(row)
      frame++
    },
    finish: () => ({ pads, ...(pokes.length && { writes: pokes }), expected: hashes.digest() }),
  }
}

// Plays a recording frame by frame. step() returns false after the last, or if
// the frame has to wait for a disc. `parted` is set to the first span of
// frames, a second at most, whose hashes differ from the recorded ones.
export function player(core, { pads, writes = [], expected }) {
  const total = pads.reduce((sum, [count]) => sum + count, 0)
  const marks = STREAMS.map((name) => expected?.[name]?.split(' '))
  const hashes = digester()
  let run = 0
  let used = 0
  let written = 0
  const self = { total, frame: 0, parted: undefined, checked: marks.some(Boolean), step }
  function step() {
    if (self.frame === total) return false
    const [count, pad1, pad2] = pads[run]
    const now = []
    for (let i = written; writes[i]?.[0] === self.frame; i++) now.push(((writes[i][1] << 16) | writes[i][2]) >>> 0)
    const row = publicFrame(core, pad1, pad2, now)
    if (!row) return false
    if (++used === count) run++, (used = 0)
    written += now.length
    hashes.add(row)
    self.frame++
    if (self.parted || (self.frame % EVERY && self.frame !== total)) return true
    const mark = Math.ceil(self.frame / EVERY) - 1
    const seen = hashes.digest()
    const stream = STREAMS.find((name, s) => marks[s] && marks[s][mark] !== seen[name].split(' ')[mark])
    if (stream) self.parted = { from: mark * EVERY + 1, to: self.frame, stream }
    return true
  }
  return self
}

// Recordings are files from outside, so everything the player uses is checked.
export function parse(text) {
  let item
  try {
    item = JSON.parse(text)
  } catch {
    throw Error('This is not a recording.')
  }
  const whole = (n, max) => Number.isInteger(n) && n >= 0 && n <= max
  const port = (word) => whole(word, 0xfff) || (whole(word, 2 ** 32 - 1) && isMouse(word) && portWord(word) === word)
  const { name, sha1, region = 0, pads, writes, state, expected } = item ?? {}
  if (typeof sha1 !== 'string' || !/^[0-9a-f]{40}$/.test(sha1) || !Array.isArray(pads) || !whole(region, 3))
    throw Error('This is not a recording.')
  let total = 0
  for (const run of pads) {
    if (!Array.isArray(run) || !whole(run[0], LONGEST) || !run[0] || !port(run[1]) || !port(run[2]))
      throw Error('The recording is damaged.')
    total += run[0]
  }
  if (!total || total > LONGEST) throw Error('The recording is empty or too long.')
  if (writes !== undefined && !Array.isArray(writes)) throw Error('The recording is damaged.')
  writes?.forEach((write, i) => {
    const good = Array.isArray(write) && whole(write[0], total - 1) && whole(write[1], 0xfffe) && !(write[1] & 1) && whole(write[2], 0xffff)
    if (!good || (i && writes[i - 1][0] > write[0]) || writes[i - MOST_WRITES]?.[0] === write[0]) throw Error('The recording is damaged.')
  })
  const marks = Math.ceil(total / EVERY)
  if (expected !== undefined) {
    const good = (list) => typeof list === 'string' && list.split(' ').length === marks
    if (expected?.frames !== total || !STREAMS.every((s) => expected[s] === undefined || good(expected[s])))
      throw Error('The recording and its hashes do not belong together.')
  }
  if (state !== undefined && typeof state !== 'string') throw Error('The recording is damaged.')
  return { name: String(name ?? 'recording').slice(0, 80), sha1, region, pads, writes, state, expected }
}
