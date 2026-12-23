// Direct pointing: the pointer sets a game's own cursor. A profile says where
// in work RAM the game keeps it, and when that may be written to. Profiles are
// data, never code. docs/m6.md describes them, profiles/ has them.
// Nothing here touches the page.
export const buttons = ['Up', 'Down', 'Left', 'Right', 'A', 'B', 'C', 'X', 'Y', 'Z', 'Start', 'Mode']
const TYPES = { uint8: [1, 255], uint16: [2, 65535], 'fixed8.8': [2, 255] } // bytes and largest value
const MOST_CLICKS = 3 // waiting for their turn

function check(good) {
  if (!good) throw Error('Invalid pointing profile.')
}
function fields(object, required, optional = []) {
  check(object && typeof object === 'object' && !Array.isArray(object))
  const names = Object.keys(object)
  check(required.every((name) => names.includes(name)) && names.every((name) => required.includes(name) || optional.includes(name)))
}
function integer(n, min, max) {
  check(Number.isInteger(n) && n >= min && n <= max)
  return n
}
// Addresses are offsets from $FF0000. The 68000 reads words at even ones.
function address(text, bytes) {
  check(typeof text === 'string' && /^[0-9A-F]{4}$/.test(text))
  const at = parseInt(text, 16)
  check(bytes === 1 || !(at & 1))
  return at
}
const read = (ram, at, bytes) => (bytes === 2 ? ram[at >> 1] : (ram[at >> 1] >> (at & 1 ? 0 : 8)) & 255)

function guard(list) {
  check(Array.isArray(list) && list.length > 0 && list.length <= 8)
  const all = list.map((item) => {
    fields(item, ['address', 'equals'])
    check(typeof item.equals === 'string' && /^([0-9A-F]{2}|[0-9A-F]{4})$/.test(item.equals))
    const bytes = item.equals.length / 2
    return { at: address(item.address, bytes), bytes, value: parseInt(item.equals, 16) }
  })
  return { all, holds: (ram) => all.every(({ at, bytes, value }) => read(ram, at, bytes) === value) }
}

function axis(item, offset, scale) {
  fields(item, ['address', 'type', 'min', 'max'])
  check(Object.hasOwn(TYPES, item.type))
  const [bytes, most] = TYPES[item.type]
  const at = address(item.address, bytes)
  const fixed = item.type === 'fixed8.8'
  const min = integer(item.min, 0, most - 1)
  let source = -1
  let max
  if (typeof item.max === 'object') {
    // Kept in RAM, in as many bytes as the whole part of the cursor.
    fields(item.max, ['address', 'subtract'])
    source = address(item.max.address, fixed ? 1 : bytes)
    integer(item.max.subtract, 0, most)
    max = (ram) => Math.max(min, read(ram, source, fixed ? 1 : bytes) - item.max.subtract)
  } else {
    integer(item.max, min + 1, most)
    max = () => item.max
  }
  return {
    at,
    bytes,
    source,
    min,
    max,
    place: (pixel) => (pixel - offset) / scale,
    read: (ram) => read(ram, at, fixed ? 1 : bytes),
    // The word to write and its even address.
    write(ram, value) {
      const word = ram[at >> 1]
      const next = bytes === 2 ? (fixed ? value << 8 : value) : at & 1 ? (word & 0xff00) | value : (word & 255) | (value << 8)
      return (((at & 0xfffe) << 16) | next) >>> 0
    },
  }
}

