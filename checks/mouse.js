// The Sega Mouse, with a generated cartridge that reads it the way Sega's
// documentation has it. No game was tried, docs/m6.md says what follows. The
// test named after the patch fails without it, see checks/compat.js.
import assert from 'node:assert/strict'
import test from 'node:test'
import { bits } from '../lab/pads.js'
import { boot } from '../lab/trace.js'
import { mouseState, mouseWord } from '../web/mouse.js'
import { parse, portWord } from '../web/recording.js'
import { read, session, write } from '../web/session.js'
import { module } from './hand.js'
import { MOUSE_PORTS, mouse, mouser } from './scenes.js'

const [REPORT, SILENT, NO_MOUSE, GAVE_UP] = [0, 1, 2, 3]
const signed = (n) => (n << 16) >> 16

// What the cartridge has made of a port, see scenes.js.
function port(core, index) {
  const ram = new Uint16Array(core.memory.buffer, core.wram() + MOUSE_PORTS[index], 11)
  const [result, id, flags, buttons, x, y, reports, silent, wait, right, down] = Array.from(ram, signed)
  return { result, id, flags, buttons, x, y, reports, silent, wait, right, down }
}
function start(options) {
  const { core } = boot(module, mouser(options))
  for (let i = 0; i < 3; i++) core.run_frame(0, 0)
  return core
}
// Runs until the program has a report of this movement.
function report(core, word) {
  core.run_frame(word, mouse(0, 0))
  let seen = port(core, 0)
  while (seen.result === GAVE_UP) core.run_frame(mouse(0, 0, word & 15), 0), (seen = port(core, 0))
  return seen
}

test('c06-sega-mouse: movement, its sign and the buttons arrive', () => {
  const core = start()
  for (const [x, y] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [5, 3], [-100, 77], [16, -16], [255, 255], [-255, -255], [-128, 128], [240, -15]]) {
    const { result, id, flags, x: right, y: up } = report(core, mouse(x, y))
    assert.deepEqual([result, id, right, up], [REPORT, 3, x, -y || 0])
    assert.equal(flags, (y > 0 ? 2 : 0) | (x < 0 ? 1 : 0))
  }
  for (let buttons = 0; buttons < 16; buttons++) assert.equal(report(core, mouse(0, 0, buttons)).buttons, buttons)
})

test('too much movement for one report sets the overflow bits', () => {
  const core = start()
  for (const [x, y, flags, right, up] of [
    [256, 0, 4, 255, 0],
    [-256, 0, 5, -255, 0],
    [0, 300, 10, 0, -255],
    [0, -300, 8, 0, 255],
    [4095, 4095, 14, 255, -255],
    [-4096, -4096, 13, -255, 255],
  ]) {
    const seen = report(core, mouse(x, y))
    assert.deepEqual([seen.flags, seen.x, seen.y], [flags, right, up])
    const rest = report(core, mouse(0, 0))
    assert.deepEqual([rest.flags, rest.x, rest.y], [0, 0, 0], 'the rest is lost, not late')
  }
})

test('a report that is given up half-way loses no movement', () => {
  const core = start()
  let [x, y, gaveUp] = [0, 0, 0]
  const from = port(core, 1)
  for (let i = 0; i < 64; i++) {
    const [dx, dy] = [(i % 7) - 2, 3 - (i % 5)]
    core.run_frame(mouse(0, 0), mouse(dx, dy))
    x += dx
    y += dy
    if (port(core, 1).result === GAVE_UP) gaveUp++
  }
  while (port(core, 1).result === GAVE_UP) core.run_frame(mouse(0, 0), mouse(0, 0))
  const to = port(core, 1)
  assert.equal(gaveUp, 8)
  assert.deepEqual([to.right - from.right, to.down - from.down], [x, y])
  assert.equal(to.silent, from.silent)
})

test('the mouse takes its time, and TL tells when it is ready', () => {
  const core = start()
  report(core, mouse(1, 1))
  const { wait } = port(core, 0)
  assert.ok(wait > 0 && wait < 10, `${wait}`)
})

test('a pad in the port is no mouse: another ID, and a program that asks anyway runs into its limit', () => {
  const core = start()
  const before = port(core, 1).silent
  core.run_frame(bits('c'), 0)
  assert.equal(port(core, 0).result, NO_MOUSE)
  assert.notEqual(port(core, 0).id, 3)
  assert.equal(port(core, 1).result, SILENT)
  assert.equal(port(core, 1).silent, before + 1)
})

