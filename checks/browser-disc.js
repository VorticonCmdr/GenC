// Plays the generated Mega CD disc of checks/discs.js in Google Chrome, opened
// as files like one's own. Start `npm start` first. See checks/browser.js.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { cartridge } from './cartridge.js'
import { CHIP, LEFT, RIGHT, discFiles, testDisc } from './discs.js'

const url = 'http://127.0.0.1:' + Number(process.env.GENC_PORT || 5296) + '/'
const folder = fileURLToPath(new URL('../build/disc', import.meta.url))
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required'],
})
const errors = []
const upload = (parts) => Object.entries(parts).map(([name, data]) => ({ name, buffer: Buffer.from(data), mimeType: 'application/octet-stream' }))
const disc = (kind, options, name) => upload(discFiles(testDisc(options), kind, name))
const count = (n) => [0, 255, [0, 34, 68, 102, 153, 187][n]]

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  page.on('request', (request) => {
    if (!/^(blob:)?http:\/\/127/.test(request.url()) || request.method() !== 'GET') errors.push('Unexpected request ' + request.url())
  })
  // Listens to what goes to the speakers.
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (to, ...rest) {
      if (to instanceof AudioDestinationNode) {
        const splitter = this.context.createChannelSplitter(2)
        connect.call(this, splitter)
        window.ears = [0, 1].map((side) => {
          const analyser = this.context.createAnalyser()
          Object.assign(analyser, { fftSize: 32768, smoothingTimeConstant: 0 })
          connect.call(splitter, analyser, side)
          return analyser
        })
      }
      return connect.call(this, to, ...rest)
    }
  })
  await page.goto(url)
  await page.waitForSelector('#choose:enabled')

  const data = (key) => page.evaluate((k) => Number(document.querySelector('#screen').dataset[k] ?? 0), key)
  const status = () => page.textContent('#status')
  const says = (text) => page.waitForFunction((t) => document.querySelector('#status').textContent.includes(t), text)
  const colour = (rgb) =>
    page.waitForFunction((want) => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(document.querySelector('#screen'), 0, 0)
      return ctx.getImageData(10, 10, 1, 1).data.slice(0, 3).join() === want
    }, rgb.join())
  const picture = () =>
    page.evaluate(() => {
      const ctx = Object.assign(document.createElement('canvas'), { width: 320, height: 224 }).getContext('2d')
      ctx.drawImage(document.querySelector('#screen'), 0, 0)
      return [...new Uint32Array(ctx.getImageData(128, 80, 64, 64).data.buffer)]
    })
  const run = async (frames) => {
    const now = await data('frame')
    await page.waitForFunction((n) => Number(document.querySelector('#screen').dataset.frame) >= n, now + frames)
  }
  const tap = async (key) => {
    await page.keyboard.down(key)
    await run(5)
    await page.keyboard.up(key)
    await run(5)
  }
  // The loudest frequency on each side, once it has filled the analyser.
  const hears = async () => {
    await page.waitForTimeout(900)
    return page.evaluate(() =>
      window.ears.map((analyser) => {
        const bins = new Float32Array(analyser.frequencyBinCount)
        analyser.getFloatFrequencyData(bins)
        let best = 20
        for (let i = best; i < bins.length; i++) if (bins[i] > bins[best]) best = i
        return { frequency: (best * analyser.context.sampleRate) / analyser.fftSize, level: bins[best] }
      }),
    )
  }
  const near = (heard, wanted) => assert.ok(heard.level > -50 && Math.abs(heard.frequency - wanted) < 2, `${JSON.stringify(heard)}, not ${wanted}`)

  // A cue sheet alone says what else it needs, and the rest can come later.
  const files = disc('bins')
  await page.setInputFiles('#file', files.slice(0, 2))
  await page.waitForSelector('#status.error')
  assert.match(await status(), /Missing: "test \(Track 2\)\.bin", "test \(Track 3\)\.bin"\. Choose the cue sheet and all/)
  await page.setInputFiles('#file', files.slice(2))
  await says('test.cue · Mega CD · Americas · NTSC')
  await colour(count(0))

  // The way of a user: one BIN, through the file dialog.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')])
  assert.ok(chooser.isMultiple())
  await chooser.setFiles(disc('bin'))
  await colour(count(0))
  await says('test.cue · Mega CD · Americas · NTSC · 320×224')
  await run(60)
  const before = await picture()
  assert.equal(new Set(before).size, 4)
  await run(10)
  assert.notDeepEqual(await picture(), before)
  await page.screenshot({ path: 'build/disc.png' })

  await tap('KeyZ')
  const [left, right] = await hears()
  near(left, LEFT)
  near(right, RIGHT)
  const [audio0, frame0, under0, time0] = [await data('audio'), await data('frame'), await data('underruns'), Date.now()]
  await page.waitForTimeout(3000)
  const seconds = (Date.now() - time0) / 1000
  const rate = ((await data('audio')) - audio0) / seconds
  const fps = ((await data('frame')) - frame0) / seconds
  assert.ok(Math.abs(rate - 48000) < 2500, `audio ran at ${rate.toFixed(0)} frames a second`)
  assert.ok(Math.abs(fps - 59.94) < 3, `video ran at ${fps.toFixed(2)} frames a second`)
  const quiet = (await data('underruns')) - under0
  await tap('KeyZ')
  await tap('KeyC')
  for (const side of await hears()) near(side, CHIP)
  await tap('KeyC')

  // Sectors from all over the file, one a frame, for three seconds.
  const [waits0, under1] = [await data('waits'), await data('underruns')]
  await page.keyboard.down('ArrowLeft')
  await run(180)
  await page.keyboard.up('ArrowLeft')
  await colour(count(0))
  const [waits, gaps] = [(await data('waits')) - waits0, (await data('underruns')) - under1]

  // Backup RAM goes with the disc, whatever its files are called.
  assert.match(await page.textContent('#battery'), /Backup RAM kept/)
  await tap('KeyX')
  await tap('KeyX')
  await colour(count(2))
  await page.reload()
  await page.waitForSelector('#choose:enabled')
  await page.setInputFiles('#file', disc('wav', {}, 'renamed'))
  await says('renamed.cue · Mega CD')
  await run(30)
  await colour(count(2))
  await page.click('#tools')
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportBattery')])
  assert.equal(download.suggestedFilename(), 'renamed.brm')
  const brm = readFileSync(await download.path())
  assert.equal(brm.length, 16384)
  await page.setInputFiles('#batteryFile', { name: 'raw.brm', buffer: Buffer.alloc(16384), mimeType: 'application/octet-stream' })
  await page.waitForFunction(() => /not backup RAM that GenC exported/.test(document.querySelector('#message').textContent))
  brm[31]++
  await page.setInputFiles('#batteryFile', { name: 'renamed.brm', buffer: brm, mimeType: 'application/octet-stream' })
  await says('Imported')
  await run(40)
  await colour(count(3))

  // States, rewind, and a recording that replays to the last hash.
  await page.keyboard.press('KeyT')
  await says('Saved in slot 1')
  await tap('KeyX')
  await colour(count(4))
  await page.keyboard.press('KeyU')
  await says('Loaded slot 1')
  await colour(count(3))
  await tap('KeyX')
  await colour(count(4))
  await page.keyboard.down('Comma')
  await colour(count(3))
  await page.keyboard.up('Comma')
  await page.keyboard.press('KeyR')
  await run(20)
  await page.keyboard.down('ArrowRight')
  await run(60)
  await page.keyboard.up('ArrowRight')
  await tap('KeyZ')
  await page.keyboard.press('KeyR')
  await says('Recorded')
  await page.keyboard.press('KeyP')
  await page.waitForFunction(() => /Replay done\. All \d+ frames match/.test(document.querySelector('#status').textContent))
  await page.click('#overlay')

  // The reset button and another region.
  await page.click('#reset')
  await run(40)
  const after = await picture()
  await run(10)
  assert.notDeepEqual(await picture(), after)
  await page.selectOption('#region', '3')
  await says('Europe · PAL')
  await run(40)
  await page.selectOption('#region', '0')

  // Data only, and a folder with the files of a disc.
  await page.setInputFiles('#file', disc('iso', { title: 'DATA ONLY' }))
  await says('test.iso · Mega CD · Americas · NTSC · 320×224 · no CD audio without a cue sheet')
  await colour(count(0))
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  for (const [name, bytes] of Object.entries(discFiles(testDisc({ title: 'IN A FOLDER' }), 'bins', 'folder'))) writeFileSync(join(folder, name), bytes)
  const devtools = await page.context().newCDPSession(page)
  for (const type of ['dragEnter', 'dragOver', 'drop'])
    await devtools.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data: { items: [], files: [folder], dragOperationsMask: 1 } })
  await says('folder.cue · Mega CD')
  await colour(count(0))

  // Its files disappear while the game wants more of them.
  rmSync(folder, { recursive: true })
  await page.keyboard.down('ArrowLeft')
  await says('The files of the disc cannot be read any more')
  await page.keyboard.up('ArrowLeft')
  assert.ok(await page.isVisible('#overlay'))

  await page.setInputFiles('#file', upload({ 'test.md': cartridge() }))
  await says('test.md · Americas')
  await colour([255, 0, 0])
  assert.match(await page.textContent('#batteryTitle'), /Battery save/)

  assert.deepEqual(errors, [])
  console.log(`test disc: ${fps.toFixed(2)} fps, audio ${rate.toFixed(0)} Hz, ${quiet} underruns, CD audio at ${left.frequency.toFixed(0)} and ${right.frequency.toFixed(0)} Hz`)
  console.log(`one sector a frame from anywhere: ${waits} ticks waited, ${gaps} underruns`)
  console.log('disc checks passed')
} finally {
  await browser.close()
}
