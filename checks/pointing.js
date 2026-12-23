// Direct pointing: the profiles, the engine on a generated cartridge, how it
// goes with recordings, rewind and states, and Lemmings if its ROM is there.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { bits } from '../lab/pads.js'
import { discover, guards } from '../lab/discovery.js'
import { boot, expand, sha1 } from '../lab/trace.js'
import { compile, find, pixel, pointing } from '../web/pointing.js'
import { plain } from '../web/profiles.js'
import { MOST_WRITES, parse } from '../web/recording.js'
import { read, write } from '../web/session.js'
import { byteSwapped, cartridge, interleaved } from './cartridge.js'
import { catalog, hand, lemmings, lemmingsLevel, module, site, testImage, testProfile } from './hand.js'
import { aimer } from './scenes.js'

const profiles = { version: 1, profiles: [testProfile] }
const [START, C, LEFT, RIGHT] = ['start', 'c', 'left', 'right'].map(bits)
const X = 0x200
const Y = 0x212
const CLICKS = 0x110

function game(options, list = profiles) {
  const player = hand(testImage, list, options)
  player.run(5)
  player.run(4, START)
  player.run(6)
  assert.equal(player.word(0x100), 0x1234)
  return player
}
// Where the white cursor of the test cartridge is in the picture.
function seen({ core }) {
  const [width, height, stride] = [core.frame_width(), core.frame_height(), core.frame_stride()]
  const pixels = new Uint32Array(core.memory.buffer, core.framebuffer(), stride * height)
  for (let i = 0; i < pixels.length; i++) if (i % stride < width && pixels[i] === 0xffffffff) return { x: i % stride, y: Math.floor(i / stride) }
}

const change = (edit) => {
  const profile = structuredClone(testProfile)
  edit(profile)
  return profile
}

test('the page has the profiles of the catalog, and all are valid', () => {
  const html = readFileSync(join(site, 'index.html'), 'utf8')
  assert.deepEqual(JSON.parse(html.match(/<script id="profiles" type="application\/json">(.*?)<\/script>/)[1]), catalog)
  assert.equal(find(catalog, '0'.repeat(40)), undefined)
  for (const { sha1 } of catalog.profiles) assert.equal(find(catalog, sha1).sha1, sha1)
})

test('profiles that are incomplete, foreign or contradict themselves are refused', () => {
  compile(testProfile)
  const wrong = [
    (p) => delete p.guard,
    (p) => (p.code = 'x'),
    (p) => (p.guard = []),
    (p) => (p.guard[0].equals = '123'),
    (p) => (p.guard[0].address = '0101'),
    (p) => (p.guard[0].address = '10100'),
    (p) => (p.sha1 = p.sha1.toUpperCase()),
    (p) => (p.name = '<b>'),
    (p) => (p.x.type = 'int16'),
    (p) => (p.x.type = 'constructor'),
    (p) => (p.x.address = '0201'),
    (p) => (p.x.max = 0),
    (p) => (p.y.max = 256),
    (p) => (p.x.min = 1.5),
    (p) => (p.y.address = p.x.address),
    (p) => (p.guard[0].address = p.x.address),
    (p) => (p.x.max = { address: '0212', subtract: 8 }),
    (p) => (p.x.max = { address: '0104' }),
    (p) => (p.display.width = 200),
    (p) => (p.display.scaleX = 0),
    (p) => (p.button = 'Q'),
    (p) => (p.clickFrames = 0),
    (p) => (p.edges = ['Left', 'Left']),
    (p) => (p.edges = ['Start']),
    (p) => (p.menus = [{ button: 'Start' }]),
  ]
  for (const edit of wrong) assert.throws(() => compile(change(edit)), Error, String(edit))
  assert.throws(() => find({ version: 1, profiles: [testProfile, testProfile] }, testProfile.sha1), /Two/)
  assert.throws(() => find({ version: 2, profiles: [] }, testProfile.sha1), /Invalid/)
  assert.throws(() => find({ version: 1, profiles: [testProfile, {}] }, testProfile.sha1), /Invalid/)
})

