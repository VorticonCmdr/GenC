// The Sega Mouse in a controller port. The browser's pointer moves it, with
// pointer lock or without, and so does a finger.

const LONGEST = 4095

// A frame's word for run_frame, see core/player.c.
export const mouseWord = (x, y, buttons) => (0x80000000 | ((y & 0x1fff) << 17) | ((x & 0x1fff) << 4) | (buttons & 15)) >>> 0

// Collects what happens between two frames. No movement is lost to rounding, and
// a click between two frames still counts for one.
export function mouseState() {
  let x, y, held, pressed
  function clear() {
    x = y = held = pressed = 0
  }
  clear()
  const whole = (n) => Math.max(-LONGEST, Math.min(LONGEST, Math.trunc(n)))
  return {
    clear,
    move(dx, dy) {
      x += dx
      y += dy
    },
    down(button) {
      held |= button
      pressed |= button
    },
    up(button) {
      held &= ~button
    },
    // A, B, C and Start of the pad that would be in this port are the left,
    // right and middle button and Start.
    frame(pad = 0) {
      const [dx, dy] = [whole(x), whole(y)]
      x -= dx
      y -= dy
      const word = mouseWord(dx, dy, held | pressed | ((pad >> 4) & 1) | ((pad >> 4) & 2) | ((pad >> 4) & 4) | ((pad >> 7) & 8))
      pressed = 0
      return word
    },
  }
}
