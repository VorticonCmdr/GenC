// Pad streams are written as steps: [frames, pad 1, pad 2], where a pad is a
// list of buttons such as 'right+b'.
const BITS = ['up', 'down', 'left', 'right', 'a', 'b', 'c', 'x', 'y', 'z', 'start', 'mode']

export function bits(names = '') {
  return names
    .split('+')
    .filter(Boolean)
    .reduce((sum, name) => {
      const bit = BITS.indexOf(name)
      if (bit < 0) throw Error(`Unknown button ${name}`)
      return sum | (1 << bit)
    }, 0)
}

export const steps = (...list) =>
  list.flatMap(([count, pad1, pad2]) => Array.from({ length: count }, () => [bits(pad1), bits(pad2)]))

// Repeatable varied play: holds one choice for 6 to 69 frames, then another.
export function wander(frames, seed, choices1, choices2 = ['']) {
  const out = []
  let state = seed
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state >>> 16
  }
  while (out.length < frames) {
    const pair = [bits(choices1[next() % choices1.length]), bits(choices2[next() % choices2.length])]
    for (let left = 6 + (next() & 63); left && out.length < frames; left--) out.push(pair)
  }
  return out
}
