// Drives the built site in Google Chrome. Start `npm start` first.
// GENC_ROM may name a private cartridge for a ten second play test.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { chromium } from 'playwright'
import { cartridge } from './cartridge.js'
import { saves } from './browser-saves.js'

const url = 'http://127.0.0.1:' + Number(process.env.GENC_PORT || 5296) + '/'
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required'],
})
const errors = []
const file = (name, buffer) => ({ name, buffer: Buffer.from(buffer), mimeType: 'application/octet-stream' })

// One deflated entry, enough for the page's archive reader.
function zipped(name, data) {
  const label = Buffer.from(name)
  const body = deflateRawSync(data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(label.length, 26)
  const entry = Buffer.alloc(46)
  entry.writeUInt32LE(0x02014b50, 0)
  entry.writeUInt16LE(8, 10)
  entry.writeUInt32LE(body.length, 20)
  entry.writeUInt32LE(data.length, 24)
  entry.writeUInt16LE(label.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(46 + label.length, 12)
  end.writeUInt32LE(30 + label.length + body.length, 16)
  return Buffer.concat([local, label, body, entry, label, end])
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  page.on('request', (request) => {
    if (!request.url().startsWith(url) || request.method() !== 'GET')
      errors.push('Unexpected request ' + request.url())
  })
  await page.goto(url)
  await page.waitForSelector('#choose:enabled')
  await page.screenshot({ path: 'build/welcome.png' })

  const data = (key) => page.evaluate((k) => Number(document.querySelector('#screen').dataset[k] ?? 0), key)
  const status = () => page.textContent('#status')
  const colour = (rgb) =>
    page.waitForFunction((want) => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(document.querySelector('#screen'), 0, 0)
      return ctx.getImageData(10, 10, 1, 1).data.slice(0, 3).join() === want
    }, rgb.join())

  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#choose')])
  await chooser.setFiles(file('test.md', cartridge()))
  await page.waitForSelector('#welcome', { state: 'hidden' })
  assert.match(await status(), /test\.md · Americas · NTSC/)
  await colour([255, 0, 0])
  const size = () => page.evaluate(() => [document.querySelector('#screen').width, document.querySelector('#screen').height])
  assert.deepEqual(await size(), [256, 224])

  await page.keyboard.down('KeyX')
  await colour([0, 255, 0])
  await page.keyboard.up('KeyX')
  await colour([255, 0, 0])

  // Sound is paced by the audio clock: one second of play consumes about 48,000 frames.
  await page.waitForFunction(() => Number(document.querySelector('#screen').dataset.audio) > 0)
  const [audio0, frame0, time0] = [await data('audio'), await data('frame'), Date.now()]
  await page.waitForTimeout(2000)
  const seconds = (Date.now() - time0) / 1000
  const rate = ((await data('audio')) - audio0) / seconds
  const fps = ((await data('frame')) - frame0) / seconds
  assert.ok(Math.abs(rate - 48000) < 2500, `audio ran at ${rate.toFixed(0)} frames a second`)
  assert.ok(Math.abs(fps - 59.94) < 3, `video ran at ${fps.toFixed(2)} frames a second`)
  const underruns = await data('underruns')

  await page.keyboard.press('Space')
  await page.waitForSelector('#overlay:visible')
  const held = await data('frame')
  await page.waitForTimeout(300)
  assert.equal(await data('frame'), held)
  await page.keyboard.press('Space')
  await page.waitForFunction((n) => Number(document.querySelector('#screen').dataset.frame) > n, held)

  await page.setInputFiles('#file', file('europe.zip', zipped('Europe.md', cartridge('E'))))
  await page.waitForFunction(() => /Europe\.md · Europe · PAL/.test(document.querySelector('#status').textContent))
  await colour([255, 0, 0])

  await page.setInputFiles('#file', file('empty.md', new Uint8Array(64)))
  await page.waitForSelector('#status.error')
  await colour([255, 0, 0])
  console.log(`test cartridge: ${fps.toFixed(2)} fps, audio ${rate.toFixed(0)} Hz, ${underruns} underruns`)

  await saves(page, { file, status, colour, data })

  if (process.env.GENC_ROM) {
    const name = basename(process.env.GENC_ROM)
    await page.setInputFiles('#file', file(name, readFileSync(process.env.GENC_ROM)))
    await page.waitForFunction(() => !document.querySelector('#status').classList.contains('error'))
    // Let the audio queue restart before taking the baseline.
    await page.waitForTimeout(1000)
    const [a0, f0, u0, t0] = [await data('audio'), await data('frame'), await data('underruns'), Date.now()]
    // Games fade through black between screens, so keep the busiest sample.
    const colours = () =>
      page.evaluate(() => {
        const ctx = document.createElement('canvas').getContext('2d')
        const source = document.querySelector('#screen')
        ctx.canvas.width = source.width
        ctx.canvas.height = source.height
        ctx.drawImage(source, 0, 0)
        const pixels = ctx.getImageData(0, 0, source.width, source.height).data
        const seen = new Set()
        for (let i = 0; i < pixels.length; i += 4) seen.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2])
        return seen.size
      })
    let peak = 0
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(900)
      if (i % 2) await page.keyboard.press('Enter', { delay: 120 })
      const seen = await colours()
      if (seen > peak) await page.screenshot({ path: 'build/rom.png' })
      peak = Math.max(peak, seen)
    }
    const span = (Date.now() - t0) / 1000
    console.log(
      `${name}: ${(((await data('frame')) - f0) / span).toFixed(2)} fps, audio ` +
        `${(((await data('audio')) - a0) / span).toFixed(0)} Hz, ${(await data('underruns')) - u0} underruns, ` +
        `up to ${peak} colours on screen, status "${await status()}"`,
    )
    assert.ok(peak > 8, 'the cartridge drew a picture')
  }
  assert.deepEqual(errors, [])
  console.log('browser checks passed')
} finally {
  await browser.close()
}
