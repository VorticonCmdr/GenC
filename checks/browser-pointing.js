// Direct pointing and the Sega Mouse in Google Chrome, with real pointer and
// touch events. Start `npm start` first. The generated cartridges need no ROM.
// Lemmings is played too if GENC_ROM names its file.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { sha1 } from '../lab/trace.js'
import { catalog, testImage, testProfile } from './hand.js'
import { MOUSE_PORTS, mouser } from './scenes.js'

const url = 'http://127.0.0.1:' + Number(process.env.GENC_PORT || 5296) + '/'
const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
const errors = []
const file = (name, bytes) => ({ name, buffer: Buffer.from(bytes), mimeType: 'application/octet-stream' })

async function open(options, name, bytes) {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  // The page keeps the module to itself. This is how a test looks into it.
  await page.addInitScript(() => {
    const real = WebAssembly.instantiateStreaming
    WebAssembly.instantiateStreaming = async (...args) => {
      const made = await real.call(WebAssembly, ...args)
      window.core = made.instance.exports
      return made
    }
  })
  await page.goto(url)
  await page.waitForSelector('#choose:enabled')
  const self = {
    page,
    context,
    async load(name, bytes) {
      await page.setInputFiles('#file', file(name, bytes))
      await page.waitForFunction((name) => document.querySelector('#status').textContent.startsWith(name), name)
    },
    words: (...list) => page.evaluate((list) => list.map((at) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)[(at & 0xffff) >> 1]), list),
    until: (at, value) => page.waitForFunction(([at, value]) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)[(at & 0xffff) >> 1] === value, [at, value], { polling: 30 }),
    async frames(n) {
      const now = () => page.evaluate(() => +document.querySelector('#screen').dataset.frame)
      const from = await now()
      await page.waitForFunction((to) => +document.querySelector('#screen').dataset.frame >= to, from + n, { polling: 20 })
    },
    // Where the middle of a pixel of the picture is on the page.
    async at(x, y) {
      const [box, width, height] = await page.evaluate(() => {
        const canvas = document.querySelector('#screen')
        const { left, top, width, height } = canvas.getBoundingClientRect()
        return [{ left, top, width, height }, canvas.width, canvas.height]
      })
      return [box.left + ((x + 0.5) * box.width) / width, box.top + ((y + 0.5) * box.height) / height]
    },
  }
  await self.load(name, bytes)
  return self
}
const profiles = { version: 1, profiles: [testProfile] }
// The catalog is read when a cartridge is opened.
const teach = async (player) => {
  await player.page.evaluate((text) => (document.querySelector('#profiles').textContent = text), JSON.stringify(profiles))
  await player.load('aimer.md', testImage)
  await player.page.waitForSelector('#directRow', { state: 'visible' })
}
const near = (got, want, most, what) => got.forEach((n, i) => assert.ok(Math.abs(n - want[i]) <= most, `${what}: ${got} is not ${want}`))
// Fingers by the protocol of the browser, as Playwright itself only taps.
async function fingers(player) {
  const cdp = await player.context.newCDPSession(player.page)
  const send = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
  return { down: (at) => send('touchStart', at), move: (at) => send('touchMove', at), up: () => send('touchEnd'), send }
}

const GAME = 0x100
const [X, Y, CLICKS, SCROLLED] = [0x200, 0x212, 0x110, 0x118]
const cursor = async (player) => {
  const [x, y] = await player.words(X, Y)
  return [x + 4, (y >> 8) + 4]
}