test('every kind of dump of a cartridge has the identity of the plain one', () => {
  const rom = cartridge()
  const header = new Uint8Array(512)
  const files = [rom, byteSwapped(rom), interleaved(rom), Uint8Array.from([...header, ...rom]), Uint8Array.from([...header, ...byteSwapped(rom)])]
  for (const file of files) {
    const { core } = boot(module, file)
    assert.equal(sha1(plain(core, file.length)), sha1(rom))
  }
})

test('a pointer finds its pixel, also between the bars of a full screen', () => {
  const at = (clientX, clientY, rect, contained) => pixel({ clientX, clientY }, rect, 320, 224, contained)
  const page = { left: 10, top: 20, width: 640, height: 448 }
  assert.deepEqual(at(10, 20, page), { x: 0, y: 0 })
  assert.deepEqual(at(649, 467, page), { x: 319, y: 223 })
  assert.deepEqual(at(330, 244, page), { x: 160, y: 112 })
  const wide = { left: 0, top: 0, width: 1000, height: 448 } // the picture is 640 wide
  assert.deepEqual(at(180, 0, wide, true), { x: 0, y: 0 })
  assert.deepEqual(at(819, 447, wide, true), { x: 319, y: 223 })
  assert.equal(at(100, 0, wide, true).x, -40)
  assert.equal(at(0, 0, { left: 0, top: 0, width: 0, height: 0 }), undefined)
})

test('the cursor is under the pointer in the very next frame', () => {
  const player = game()
  for (const [x, y] of [[4, 4], [160, 100], [161, 100], [316, 220], [90, 33]]) {
    player.aim(x, y)
    player.run(1)
    assert.deepEqual([player.word(X), player.word(Y)], [x - 4, (y - 4) << 8])
    assert.deepEqual(seen(player), { x: x - 4, y: y - 4 })
  }
  player.aim(-50, 500)
  player.run(1)
  assert.deepEqual([player.word(X), player.word(Y)], [0, 216 << 8])
})

test('a resting pointer leaves the cursor to the pad', () => {
  const player = game()
  player.aim(100, 100)
  player.run(1)
  const { written } = player
  player.run(10, RIGHT)
  assert.equal(player.word(X), 96 + 20)
  assert.equal(player.written, written)
  player.aim(100, 100)
  player.run(1)
  assert.equal(player.word(X), 96)
})

test('bytes, words, fractions and limits in RAM are read and written as the profile says', () => {
  const ram = new Uint16Array(0x8000)
  const put = (edit, x, y) => {
    ram.fill(0)
    ram[0x80] = 0x1234
    ram[X >> 1] = 0x5566
    ram[Y >> 1] = 0x7788
    ram[0x104 >> 1] = 320
    const input = pointing(compile(change(edit)))
    input.aim({ x, y })
    const { writes } = input.frame(ram, 320, 224)
    return writes.map((write) => [write >>> 16, write & 0xffff])
  }
  assert.deepEqual(put(() => {}, 104, 14), [[X, 100], [Y, 10 << 8]])
  const bytes = (p) => {
    p.x = { address: '0200', type: 'uint8', min: 0, max: 200 }
    p.y = { address: '0201', type: 'uint8', min: 0, max: 200 }
  }
  assert.deepEqual(put(bytes, 104, 14), [[X, (100 << 8) | 10]])
  assert.deepEqual(put((p) => (bytes(p), (p.y.address = '0213')), 104, 14), [[X, (100 << 8) | 0x66], [Y, 0x770a]])
  const swapped = (p) => {
    bytes(p)
    ;[p.x.address, p.y.address] = ['0201', '0200']
  }
  assert.deepEqual(put(swapped, 104, 14), [[X, (10 << 8) | 100]])
  assert.deepEqual(put((p) => (p.x.max = { address: '0104', subtract: 20 }), 319, 14)[0], [X, 300])
  assert.deepEqual(put((p) => (p.display.scaleX = 2), 104, 14)[0], [X, 50])
})

test('a click waits for the cursor, is seen where it was made, and only once', () => {
  for (let phase = 0; phase < 3; phase++) {
    const player = game()
    player.run(phase)
    player.click(50, 60, 1)
    assert.deepEqual([player.word(CLICKS), player.word(0x112), player.word(0x114)], [1, 46, 56])
    // The mouse is somewhere else before the game has seen the click.
    player.aim(200, 60)
    player.input.press('C', 1, { x: 200, y: 60 })
    player.input.release(1)
    player.aim(10, 10)
    player.run(20)
    assert.deepEqual([player.word(CLICKS), player.word(0x112), player.word(0x114)], [2, 196, 56])
    assert.equal(player.word(X), 6)
  }
})

