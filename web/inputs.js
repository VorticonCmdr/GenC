// Bit order matches the core: Up, Down, Left, Right, A, B, C, X, Y, Z, Start, Mode.
export const keyboards = [
  ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyZ', 'KeyX', 'KeyC', 'KeyA', 'KeyS', 'KeyD', 'Enter', 'ShiftRight'],
  ['KeyI', 'KeyK', 'KeyJ', 'KeyL', 'KeyV', 'KeyB', 'KeyN', 'KeyF', 'KeyG', 'KeyH', 'Digit1', 'Digit2'],
]
export const groups = [[0, 1, 2, 3], [4, 5, 6], [7, 8, 9], [10], [11]]

export function keyName(code) {
  const special = {
    ShiftRight: 'R Shift',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
  }
  return special[code] || code.replace(/^(Key|Digit)/, '')
}

export function gamepad(pad) {
  if (!pad || pad.mapping !== 'standard') return 0
  // Standard face buttons are ordered bottom, right, left, top. A B C sit on
  // left, bottom, right. X Y Z take top and the two shoulders.
  const buttons = [12, 13, 14, 15, 2, 0, 1, 3, 4, 5, 9, 8]
  let bits = buttons.reduce((mask, b, i) => mask | (pad.buttons[b]?.pressed ? 1 << i : 0), 0)
  const [x, y] = pad.axes
  if (y < -0.5) bits |= 1
  if (y > 0.5) bits |= 2
  if (x < -0.5) bits |= 4
  if (x > 0.5) bits |= 8
  return bits
}
