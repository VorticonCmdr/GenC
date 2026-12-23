// What a mouse or a finger on the picture does: direct pointing, or a Sega
// Mouse in a port. Also the panel "Controls" and the pad for touch screens.
import { mouseState } from './mouse.js'
import { buttons, pixel, pointing } from './pointing.js'
import { profileFor } from './profiles.js'
import { touchpad } from './touch.js'

const $ = (id) => document.getElementById(id)
const NAMES = { 1: 'left', 2: 'right', 4: 'middle' } // the bits of event.buttons
const TOUCH_MARGIN = 6 // pixels by which the edges begin earlier for a finger
const FAR = 8 // CSS pixels that a tap may move, and how long it may take
const LONG = 400

// What this browser remembers of a cartridge. It works without that too.
function remembered(key, good) {
  try {
    const value = JSON.parse(localStorage.getItem(key))
    if (value && good(value)) return value
  } catch {}
}
function remember(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

// `page` offers live(), whether the game takes input now, pause, say and widen.
export function controls(core, page) {
  const screen = $('screen')
  const mice = [mouseState(), mouseState()]
  const pad = touchpad($('touchpad'), page.live)
  const chosen = [$('port1'), $('port2')]
  let cartridge
  let profile, pointer, mapping // of direct pointing
  let ports = [false, false] // which have a mouse
  let target = 0 // the one that the browser's mouse moves
  let finger // that aims, { id, x, y, time, tap }
  let last // where the mouse was, if it is not locked
  let held = 0 // buttons of the browser's mouse

  const pointed = () => $('direct').checked && !!pointer
  const mousy = () => ports[0] || ports[1]
  const locked = () => document.pointerLockElement === screen
  // Counted from the edge of a console's picture. Widescreen has pixels beyond.
  const place = (event) => {
    const at = pixel(event, screen.getBoundingClientRect(), core.frame_width(), core.frame_height(), !!document.fullscreenElement)
    return at && { ...at, x: at.x - core.frame_margin() }
  }

  function clear() {
    pointer?.clear()
    for (const mouse of mice) mouse.clear()
    pad.clear()
    finger = last = undefined
    held = 0
  }

  // Which buttons went down or up. Only the first is a pointerdown, the others
  // are moves. A button that went down outside of the picture does not count.
  function changed(event, press, release) {
    const now = event.type === 'pointerdown' || held ? event.buttons & 7 : 0
    for (const bit of [1, 2, 4]) {
      if (now & ~held & bit) press(bit)
      if (held & ~now & bit) release(bit)
    }
    held = now
  }
  // A finger that touches, moves and leaves. Returns whether it is the one.
  function follow(event) {
    if (event.type === 'pointerdown') {
      if (finger) return (finger.tap = false)
      screen.setPointerCapture(event.pointerId)
      finger = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, tap: true }
    }
    if (finger?.id !== event.pointerId) return false
    event.preventDefault()
    if (Math.hypot(event.clientX - finger.x, event.clientY - finger.y) > FAR || event.timeStamp - finger.time > LONG) finger.tap = false
    return true
  }

  function point(event) {
    const at = place(event)
    if (!at) return
    if (event.pointerType === 'mouse') {
      if (finger) return
      pointer.aim(at)
      changed(event, (bit) => mapping[NAMES[bit]] && pointer.press(mapping[NAMES[bit]], bit, at), (bit) => pointer.release(bit))
    } else if (follow(event)) {
      pointer.aim({ ...at, margin: TOUCH_MARGIN })
      if (event.type !== 'pointerup') return
      if (finger.tap && mapping.tap) {
        pointer.press(mapping.tap, 0, at)
        pointer.release(0)
      }
      pointer.aim()
      finger = undefined
    }
  }
  function move(event) {
    const mouse = mice[target]
    const rect = screen.getBoundingClientRect()
    if (!rect.width) return
    const by = (dx, dy) => mouse.move((dx * core.frame_width()) / rect.width, (dy * core.frame_height()) / rect.height)
    if (event.pointerType === 'mouse') {
      if (finger) return
      if (locked()) by(event.movementX, event.movementY)
      else if (last) by(event.clientX - last.x, event.clientY - last.y)
      last = { x: event.clientX, y: event.clientY }
      // Bits of the browser and of the Sega Mouse are the same for these three.
      changed(event, mouse.down, mouse.up)
    } else {
      const from = finger && { ...finger, ...last }
      if (!follow(event)) return
      if (from) by(event.clientX - from.x, event.clientY - from.y)
      last = { x: event.clientX, y: event.clientY }
      if (event.type !== 'pointerup') return
      if (finger.tap) mouse.down(1), mouse.up(1)
      finger = last = undefined
    }
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup'])
    screen.addEventListener(type, (event) => {
      if (!page.live()) return
      if (event.pointerType === 'mouse' && type === 'pointerdown' && (pointed() || mousy())) {
        if (!locked()) screen.setPointerCapture(event.pointerId)
        event.preventDefault()
      }
      if (pointed()) point(event)
      else if (mousy()) move(event)
    })
  // The pointer is gone. Whatever it held is let go.
  function gone(event) {
    if (event.pointerType !== 'mouse' && event.pointerId !== finger?.id) return
    if (event.type === 'pointerleave' && (finger || held)) return
    if (event.type === 'lostpointercapture' && event.pointerType === 'mouse' && !held) return
    pointer?.aim()
    for (const bit of [0, 1, 2, 4]) pointer?.release(bit), mice[target].up(bit)
    finger = last = undefined
    held = 0
  }
  for (const type of ['pointerleave', 'pointercancel', 'lostpointercapture']) screen.addEventListener(type, gone)
  screen.addEventListener('contextmenu', (event) => (pointed() || mousy()) && event.preventDefault())
  document.addEventListener('pointerlockchange', () => {
    last = undefined
    if (held) for (const bit of [1, 2, 4]) mice[target].up(bit)
    held = 0
    $('lock').textContent = locked() ? 'Esc frees the mouse' : 'Capture mouse'
  })

  const hint = () => {
    const act = (name, verb) => mapping[name] && `${verb} for ${mapping[name]}`
    const fingers = matchMedia('(pointer: coarse)').matches
    return [profile.mode, fingers ? act('tap', 'Tap') : act('left', 'Click')].filter(Boolean).join(' · ')
  }
  function show() {
    // One mouse cannot do both.
    const free = !!profile && !mousy()
    if (!free) $('direct').checked = false
    $('directRow').hidden = !profile
    $('direct').disabled = !free
    $('directHint').textContent = !profile ? '' : free ? hint() : 'Off while a port has a mouse'
    $('bindings').hidden = !profile
    $('lock').hidden = !mousy() || !screen.requestPointerLock
    $('targetRow').hidden = !(ports[0] && ports[1])
    $('target').value = target
    chosen.forEach((select, i) => (select.value = ports[i] ? 'mouse' : 'pad'))
    for (const select of $('bindings').querySelectorAll('select')) select.value = mapping?.[select.name] ?? ''
    screen.classList.toggle('grabs', pointed() || mousy())
    screen.dataset.pointing = pointed() ? 'on' : 'off'
  }

  // Many games leave garbage beside their picture, so this is kept for each
  // cartridge and starts switched off.
  const wideKey = () => `genc:wide:v1:${cartridge.sha1}`
  $('wide').onchange = () => {
    remember(wideKey(), $('wide').checked)
    page.widen($('wide').checked)
    $('wide').blur()
  }

  const pointKey = () => `genc:pointing:v1:${cartridge.sha1}`
  const portKey = () => `genc:ports:v1:${cartridge.sha1}`
  const standard = () => ({ tap: profile.button, left: profile.button, middle: '', right: '' })
  function keep(key, value) {
    $('controlsNote').textContent = remember(key, value) ? '' : 'This browser does not keep these settings.'
    clear()
    show()
  }
  for (const select of $('bindings').querySelectorAll('select')) {
    select.add(new Option('Nothing', ''))
    for (const name of buttons) select.add(new Option(name, name))
    select.onchange = () => {
      mapping[select.name] = select.value
      keep(pointKey(), mapping)
    }
  }
  $('direct').onchange = () => {
    clear()
    show()
    // The game has the keyboard, not the checkbox.
    $('direct').blur()
  }
  for (const select of [...chosen, $('target')])
    select.onchange = () => {
      if (locked()) document.exitPointerLock()
      ports = chosen.map(({ value }) => value === 'mouse')
      target = ports[0] && ports[1] ? +$('target').value : +ports[1]
      keep(portKey(), { ports, target })
    }
  $('lock').onclick = async () => {
    try {
      await screen.requestPointerLock()
    } catch {
      page.say('The browser did not capture the mouse. Try again in a moment.', true)
    }
  }
  let resume = false
  $('controlsButton').onclick = () => {
    if ($('controls').open) return
    resume = page.pause(true)
    $('controlsNote').textContent = ''
    show()
    $('controls').showModal()
  }
  $('closeControls').onclick = () => $('controls').close()
  $('controls').onclose = () => page.pause(!resume)

  return {
    clear,
    // After a cartridge was loaded. Direct pointing always starts switched off.
    async opened(next) {
      cartridge = next
      if (locked()) document.exitPointerLock()
      clear()
      profile = pointer = mapping = undefined
      $('direct').checked = false
      $('controlsButton').disabled = false
      $('wide').checked = !!remembered(wideKey(), (value) => value === true)
      page.widen($('wide').checked)
      const saved = remembered(portKey(), ({ ports, target }) => ports?.length === 2 && ports.every((is) => typeof is === 'boolean') && (target === 0 || target === 1))
      ports = saved?.ports ?? [false, false]
      target = ports[0] && ports[1] ? saved.target : +ports[1]
      show()
      const found = next.rom && (await profileFor(core, next.rom.length))
      // Another cartridge may have come meanwhile.
      if (cartridge !== next || !found) return
      profile = found
      pointer = pointing(profile)
      const good = (value) => ['tap', 'left', 'middle', 'right'].every((name) => value[name] === '' || buttons.includes(value[name]))
      mapping = remembered(pointKey(), good) ?? standard()
      show()
    },
    // What goes into the ports in the next frame, and into work RAM. A
    // replay brings its own.
    frame(pads, live) {
      const both = [pads[0] | pad.frame(), pads[1]]
      let writes = []
      if (live && pointed()) {
        const ram = new Uint16Array(core.memory.buffer, core.wram(), 0x8000)
        const made = pointer.frame(ram, core.frame_width() - core.frame_margin() * 2, core.frame_height())
        both[0] |= made.pads
        writes = made.writes
      }
      return [...both.map((word, i) => (ports[i] ? mice[i].frame(word) : word)), writes]
    },
  }
}
