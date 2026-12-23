// Rewind. The module takes a snapshot every few frames and keeps the newest.
// This file keeps the steps back to older ones in a ring of fixed size, with
// the input of the frames between. Any frame can then be reached: go to the
// snapshot before it and run the frames again.
import { MOST_WRITES, isMouse, poke } from './recording.js'

const BUDGET = 16 << 20
const EVERY = 4
// A frame is a list of words. The first has pad 1, pad 2 and what else
// happened. With a mouse in a port or writes to work RAM it is LONG: both
// ports follow, and as many writes as the topmost four bits say.
const TORN = 1 << 24
const RESET = 1 << 25
const LONG = 1 << 26
const COUNT = 28

function encode(port1, port2, writes = []) {
  if (!writes.length && !isMouse(port1) && !isMouse(port2)) return [port1 | (port2 << 12)]
  if (writes.length > MOST_WRITES) throw Error('Too many writes in one frame.')
  return [LONG | (writes.length << COUNT), port1, port2, ...writes]
}
const decode = ([head, port1, port2, ...writes]) => (head & LONG ? [port1, port2, writes] : [head & 0xfff, (head >> 12) & 0xfff])

export function history(core, { budget = BUDGET, every = EVERY } = {}) {
  const ring = new Uint8Array(budget)
  let steps = [] // { at, length, split, whole } from the oldest to the newest
  let recent = [] // frames since the newest snapshot
  let whole = true // whether the oldest snapshot holds the full picture
  let end = 0
  let reset = 0
  // Frames that a rewind still has to run again, because one of them waits for
  // a disc, and whether the reset before the first of them is done.
  let owing = []
  let begun = false

  const staging = (length) => new Uint8Array(core.memory.buffer, core.state_buffer(), length)
  function drop() {
    whole = steps.shift().whole
  }
  function store() {
    const split = core.snapshot()
    const input = new Uint8Array(Uint32Array.from(recent.flat()).buffer)
    const length = split + input.length
    if (length > budget) return begin()
    if (end + length > budget) {
      while (steps.length && steps[0].at >= end) drop()
      end = 0
    }
    while (steps.length && steps[0].at >= end && steps[0].at < end + length) drop()
    ring.set(staging(split), end)
    ring.set(input, end + split)
    steps.push({ at: end, length, split, whole: !!(recent.at(-1)[0] & TORN) })
    end += length
    recent = []
  }
  function note(input, flags) {
    recent.push([input[0] | flags, ...input.slice(1)])
    if (recent.length === every) store()
  }
  function pop() {
    const { at, length, split } = steps.pop()
    staging(split).set(ring.subarray(at, at + split))
    if (!core.step_back(split)) throw Error('The rewind history is damaged.')
    recent = []
    const words = new Uint32Array(ring.slice(at + split, at + length).buffer)
    for (let i = 0; i < words.length; ) {
      const size = words[i] & LONG ? 3 + (words[i] >>> COUNT) : 1
      recent.push([...words.subarray(i, (i += size))])
    }
    end = at
  }
  // Starts over. Call it wherever the game did not get by running.
  function begin() {
    owing = []
    begun = false
    steps = []
    recent = []
    end = reset = 0
    whole = !!core.frame_torn()
    core.snapshot()
  }
  // Returns false if there is still something to wait for.
  function settle() {
    for (; owing.length; owing.shift(), begun = false) {
      const [head, ...rest] = owing[0]
      const [port1, port2, writes] = decode(owing[0])
      if (head & RESET && !begun) core.reset()
      begun = true
      poke(core, writes)
      if (!core.run_frame(port1, port2)) return false
      note([head & ~TORN, ...rest], core.frame_torn() ? TORN : 0)
    }
    return true
  }
  function frame(port1, port2, writes) {
    if (!settle()) return 0
    poke(core, writes)
    const count = core.run_frame(port1, port2)
    if (!count) return 0
    note(encode(port1, port2, writes), (core.frame_torn() ? TORN : 0) | reset)
    reset = 0
    return count
  }
  return {
    begin,
    frame,
    reset() {
      core.reset()
      reset = RESET
    },
    get frames() {
      return Math.max(steps.length * every + recent.length + owing.length - 1, 0)
    },
    get bytes() {
      return steps.reduce((sum, { length }) => sum + length, 0)
    },
    // Goes back by up to `count` frames and returns by how many. What was
    // pressed after that is forgotten.
    rewind(count) {
      const done = steps.length * every + recent.length
      const here = done + owing.length
      const target = Math.max(here - count, 1)
      if (target >= here) return 0
      if (target >= done) {
        owing.length = target - done
        if (!owing.length) begun = false
        settle()
        return here - target
      }
      // A torn frame shows pixels from before it, which only a whole
      // snapshot has. Failing that, start a step earlier.
      const usable = () => (steps.at(-1)?.whole ?? whole) || !(recent[0][0] & TORN)
      while (steps.length && (steps.length * every >= target || !usable())) pop()
      if (!core.recall()) throw Error('The rewind history is damaged.')
      owing = recent.slice(0, target - steps.length * every)
      begun = false
      recent = []
      reset = 0
      settle()
      return here - target
    },
  }
}