try {
  // ---- A mouse, on the generated cartridge
  {
    const player = await open({ viewport: { width: 1280, height: 900 } }, 'aimer.md', testImage)
    const { page } = player
    assert.equal(await page.isVisible('#directRow'), false, 'there is no profile for it')
    assert.equal(await page.isVisible('#touchpad'), false)
    await teach(player)
    await page.keyboard.press('Enter', { delay: 150 })
    await player.until(GAME, 0x1234)
    await player.frames(4)
    // Switched off, the pointer does nothing.
    const rest = await cursor(player)
    assert.equal(await page.isChecked('#direct'), false)
    await page.mouse.move(...(await player.at(40, 40)))
    await page.mouse.click(...(await player.at(60, 60)))
    await player.frames(20)
    assert.deepEqual([await cursor(player), await player.words(CLICKS)], [rest, [0]])

    await page.check('#direct')
    for (const [x, y] of [[4, 4], [100, 50], [101, 51], [300, 210], [160, 112]]) {
      await page.mouse.move(...(await player.at(x, y)))
      await player.frames(3)
      assert.deepEqual(await cursor(player), [x, y])
    }
    await page.mouse.click(...(await player.at(77, 88)))
    await player.frames(30)
    assert.deepEqual(await player.words(CLICKS, 0x112, 0x114), [1, 73, 84])
    // The right button does nothing until it is given something to do.
    await page.mouse.click(...(await player.at(90, 90)), { button: 'right' })
    await player.frames(30)
    assert.deepEqual(await player.words(CLICKS), [1])
    await page.click('#controlsButton')
    await page.selectOption('#bindings select[name=right]', 'C')
    await page.screenshot({ path: 'build/controls.png' })
    await page.click('#closeControls')
    await page.waitForSelector('#overlay', { state: 'hidden' })
    await page.mouse.click(...(await player.at(90, 90)), { button: 'right' })
    await player.frames(30)
    assert.deepEqual(await player.words(CLICKS, 0x112), [2, 86])
    // The keyboard is not lost to the checkbox, and moves the resting cursor.
    await page.keyboard.press('ArrowRight', { delay: 100 })
    await player.frames(4)
    assert.ok((await cursor(player))[0] > 90)
    // Beyond the edge.
    await page.mouse.move(...(await player.at(319, 100)))
    await player.frames(20)
    const [scrolled] = await player.words(SCROLLED)
    assert.ok(scrolled >= 18, `${scrolled}`)
    await page.mouse.move(5, 5)
    await player.frames(5)
    const [stopped] = await player.words(SCROLLED)
    await player.frames(20)
    assert.deepEqual(await player.words(SCROLLED), [stopped], 'no pointer, no scrolling')
    // In full screen, with bars at the sides.
    await page.click('#full')
    await page.waitForFunction(() => document.fullscreenElement)
    const [box, size] = await page.evaluate(() => {
      const { width, height } = document.querySelector('#screen').getBoundingClientRect()
      return [{ width, height }, [320, 224]]
    })
    const zoom = Math.min(box.width / size[0], box.height / size[1])
    await page.mouse.move((box.width - size[0] * zoom) / 2 + 200.5 * zoom, (box.height - size[1] * zoom) / 2 + 30.5 * zoom)
    await player.frames(4)
    assert.deepEqual(await cursor(player), [200, 30])
    await page.evaluate(() => document.exitFullscreen())
    await page.waitForFunction(() => !document.fullscreenElement)

    // A recording has the pointer in it.
    await page.keyboard.press('KeyR')
    await page.waitForSelector('#activity:has-text("Recording")')
    for (const [x, y] of [[30, 30], [200, 100], [250, 40]]) {
      await page.mouse.click(...(await player.at(x, y)))
      await player.frames(25)
    }
    const played = await cursor(player)
    await page.keyboard.press('KeyR')
    await page.keyboard.press('KeyP')
    await page.waitForFunction(() => /matches|match the recording/.test(document.querySelector('#activity').textContent))
    await page.mouse.move(...(await player.at(10, 10)))
    await page.waitForFunction(() => /Replay done/.test(document.querySelector('#activity').textContent))
    assert.match(await page.textContent('#activity'), /All \d+ frames match/)
    assert.deepEqual(await cursor(player), played)
    await page.keyboard.press('Space')
    // Off again with the next cartridge, but the right button is remembered.
    await player.load('aimer.md', testImage)
    await page.waitForSelector('#directRow', { state: 'visible' })
    assert.equal(await page.isChecked('#direct'), false)
    assert.equal(await page.inputValue('#bindings select[name=right]'), 'C')
    await player.context.close()
    console.log('PASS direct pointing by mouse')
  }

  // ---- A finger, on a page as wide as a phone
  const phone = { viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }
  {
    const player = await open(phone, 'aimer.md', testImage)
    const { page } = player
    const finger = await fingers(player)
    await teach(player)
    assert.equal(await page.isVisible('#touchpad'), true)
    await page.tap('#touchpad button[data-bit="10"]')
    await player.until(GAME, 0x1234)
    await page.tap('#direct')
    await page.tap('#screen', { position: { x: 100, y: 100 } })
    await player.frames(30)
    assert.deepEqual(await player.words(CLICKS), [1])
    // A finger that moves aims, and is no tap.
    await finger.down(await player.at(50, 60))
    for (let i = 1; i <= 8; i++) await finger.move(await player.at(50 + 20 * i, 60 + 10 * i))
    await player.frames(4)
    near(await cursor(player), [210, 140], 1, 'finger')
    // Meanwhile another one presses C on the pad.
    const c = await page.locator('#touchpad button[data-bit="6"]').boundingBox()
    await finger.send('touchStart', await player.at(210, 140), [c.x + 20, c.y + 20])
    await player.frames(12)
    assert.deepEqual(await player.words(CLICKS), [2])
    await finger.up()
    await player.frames(12)
    assert.deepEqual(await player.words(CLICKS), [2])
    near(await cursor(player), [210, 140], 1, 'finger that is gone')
    // The cross moves it as well.
    const cross = await page.locator('.cross').boundingBox()
    await finger.down([cross.x + cross.width * 0.85, cross.y + cross.height / 2])
    await player.frames(10)
    await finger.up()
    assert.ok((await cursor(player))[0] > 220)
    assert.equal(await page.evaluate(() => scrollY), 0, 'the page has not moved')
    await page.screenshot({ path: 'build/touch.png' })
    await player.context.close()
    console.log('PASS direct pointing by touch')
  }

  // ---- The Sega Mouse
  {
    const player = await open({ viewport: { width: 1280, height: 900 } }, 'mouser.md', mouser())
    const { page } = player
    const seen = async (index) => {
      const words = await player.words(...Array.from({ length: 11 }, (_, i) => MOUSE_PORTS[index] + 2 * i))
      const [result, id, , buttons, , , , , , right, down] = words.map((n) => (n << 16) >> 16)
      return { result, id, buttons, right, down }
    }
    await player.frames(10)
    assert.equal((await seen(0)).result, 2, 'a pad to begin with')
    assert.equal(await page.isVisible('#lock'), false)
    await page.click('#controlsButton')
    await page.selectOption('#port1', 'mouse')
    await page.click('#closeControls')
    await page.waitForSelector('#overlay', { state: 'hidden' })
    await player.frames(10)
    assert.equal((await seen(0)).id, 3)
    await page.mouse.move(...(await player.at(100, 100)))
    await player.frames(12)
    const from = await seen(0)
    await page.mouse.move(...(await player.at(150, 80)), { steps: 5 })
    await player.frames(12)
    let to = await seen(0)
    near([to.right - from.right, to.down - from.down], [50, -20], 1, 'movement')
    for (const [button, bit] of [['left', 1], ['right', 2], ['middle', 4]]) {
      await page.mouse.down({ button })
      await player.frames(12)
      assert.equal((await seen(0)).buttons, bit, button)
      await page.mouse.up({ button })
      await player.frames(12)
      assert.equal((await seen(0)).buttons, 0)
    }
    await page.keyboard.down('Enter')
    await player.frames(12)
    assert.equal((await seen(0)).buttons, 8, 'Start of the pad')
    await page.keyboard.up('Enter')
    // Captured, it goes on where the page ends.
    await page.click('#lock')
    await page.waitForFunction(() => document.pointerLockElement?.id === 'screen')
    const [x, y] = await player.at(150, 80)
    await page.mouse.move(x, y)
    await player.frames(12)
    const start = await seen(0)
    const [toX, toY] = await player.at(110, 100)
    await page.mouse.move(toX, toY, { steps: 4 })
    await player.frames(12)
    to = await seen(0)
    near([to.right - start.right, to.down - start.down], [-40, 20], 1, 'captured movement')
    await page.evaluate(() => document.exitPointerLock())
    // Kept for this cartridge, and only for this one.
    await player.load('other.md', testImage)
    assert.equal(await page.inputValue('#port1'), 'pad')
    await player.load('mouser.md', mouser())
    assert.equal(await page.inputValue('#port1'), 'mouse')
    await page.screenshot({ path: 'build/mouse.png' })
    await player.context.close()
    console.log('PASS Sega Mouse')
  }

  // ---- Lemmings
  const rom = process.env.GENC_ROM && new Uint8Array(readFileSync(process.env.GENC_ROM))
  if (!rom || !catalog.profiles.some((profile) => profile.sha1 === sha1(rom))) console.log('SKIP Lemmings: GENC_ROM is not a cartridge with a profile')
  else
    for (const touch of [false, true]) {
      const player = await open(touch ? phone : { viewport: { width: 1280, height: 900 } }, 'lemmings.md', rom)
      const { page } = player
      const shot = (name) => page.screenshot({ path: `build/shots/pointing-${touch ? 'touch' : 'mouse'}-${name}.png` })
      const finger = await fingers(player)
      const click = async (x, y) => {
        const at = await player.at(x, y)
        if (touch) await page.touchscreen.tap(...at)
        else await page.mouse.click(...at)
        await player.frames(26)
      }
      const aim = async (x, y) => {
        const at = await player.at(x, y)
        if (touch) await finger.move(at)
        else await page.mouse.move(...at)
      }
      const state = async () => {
        const [level, x, y, scroll, skill, last, rate, out] = await player.words(0xf9dc, 0xf46c, 0xf46e, 0xf46a, 0xf488, 0xf490, 0xf4e6, 0xf4e2)
        return { level: level === 0x29ba, x: x + 8, y: y + 8, scroll, skill: skill >> 8, diggers: last & 255, rate: rate >> 8, out: out >> 8 }
      }
      await page.waitForSelector('#directRow', { state: 'visible' })
      if (touch) await page.tap('#direct')
      else await page.check('#direct')
      for (let i = 0; !(await state()).level; i++) {
        assert.ok(i < 30, 'no level')
        await player.frames(60)
        await click(100, 100)
      }
      await player.frames(60)
      if (touch) await finger.down(await player.at(128, 100))
      for (const [x, y] of [[20, 20], [128, 100], [230, 150], [60, 190], [150, 60]]) {
        await aim(x, y)
        await player.frames(4)
        const { x: gotX, y: gotY } = await state()
        near([gotX, gotY], [x, y], 1, 'cursor')
      }
      await shot('aim') // the cross is at 150, 60
      const { scroll } = await state()
      await aim(252, 100)
      await player.frames(60)
      const right = (await state()).scroll
      assert.ok(right > scroll + 40, `${scroll} to ${right}`)
      await aim(4, 100)
      // Back to where the level began, so that the hatch is in view.
      await page.waitForFunction((want) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)[0xf46a >> 1] <= want, scroll, { polling: 20 })
      await aim(128, 100)
      if (touch) await finger.up()
      await click(16 + 16 * 9, 192)
      assert.deepEqual([(await state()).skill, (await state()).diggers], [7, 10])
      // The next lemming that walks on the ledge, a little ahead of where it is.
      let dug = false
      for (let i = 0; i < 40 && !dug; i++) {
        const found = await page.evaluate(() => {
          const ram = new Uint16Array(core.memory.buffer, core.wram(), 0x8000)
          const byte = (at) => (ram[at >> 1] >> (at & 1 ? 0 : 8)) & 255
          for (let n = 0; n < byte(0xf4e2); n++) {
            const at = 0xe6b4 + 16 * n
            const [x, y] = [ram[at >> 1] - ram[0xf46a >> 1] + 8, byte(at + 2) + 3]
            if (byte(at + 7) === 0 && y < 100 && x > 60 && x < 180) return [x, y]
          }
        })
        if (found) await click(...found)
        else await player.frames(10)
        dug = (await state()).diggers === 9
      }
      assert.ok(dug, 'a lemming digs')
      await shot('dig')
      await player.context.close()
      console.log(`PASS Lemmings by ${touch ? 'touch' : 'mouse'}`)
    }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
