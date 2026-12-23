// The pad on a touch screen. It is pad 1.
const TAP = 4 // frames that the shortest press lasts

// The cross is one control that a thumb slides on, with diagonals.
export function direction(event, rect) {
  const x = (event.clientX - rect.left) / rect.width - 0.5
  const y = (event.clientY - rect.top) / rect.height - 0.5
  const radius = Math.hypot(x, y)
  if (radius < 0.09 || radius > 0.76) return 0
  let mask = 0
  if (Math.abs(x) > radius * 0.4) mask |= x < 0 ? 4 : 8
  if (Math.abs(y) > radius * 0.4) mask |= y < 0 ? 1 : 2
  return mask
}

export function touchpad(root, live) {
  const held = new Map() // by pointer: { mask, frames }
  let tapped = [] // presses that were over too soon: { mask, frames } to go
  root.addEventListener('pointerdown', (event) => {
    const control = event.target.closest('.cross, button[data-bit]')
    if (!control || !live() || event.button !== 0) return
    event.preventDefault()
    control.setPointerCapture(event.pointerId)
    const cross = control.classList.contains('cross')
    held.set(event.pointerId, { cross, mask: cross ? direction(event, control.getBoundingClientRect()) : 1 << control.dataset.bit, frames: 0 })
  })
  root.addEventListener('pointermove', (event) => {
    const finger = held.get(event.pointerId)
    if (finger?.cross) finger.mask = direction(event, event.target.getBoundingClientRect())
  })
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'])
    root.addEventListener(end, (event) => {
      const finger = held.get(event.pointerId)
      if (finger && end === 'pointerup' && finger.frames < TAP) tapped.push({ mask: finger.mask, frames: TAP - finger.frames })
      held.delete(event.pointerId)
    })
  // A keyboard or a screen reader can press the buttons too.
  root.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-bit]')
    if (button && live() && event.detail === 0) tapped.push({ mask: 1 << button.dataset.bit, frames: TAP })
  })
  root.addEventListener('contextmenu', (event) => event.preventDefault())
  return {
    clear() {
      held.clear()
      tapped = []
    },
    frame() {
      let pads = 0
      for (const finger of held.values()) (pads |= finger.mask), finger.frames++
      for (const tap of tapped) (pads |= tap.mask), tap.frames--
      tapped = tapped.filter(({ frames }) => frames > 0)
      return pads
    },
  }
}