test('two quick clicks are two, and three wait at most', () => {
  const player = game()
  for (let i = 0; i < 6; i++) {
    player.input.press('C', i, { x: 20 + i, y: 20 })
    player.input.release(i)
  }
  player.run(100)
  assert.equal(player.word(CLICKS), 3)
  assert.equal(player.word(0x112), 18)
})

test('a held click holds the button and drags the cursor', () => {
  const player = game()
  player.aim(50, 50)
  player.input.press('C', 7, { x: 50, y: 50 })
  player.run(40)
  const turns = player.word(0x116)
  assert.ok(turns > 8)
  player.aim(80, 50)
  player.run(1)
  assert.equal(player.word(X), 76)
  player.run(30)
  assert.ok(player.word(0x116) > turns + 8)
  player.input.release(7)
  player.run(9)
  const after = player.word(0x116)
  player.run(30)
  assert.equal(player.word(0x116), after)
  assert.equal(player.word(CLICKS), 1)
})

test('beyond an edge the D-pad scrolls, for a finger a little earlier', () => {
  const player = game()
  player.aim(319, 100)
  player.run(20)
  assert.deepEqual([player.word(X), player.word(0x118)], [312, 20])
  player.aim(0, 100)
  player.run(30)
  assert.deepEqual([player.word(X), player.word(0x118)], [0, 0xfff6]) // 10 more to the left
  player.aim(6, 100)
  player.run(10)
  assert.deepEqual([player.word(X), player.word(0x118)], [2, 0xfff6])
  player.aim(6, 100, 6)
  player.run(10)
  assert.deepEqual([player.word(X), player.word(0x118)], [0, 0xffec])
  player.input.aim()
  player.run(10)
  assert.equal(player.word(0x118), 0xffec)
  // Up and Down are not edges in this profile.
  player.aim(100, 0)
  player.run(10)
  assert.equal(player.word(Y), 0)
})

test('outside the state of the guard nothing is written, and a click is the button of the menu', () => {
  const player = hand(testImage, profiles)
  player.run(5)
  player.aim(100, 100)
  player.run(10)
  assert.equal(player.written, 0)
  assert.equal(player.word(X), 0)
  player.click(100, 100)
  assert.equal(player.word(0x100), 0x1234)
  // The pointer has not moved since, so the cursor is where the game put it.
  assert.deepEqual([player.written, player.word(X), player.word(CLICKS)], [0, 160, 0])
  // Another picture size is another state too.
  const other = pointing(compile(change((p) => (p.display.width = 256))))
  other.aim({ x: 10, y: 10 })
  assert.deepEqual(other.frame(player.ram(), 320, 224), { pads: 0, writes: [] })
  // Without a menu a click is lost.
  const none = pointing(compile(change((p) => delete p.menus)))
  none.press('C', 1, { x: 10, y: 10 })
  const ram = new Uint16Array(0x8000)
  for (let i = 0; i < 20; i++) assert.deepEqual(none.frame(ram, 320, 224), { pads: 0, writes: [] })
  ram[0x80] = 0x1234
  assert.deepEqual(none.frame(ram, 320, 224), { pads: 0, writes: [] })
})

test('a click that the game moves away from is given up', () => {
  const input = pointing(compile(testProfile))
  const ram = new Uint16Array(0x8000)
  ram[0x80] = 0x1234
  input.press('C', 1, { x: 100, y: 100 })
  let pressed = 0
  for (let i = 0; i < 60; i++) {
    ram[X >> 1] = 300 // the game insists
    pressed |= input.frame(ram, 320, 224).pads
  }
  assert.equal(pressed, 0)
  assert.deepEqual(input.frame(ram, 320, 224).writes, [])
})

test('without a profile, or with a pointer that does nothing, frames are as ever', () => {
  const [off, unmatched, idle] = [hand(testImage), hand(testImage, catalog), hand(testImage, profiles)]
  assert.equal(unmatched.input, undefined)
  for (const [count, pad] of [[5, 0], [4, START], [30, RIGHT], [8, C], [20, 0]]) {
    for (const player of [off, unmatched, idle]) player.run(count, pad)
    assert.deepEqual(unmatched.hashes(), off.hashes())
    assert.deepEqual(idle.hashes(), off.hashes())
  }
  assert.equal(idle.written, 0)
})