export function compile(profile) {
  fields(profile, ['name', 'mode', 'sha1', 'guard', 'x', 'y', 'display', 'button', 'clickFrames'], ['edges', 'menus'])
  check(typeof profile.sha1 === 'string' && /^[0-9a-f]{40}$/.test(profile.sha1))
  for (const text of [profile.name, profile.mode]) check(typeof text === 'string' && /^[^<>\p{C}]{1,80}$/u.test(text) && text.trim())
  const { display, edges = [], menus = [] } = profile
  fields(display, ['width', 'height', 'offsetX', 'offsetY', 'scaleX', 'scaleY'])
  integer(display.width, 256, 320)
  integer(display.height, 224, 480)
  for (const n of [display.offsetX, display.offsetY]) integer(n, -512, 512)
  for (const n of [display.scaleX, display.scaleY]) integer(n, 1, 16)
  const x = axis(profile.x, display.offsetX, display.scaleX)
  const y = axis(profile.y, display.offsetY, display.scaleY)
  const valid = guard(profile.guard)
  // What decides whether and where to write must not be written to.
  const overlap = (a, at, bytes) => at < a.at + a.bytes && a.at < at + bytes
  check(!overlap(x, y.at, y.bytes))
  for (const a of [x, y]) {
    for (const { at, bytes } of valid.all) check(!overlap(a, at, bytes))
    for (const { source, bytes } of [x, y]) check(source < 0 || !overlap(a, source, bytes))
  }
  check(Array.isArray(edges) && new Set(edges).size === edges.length && edges.every((name) => buttons.indexOf(name) >= 0 && buttons.indexOf(name) < 4))
  check(Array.isArray(menus) && menus.length <= 8 && buttons.includes(profile.button))
  return {
    name: profile.name,
    mode: profile.mode,
    sha1: profile.sha1,
    width: display.width,
    height: display.height,
    guard: valid.holds,
    x,
    y,
    edges,
    menus: menus.map((menu) => {
      fields(menu, ['guard', 'button'])
      check(buttons.includes(menu.button))
      return { guard: guard(menu.guard).holds, button: menu.button }
    }),
    button: profile.button,
    clickFrames: integer(profile.clickFrames, 1, 12),
  }
}

// The whole catalog has to be valid, not just what is asked for.
export function find(catalog, sha1) {
  fields(catalog, ['version', 'profiles'])
  check(catalog.version === 1 && Array.isArray(catalog.profiles))
  const all = catalog.profiles.map(compile)
  if (new Set(all.map((profile) => profile.sha1)).size !== all.length) throw Error('Two pointing profiles for the same cartridge.')
  return all.find((profile) => profile.sha1 === sha1)
}

// Which pixel of a picture of `width` by `height` a pointer is on. In full
// screen there are bars around the picture, which count as beyond its edge.
export function pixel(event, rect, width, height, contained) {
  if (!rect.width || !rect.height) return
  const zoom = contained && Math.min(rect.width / width, rect.height / height)
  const across = contained ? width * zoom : rect.width
  const down = contained ? height * zoom : rect.height
  return {
    x: Math.floor(((event.clientX - rect.left - (rect.width - across) / 2) * width) / across),
    y: Math.floor(((event.clientY - rect.top - (rect.height - down) / 2) * height) / down),
  }
}

