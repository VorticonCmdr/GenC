// The widescreen control in Google Chrome. Start `npm start` first.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { cartridge } from './cartridge.js'
import { testImage, testProfile } from './hand.js'
import { stage } from './scenes.js'

const url = 'http://127.0.0.1:' + Number(process.env.GENC_PORT || 5296) + '/'
const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
const errors = []

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.addInitScript(() => {
    const real = WebAssembly.instantiateStreaming
    WebAssembly.instantiateStreaming = async (...args) => {
      const made = await real.call(WebAssembly, ...args)
      window.core = made.instance.exports
      return made
    }
  })
  const visit = async () => {
    await page.goto(url)
    await page.waitForSelector('#choose:enabled')
  }
  const load = async (name, bytes) => {
    await page.setInputFiles('#file', { name, buffer: Buffer.from(bytes), mimeType: 'application/octet-stream' })
    await page.waitForFunction((name) => document.querySelector('#status').textContent.startsWith(name), name)
    await frames(3)
  }
  const frames = async (n) => {
    const from = await page.evaluate(() => +document.querySelector('#screen').dataset.frame)
    await page.waitForFunction((to) => +document.querySelector('#screen').dataset.frame >= to, from + n, { polling: 20 })
  }
  const look = () => page.evaluate(() => {
    const canvas = document.querySelector('#screen')
    const [inner, outer] = [canvas, canvas.parentElement].map((e) => e.getBoundingClientRect())
    const ctx = document.createElement('canvas').getContext('2d')
    ;[ctx.canvas.width, ctx.canvas.height] = [canvas.width, canvas.height]
    ctx.drawImage(canvas, 0, 0)
    const colours = (x) => new Set(new Uint32Array(ctx.getImageData(x, 0, 56, canvas.height).data.buffer)).size
    const { left, width } = inner
    return {
      width: canvas.width, height: canvas.height, sides: [colours(0), colours(canvas.width - 56)],
      viewport: outer.width / outer.height, aspect: width / inner.height,
      off: left + width / 2 - outer.left - outer.width / 2, page: document.documentElement.scrollWidth,
    }
  })
  const near = (got, want, what) => assert.ok(Math.abs(got - want) < 0.01, `${what}: ${got}, not ${want}`)
  // The console's own picture is 4:3 whatever is beside it.
  const check = async (wide, own) => {
    const seen = await look()
    assert.equal(seen.width, own + (wide ? 112 : 0))
    near(seen.viewport, wide ? 9 / 5 : 4 / 3, 'viewport')
    near((seen.aspect * own) / seen.width, 4 / 3, 'picture')
    assert.ok(Math.abs(seen.off) < 1, `${seen.off} pixels off the middle`)
    assert.ok(seen.page <= 1280)
    return seen
  }

  await visit()
  assert.equal(await page.isDisabled('#wide'), true, 'nothing to widen yet')
  await load('stage.md', stage())
  assert.equal(await page.isChecked('#wide'), false, 'off to begin with')
  await check(false, 320)
  await page.check('#wide')
  await frames(3)
  const seen = await check(true, 320)
  assert.ok(seen.sides.every((colours) => colours > 3), `${seen.sides} colours at the sides`)
  await page.screenshot({ path: 'build/wide.png' })
  await page.uncheck('#wide')
  await frames(3)
  await check(false, 320)
  await page.check('#wide')
  await frames(3)

  // While paused too, and with the margins black.
  await page.keyboard.press('Space')
  await page.waitForSelector('#overlay:visible')
  await page.uncheck('#wide')
  await check(false, 320)
  await page.check('#wide')
  assert.deepEqual((await check(true, 320)).sides, [1, 1])
  await page.keyboard.press('Space')
  await frames(3)
  assert.ok((await check(true, 320)).sides[0] > 3)

  // A recording has the standard picture, and so has its replay.
  await page.keyboard.press('KeyR')
  await page.waitForSelector('#activity:has-text("Recording")')
  assert.equal(await page.isDisabled('#wide'), true)
  await frames(70)
  await check(false, 320)
  await page.keyboard.press('KeyR')
  await frames(3)
  await check(true, 320)
  await page.keyboard.press('KeyP')
  await page.waitForFunction(() => /Replay done/.test(document.querySelector('#activity').textContent))
  assert.match(await page.textContent('#activity'), /All \d+ frames match/)
  await check(false, 320)
  await page.keyboard.press('Space')

  // Kept for this cartridge and not for others. 256 columns, wide as well.
  await load('narrow.md', cartridge())
  assert.equal(await page.isChecked('#wide'), false)
  await check(false, 256)
  await page.check('#wide')
  await frames(3)
  await check(true, 256)
  await page.uncheck('#wide')
  await visit()
  await load('stage.md', stage())
  assert.equal(await page.isChecked('#wide'), true)
  await check(true, 320)
  await load('narrow.md', cartridge())
  assert.equal(await page.isChecked('#wide'), false)
  console.log('PASS widescreen')

  // Direct pointing counts from the edge of the console's picture.
  await page.evaluate((text) => (document.querySelector('#profiles').textContent = text), JSON.stringify({ version: 1, profiles: [testProfile] }))
  await load('aimer.md', testImage)
  await page.check('#wide')
  await page.keyboard.press('Enter', { delay: 150 })
  const word = (at) => page.evaluate((at) => new Uint16Array(core.memory.buffer, core.wram(), 0x8000)[at >> 1], at)
  while ((await word(0x100)) !== 0x1234) await frames(2)
  await page.check('#direct')
  const aim = async (x, y) => {
    const [px, py] = await page.evaluate(([x, y]) => {
      const canvas = document.querySelector('#screen')
      const box = canvas.getBoundingClientRect()
      if (!document.fullscreenElement) return [box.left + ((x + 56.5) * box.width) / canvas.width, box.top + ((y + 0.5) * box.height) / canvas.height]
      const zoom = Math.min(box.width / canvas.width, box.height / canvas.height)
      return [(box.width - canvas.width * zoom) / 2 + (x + 56.5) * zoom, (box.height - canvas.height * zoom) / 2 + (y + 0.5) * zoom]
    }, [x, y])
    await page.mouse.move(px, py)
    await frames(4)
    return [(await word(0x200)) + 4, ((await word(0x212)) >> 8) + 4]
  }
  for (const at of [[4, 4], [100, 50], [160, 112], [300, 210]]) assert.deepEqual(await aim(...at), at)
  // Beside it the pointer counts as beyond the edge.
  const before = await word(0x118)
  await aim(350, 100)
  await frames(20)
  assert.ok((await word(0x118)) - before >= 18, 'scrolled')
  await page.click('#full')
  await page.waitForFunction(() => document.fullscreenElement)
  await frames(3)
  assert.deepEqual(await aim(200, 30), [200, 30])
  await page.evaluate(() => document.exitFullscreen())
  console.log('PASS widescreen with direct pointing')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