// Moves, clicks, scrolls and rests, the same every time.
function fidget(player, rounds, seed = 5) {
  let state = seed
  const next = (n) => (((state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 12) % n)
  for (let i = 0; i < rounds; i++) {
    const [x, y] = [next(320), next(224)]
    player.aim(x, y)
    if (!next(3)) player.input.press('C', 1, { x, y })
    player.run(1 + next(9), next(4) ? 0 : RIGHT)
    player.input.release(1)
    player.run(next(9))
  }
}

test('recordings keep what pointing did, and replays repeat it', async () => {
  for (const powerOn of [true, false]) {
    const player = powerOn ? hand(testImage, profiles) : game()
    player.game.record(powerOn)
    if (powerOn) player.run(5), player.run(4, START), player.run(6)
    fidget(player, 60)
    const [memory, clicks] = [player.hashes(), player.word(CLICKS)]
    assert.ok(clicks > 5)
    const made = player.game.stop('pointed')
    assert.ok(made.writes.length > 50)
    const recording = await read(await write(made))
    assert.deepEqual(recording.writes, made.writes)

    const other = hand(testImage)
    other.game.replay(recording)
    while (other.game.frame(0, 0));
    const { frame, total, parted, checked } = other.game.progress
    assert.deepEqual([frame, parted, checked], [total, undefined, true])
    assert.deepEqual(other.hashes(), memory)

    // Without the writes it is another game, and the replay says so.
    other.game.stop()
    other.game.replay({ ...recording, writes: undefined })
    while (other.game.frame(0, 0));
    assert.ok(other.game.progress.parted)
  }
})

test('rewinding goes back over what pointing did', () => {
  const player = game({ paranoid: true })
  const states = new Map()
  const { run } = player
  player.run = (count, pad) => {
    for (let i = 0; i < count; i++) run(1, pad), states.set(player.frames, player.game.save().slice())
  }
  fidget(player, 40)
  let at = player.frames
  const first = at - states.size + 1
  for (const back of [1, 2, 3, 5, 8, 13, 21, 34]) {
    if (at - back < first) break
    at -= player.game.rewind(back)
    assert.deepEqual(Buffer.compare(player.game.save(), states.get(at)), 0, `frame ${at}`)
  }
  // Going on from there works too.
  player.run(20)
})

test('a recording with damaged writes is refused', async () => {
  const player = game()
  player.game.record(true)
  player.run(30)
  const made = player.game.stop('test')
  const text = (writes) => JSON.stringify({ ...made, writes })
  parse(text([[0, 0x200, 1], [0, 0x202, 1], [29, 0xfffe, 0xffff]]))
  const many = (n) => Array.from({ length: n }, () => [3, 0x200, 1])
  parse(text(many(MOST_WRITES)))
  for (const writes of [[[30, 0x200, 1]], [[0, 0x201, 1]], [[0, 0x10000, 1]], [[0, 0x200, 65536]], [[0, 0x200]], [[1, 0x200, 1], [0, 0x200, 1]], {}, 'no', [null], many(MOST_WRITES + 1)])
    assert.throws(() => parse(text(writes)), /damaged/, JSON.stringify(writes))
})

const played = () => ({ image: testImage, region: 0, frames: expand([[5, 0, 0], [4, START, 0], [40, 0, 0]]) })

test('the discovery tool finds the cursor of the generated cartridge', () => {
  const { status, candidate, evidence } = discover(module, played(), { frame: 30 })
  assert.equal(status, 'unverified')
  const { min, max, ...x } = candidate.x
  assert.deepEqual(x, { address: '0200', type: 'uint16' })
  assert.deepEqual([candidate.y.address, candidate.y.type, min, max, candidate.guard, candidate.button], ['0212', 'fixed8.8', null, null, null, null])
  assert.deepEqual(candidate.display, testProfile.display)
  assert.ok(evidence.x.tested >= 2, 'a copy of X was looked at too')
  assert.deepEqual([evidence.x.limits, evidence.y.limits], [[0, 312], [1, 214]])
  assert.equal(discover(module, played(), { frame: 30, profile: testProfile }).evidence.profileMovement, 'repeated')
  for (const edit of [(p) => (p.display.offsetX = 20), (p) => (p.x.address = '0300'), (p) => (p.y.type = 'uint8'), (p) => (p.guard[0].equals = '4321'), (p) => (p.sha1 = '0'.repeat(40))])
    assert.throws(() => discover(module, played(), { frame: 30, profile: change(edit) }), Error, String(edit))
})

test('it says when there is no cursor, or more than one', () => {
  assert.throws(() => discover(module, played(), { frame: 4 }), /No cursor/)
  assert.throws(() => discover(module, { ...played(), image: aimer({ ambiguous: true }) }, { frame: 30 }), /More than one field moves the cursor in X/)
  assert.throws(() => discover(module, played(), { frame: 1000 }), /Choose a frame/)
  assert.throws(() => discover(module, played(), { frame: 30, hold: 2 }), /Hold/)
})

test('it finds words that tell the game from its title', () => {
  const found = guards(module, played(), [[12, 45]], [[1, 7]])
  assert.ok(found.some(({ address, equals }) => address === '0100' && equals === '1234'))
  assert.ok(found.every(({ address }) => address !== '0104'))
})

// Lemmings. Addresses are in docs/m6.md.
const skip = lemmings?.image ? false : 'needs roms/ with Lemmings'
const SKILL = 0xf488
const counts = (player) => Array.from({ length: 8 }, (_, i) => player.byte(0xf48a + i))
// The first lemming that walks on the upper ledge, as it is in the picture.
function walker(player) {
  for (let i = 0; i < player.byte(0xf4e2); i++) {
    const at = 0xe6b4 + 16 * i
    const [x, y, state] = [player.word(at) - player.word(0xf46a) + 8, player.byte(at + 2) + 3, player.byte(at + 7)]
    if (state === 0 && y < 100 && x > 24 && x < 232) return { x, y, at }
  }
}

test('Lemmings: the discovery tool agrees with the profile, in the picture too', { skip }, () => {
  const [profile] = catalog.profiles
  const { candidate, evidence } = discover(module, lemmings, { frame: 1000, profile })
  for (const key of ['x', 'y']) {
    const { address, type, min, max } = profile[key]
    assert.deepEqual([candidate[key].address, candidate[key].type, evidence[key].limits], [address, type, [min, max]])
  }
  assert.deepEqual(candidate.display, profile.display)
  assert.equal(evidence.profileMovement, 'repeated')
  const found = guards(module, lemmings, [[880, 2850], [3135, 5120]], [[1, 870], [2865, 3120]])
  assert.ok(found.some(({ address, equals }) => address === profile.guard[0].address && equals === profile.guard[0].equals))
})

test('Lemmings: the cursor goes where the pointer is, all over the picture', { skip }, () => {
  const player = lemmingsLevel()
  for (let y = 8; y < 200; y += 13)
    for (let x = 8; x < 248; x += 17) {
      player.aim(x, y)
      player.run(1)
      assert.deepEqual([player.word(0xf46c), player.word(0xf46e)], [x - 8, y - 8])
      // The program has put it into the sprite table in that frame.
      assert.deepEqual([player.word(0xfb86), player.word(0xfb80)], [x + 120, y + 120])
      player.run(2)
      assert.deepEqual([player.word(0xf46c), player.word(0xf46e)], [x - 8, y - 8])
    }
})

test('Lemmings: the panel works by clicks', { skip }, () => {
  const player = lemmingsLevel()
  const icon = (n, held) => player.click(16 + 16 * n, 192, held)
  for (const n of [3, 0, 7, 5, 1, 2, 4, 6]) {
    icon(2 + n)
    assert.equal(player.byte(SKILL), n)
  }
  const rate = player.byte(0xf4e6)
  icon(1, 60)
  const faster = player.byte(0xf4e6)
  assert.ok(faster > rate + 5, `${rate} to ${faster}`)
  icon(0, 60)
  assert.ok(player.byte(0xf4e6) < faster - 5)
  icon(10)
  assert.equal(player.byte(0xf4d9), 255)
  icon(10)
  assert.equal(player.byte(0xf4d9), 0)
})

test('Lemmings: two quick clicks on the cloud blow all up', { skip }, () => {
  const player = lemmingsLevel()
  player.run(300)
  assert.ok(player.byte(0xf4e2) > 0)
  for (let i = 0; i < 2; i++) {
    player.input.press('C', i, { x: 16 + 16 * 11, y: 192 })
    player.run(5)
    player.input.release(i)
    player.run(8)
  }
  let frames = 0
  while (player.word(0xf9dc) === 0x29ba && frames < 1500) player.run(1), frames++
  assert.ok(frames < 1500, 'the level is over')
})

test('Lemmings: the level scrolls beyond the left and right edge', { skip }, () => {
  const player = lemmingsLevel()
  const from = player.word(0xf46a)
  player.aim(252, 100)
  player.run(60)
  const right = player.word(0xf46a)
  assert.ok(right > from + 60, `${from} to ${right}`)
  player.aim(3, 100)
  player.run(60)
  const left = player.word(0xf46a)
  assert.ok(left < right - 60, `${right} to ${left}`)
  player.aim(128, 100)
  player.run(60)
  assert.equal(player.word(0xf46a), left)
})

test('Lemmings: from power-on to the second level by clicks alone, and the recording of it', { skip }, async () => {
  const player = hand(lemmings.image, catalog)
  player.game.record(true)
  const until = (done, limit = 9000) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < limit, 'took too long')
      player.run(1)
    }
  }
  const level = () => player.word(0xf9dc) === 0x29ba
  const enter = () => {
    for (let i = 0; !level(); i++) {
      assert.ok(i < 20)
      player.run(100)
      player.click(100, 100)
    }
  }
  enter()
  player.click(16 + 16 * 9, 192)
  assert.equal(player.byte(SKILL), 7)
  until(() => walker(player)?.x > 150)
  const before = counts(player)
  const { x, y, at } = walker(player)
  player.click(x, y)
  // One digger less, and that very lemming digs.
  assert.deepEqual(counts(player), before.with(7, before[7] - 1))
  assert.notEqual(player.byte(at + 7), 0)
  until(() => !level())
  player.run(100)
  enter()
  player.run(60)
  assert.equal(player.byte(0xf48b), 10, 'ten floaters, so this is Fun 2')
  const hashes = player.hashes()
  const made = player.game.stop('lemmings')
  assert.ok(made.writes.length > 4)
  assert.ok(made.pads.every(([, pad1, pad2]) => (pad1 & ~(C | START)) === 0 && pad2 === 0))

  const other = hand(lemmings.image)
  other.game.replay(await read(await write(made)))
  while (other.game.frame(0, 0));
  assert.equal(other.game.progress.parted, undefined)
  assert.equal(other.game.progress.frame, player.frames)
  assert.deepEqual(other.hashes(), hashes)
})