test('mouse and pad share the console, in either port, and can be changed while it runs', () => {
  const core = start()
  const move = mouse(2, 0)
  for (let i = 0; i < 8; i++) core.run_frame(move, 0)
  assert.notEqual(port(core, 0).result, NO_MOUSE)
  assert.equal(port(core, 1).result, SILENT)
  for (let i = 0; i < 8; i++) core.run_frame(0, move)
  assert.equal(port(core, 0).result, NO_MOUSE)
  assert.notEqual(port(core, 1).result, SILENT)
  assert.equal(port(core, 0).right, 160 + 16)
  assert.equal(port(core, 1).right, 16)
  // One that is plugged in again has forgotten what it was told before.
  for (let i = 0; i < 9; i++) core.run_frame(0, 0)
  assert.equal(report(core, mouse(0, 0)).x, 0)
})

// Mice and pads in turn, with a mouse that is always asked.
function script(count) {
  let state = 9
  const next = (n) => (((state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 12) % n)
  return Array.from({ length: count }, (_, i) => [
    i % 200 < 150 ? mouse(next(60) - 30, next(60) - 30, next(16)) : next(4096),
    i % 90 < 60 ? mouse(next(900) - 450, next(900) - 450, next(16)) : next(4096),
  ])
}

test('a state taken in the middle of a report goes on where it was', () => {
  for (const slow of [false, true]) {
    const game = () => {
      const core = new WebAssembly.Instance(module).exports
      const made = session(core)
      made.open(mouser({ slow }), 'ab'.repeat(20), 0)
      return { core, made }
    }
    const [first, second] = [game(), game()]
    const frames = script(260)
    for (const [i, ports] of frames.entries()) {
      first.made.frame(...ports)
      // The other console gets a state every few frames and has to keep up.
      if (i % 7 === 0) second.made.load(first.made.save())
      else second.made.frame(...ports)
      assert.equal(Buffer.compare(second.made.save(), first.made.save()), 0, `frame ${i}`)
    }
    assert.ok(port(first.core, 1).reports > (slow ? 4 : 100))
  }
})

test('rewinding and recordings have the mouse in them', async () => {
  const core = new WebAssembly.Instance(module).exports
  const game = session(core, { paranoid: true })
  game.open(mouser({ slow: true }), 'ab'.repeat(20), 0)
  const states = [game.save().slice()]
  for (const ports of script(240)) game.frame(...ports), states.push(game.save().slice())
  let at = 240
  for (const back of [1, 3, 4, 9, 40, 77]) {
    at -= game.rewind(back)
    assert.equal(Buffer.compare(game.save(), states[at]), 0, `frame ${at}`)
  }
  for (const powerOn of [true, false]) {
    game.record(powerOn)
    for (const ports of script(300)) game.frame(...ports)
    const recording = await read(await write(game.stop('mouse')))
    assert.equal(recording.writes, undefined)
    game.replay(recording)
    while (game.frame(0, 0));
    assert.deepEqual([game.progress.frame, game.progress.checked, game.progress.parted], [300, true, undefined])
    game.stop()
  }
})

test('words for a port are checked and put into one form', () => {
  assert.equal(portWord(0xffff), 0xfff)
  assert.equal(portWord(mouse(-1, -1, 15)), 0xbfffffff)
  assert.equal(portWord(0xffffffff | 0), 0xbfffffff)
  assert.equal(portWord(mouse(-1, 2)), mouse(-1, 2))
  assert.equal(mouseWord(-7, 9, 5), mouse(-7, 9, 5))
  const text = (word) => JSON.stringify({ name: 'x', sha1: 'ab'.repeat(20), region: 1, pads: [[5, word, 0]] })
  parse(text(0xfff))
  parse(text(mouse(3, -4, 2)))
  for (const word of [0x1000, 0xffffffff, 0x7fffffff, -1, 2 ** 32, 1.5, null]) assert.throws(() => parse(text(word)), /damaged/)
})

test('what the browser reports adds up between frames', () => {
  const state = mouseState()
  for (let i = 0; i < 10; i++) state.move(0.25, -0.35)
  assert.equal(state.frame(), mouse(2, -3))
  state.move(0.5, -0.5)
  assert.equal(state.frame(), mouse(1, -1))
  // A click that is over before the frame.
  state.down(2)
  state.up(2)
  assert.equal(state.frame(), mouse(0, 0, 2))
  assert.equal(state.frame(), mouse(0, 0, 0))
  state.move(5000, -5000)
  assert.equal(state.frame(), mouse(4095, -4095))
  assert.equal(state.frame(), mouse(905, -905))
  assert.equal(state.frame(bits('a')), mouse(0, 0, 1))
  assert.equal(state.frame(bits('b')), mouse(0, 0, 2))
  assert.equal(state.frame(bits('c')), mouse(0, 0, 4))
  assert.equal(state.frame(bits('start')), mouse(0, 0, 8))
  assert.equal(state.frame(bits('up+left+x+mode')), mouse(0, 0, 0))
})

test('recordings from before the mouse still load', () => {
  const old = { name: 'x', sha1: 'ab'.repeat(20), region: 1, pads: [[5, 1, 2], [3, 4095, 0]] }
  assert.deepEqual(parse(JSON.stringify(old)).pads, old.pads)
})