// Turns what the pointer does into what a frame needs: buttons of pad 1, and
// writes to work RAM as in recording.js. The cursor is only written after the
// pointer has moved, so that a pad works too while the pointer rests.
export function pointing(profile) {
  const { x, y, clickFrames } = profile
  let aimed // where the pointer is, { x, y, margin } in pixels
  let moved = false
  let clicks = [] // the first is being carried out
  let still = 0 // frames that the cursor has been where it should be
  let place // the menu, or the profile itself where the cursor may be written

  function clear() {
    aimed = undefined
    moved = false
    clicks = []
    still = 0
  }
  const nearest = (a, ram, pixel) => Math.min(a.max(ram), Math.max(a.min, Math.round(a.place(pixel))))
  function put(ram, to) {
    const writes = []
    for (const [a, value] of [[x, to.x], [y, to.y]]) {
      if (a.read(ram) === value) continue
      const write = a.write(ram, value)
      // Two bytes of one word go in one write.
      const twin = writes.findIndex((made) => made >>> 16 === write >>> 16)
      if (twin < 0) writes.push(write)
      else writes[twin] = ((write & ~(a.at & 1 ? 0xff00 : 255)) | (writes[twin] & (a.at & 1 ? 0xff00 : 255))) >>> 0
    }
    still = writes.length ? 0 : still + 1
    return writes
  }
  // A click presses once it is `ready`, for as long as it is held but long
  // enough to be seen, and then lets go long enough for the next to be new.
  function advance(ready) {
    const [click] = clicks
    if (!click.stage && ready) click.stage = 1
    if (click.stage === 1 && click.frames >= clickFrames && !click.held) (click.stage = 2), (click.frames = 0)
    if (click.stage) click.frames++
    if (click.stage === 2 && click.frames >= clickFrames) clicks.shift()
    return click
  }

  return {
    clear,
    // `point` is { x, y } in pixels of the picture, with a `margin` by which
    // the edges begin earlier, or nothing if there is no pointer any more.
    aim(point) {
      if (point) (aimed = { ...point }), (moved = true)
      else if (moved) aimed.last = true // it still goes where it was seen last
      else aimed = undefined
    },
    press(button, id, point) {
      if (clicks.length < MOST_CLICKS) clicks.push({ point, button, id, held: true, stage: 0, frames: 0, waited: 0 })
    },
    release(id) {
      for (const click of clicks) if (click.id === id) click.held = false
    },
    frame(ram, width, height) {
      const mask = (name) => 1 << buttons.indexOf(name)
      if (!aimed && !clicks.length) return { pads: 0, writes: [] }
      const inside = width === profile.width && height === profile.height && profile.guard(ram)
      const now = inside ? profile : profile.menus.find((menu) => menu.guard(ram))
      // Nothing that was begun in one place is finished in another.
      if (now !== place) clicks = clicks.filter((click) => !click.stage)
      place = now
      if (!now) clear()
      if (now !== profile) {
        aimed = undefined
        still = 0
        if (!clicks.length) return { pads: 0, writes: [] }
        const click = advance(true)
        return { pads: click.stage === 1 ? mask(click.button === profile.button ? now.button : click.button) : 0, writes: [] }
      }

      let pads = 0
      if (clicks.length) {
        const to = { x: nearest(x, ram, clicks[0].point.x), y: nearest(y, ram, clicks[0].point.y) }
        const click = advance(still >= clickFrames && x.read(ram) === to.x && y.read(ram) === to.y)
        if (click.stage === 1) pads = mask(click.button)
        // The cursor stays until the game has seen the click. A longer one may drag.
        if (!click.stage || (click.stage === 1 && click.frames <= clickFrames)) {
          moved = !!aimed
          // If the game does not leave the cursor there, there is no click.
          if (!click.stage && ++click.waited > 4 * clickFrames) clicks.shift()
          return { pads, writes: put(ram, to) }
        }
      }
      const rest = () => (still++, { pads, writes: [] })
      if (!aimed) return rest()
      const { margin = 0 } = aimed
      const beyond = {
        Left: x.place(aimed.x - margin) < x.min,
        Right: x.place(aimed.x + margin) > x.max(ram),
        Up: y.place(aimed.y - margin) < y.min,
        Down: y.place(aimed.y + margin) > y.max(ram),
      }
      // Beyond the edges that the profile names, the D-pad scrolls.
      const pushed = aimed.last ? [] : profile.edges.filter((side) => beyond[side])
      for (const side of pushed) pads |= mask(side)
      if (!moved && !pushed.length) return rest()
      moved = false
      const to = { x: nearest(x, ram, aimed.x), y: nearest(y, ram, aimed.y) }
      if (pushed.includes('Left')) to.x = x.min
      if (pushed.includes('Right')) to.x = x.max(ram)
      if (pushed.includes('Up')) to.y = y.min
      if (pushed.includes('Down')) to.y = y.max(ram)
      if (aimed.last) aimed = undefined
      return { pads, writes: put(ram, to) }
    },
  }
}