test('Lemmings: no writes in menus, the demo or a game for two', { skip }, () => {
  const player = hand(lemmings.image, catalog)
  let demo = 0
  const { input } = player
  for (let i = 0; i < 10000 && demo < 100; i++) {
    input.aim({ x: 50 + (i % 100), y: 50 })
    player.run(1)
    if (player.byte(0xfe00) === 255 && player.word(0xf9dc) === 0x29ba) demo++
  }
  assert.equal(demo, 100, 'the demo came')
  player.click(100, 100)
  for (let i = 0; i < 300 && player.word(0xf9dc) === 0x29ba; i++) player.run(1)
  assert.equal(player.word(0xf9dc), 0x1732, 'a click ends it')
  assert.equal(player.written, 0)
  const level = lemmingsLevel()
  level.ram()[0xf4d2 >> 1] |= 255
  level.aim(100, 100)
  const { written } = level
  level.run(1)
  assert.equal(level.written, written)
})

test('Lemmings: its recording is the same with the profile as without', { skip }, () => {
  const players = [hand(lemmings.image), hand(lemmings.image, catalog)]
  for (const [i, [pad1, pad2]] of lemmings.frames.slice(0, 1500).entries()) {
    for (const player of players) player.run(1, pad1, pad2)
    if (i % 50 === 0) assert.deepEqual(players[1].hashes(), players[0].hashes())
  }
  assert.equal(players[1].written, 0)
})
