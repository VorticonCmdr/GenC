// The part of checks/browser.js about saves and playback. The cartridge
// counts presses of B in battery RAM and shows the count as a colour.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { STREAMS, boot, digest, drift, expand, publicFrame, sha1 } from '../lab/trace.js'
import { banks, counter, saver, stage } from './scenes.js'

const NONE = [255, 0, 0]
const count = (n) => [0, 255, [0, 34, 68, 102, 153, 187][n]]

export async function saves(page, { file, status, colour, data }) {
  const image = counter()
  const open = async (name, bytes) => {
    await page.setInputFiles('#file', file(name, bytes))
    await says(name)
    if (!(await page.isVisible('#overlay'))) await run(5)
  }
  const says = (text) => page.waitForFunction((t) => document.querySelector('#status').textContent.includes(t), text)
  const notes = () => page.evaluate(() => ['battery', 'activity'].map((id) => document.getElementById(id)).filter((e) => !e.hidden).map((e) => e.textContent).join())
  // Waits by frames, not by time, so a busy machine changes nothing.
  const run = async (frames) => {
    const now = await data('frame')
    await page.waitForFunction((n) => Number(document.querySelector('#screen').dataset.frame) >= n, now + frames)
  }
  const tap = async () => {
    await page.keyboard.down('KeyX')
    await run(5)
    await page.keyboard.up('KeyX')
    await run(5)
  }
  const reload = async () => {
    await page.reload()
    await page.waitForSelector('#choose:enabled')
  }
  const fetchFile = async (button) => {
    if (!(await page.isVisible('#panel'))) await page.click('#tools')
    const [download] = await Promise.all([page.waitForEvent('download'), page.click(button)])
    return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) }
  }
  const close = () => page.click('#closePanel')

  // A battery save survives a reload, even one right after the press.
  await open('counter.md', image)
  await colour(NONE)
  assert.match(await notes(), /Battery save kept/)
  await tap()
  await tap()
  await colour(count(2))
  await reload()
  await open('renamed.md', image)
  await colour(count(2))
  await tap()
  await colour(count(3))
  await page.waitForTimeout(1500)
  await reload()
  await open('counter.md', image)
  await colour(count(3))
  const srm = await fetchFile('#exportBattery')
  assert.deepEqual([srm.name, srm.bytes.length, srm.bytes[1]], ['counter.srm', 4096, 3])
  await page.screenshot({ path: 'build/panel.png' })

  // A state comes back exactly after a reload. The panel stops the game, so
  // what it saves into the second slot is what it loaded from the first.
  await page.click('#saveState')
  await says('Saved in slot 1')
  const first = await fetchFile('#exportState')
  assert.equal(first.name, 'counter 1.state')
  await close()
  await tap()
  await colour(count(4))
  await reload()
  await open('counter.md', image)
  await colour(count(4))
  await page.click('#tools')
  await page.click('#loadState')
  await says('Loaded slot 1')
  await colour(count(3))
  await page.click('#slots button:nth-child(2)')
  await page.click('#saveState')
  await says('Saved in slot 2')
  const second = await fetchFile('#exportState')
  assert.equal(second.name, 'counter 2.state')
  const state = gunzipSync(first.bytes)
  assert.ok(state.equals(gunzipSync(second.bytes)), 'the state is the same')
  // A damaged one is refused and the game goes on.
  const damaged = Buffer.from(state)
  damaged[5000] ^= 1
  await page.setInputFiles('#stateFile', file('damaged.state', damaged))
  await page.waitForSelector('#message.failed')
  assert.match(await status(), /damaged/)
  await page.setInputFiles('#stateFile', file('plain.state', state))
  await says('Loaded the file')
  await close()

  // Rewind: the presses are undone while the key is down, and the game goes
  // on from there. The battery save goes back too.
  await run(40)
  await tap()
  await tap()
  await colour(count(5))
  await page.keyboard.down('Comma')
  await colour(count(3))
  await page.keyboard.up('Comma')
  await run(10)
  await colour(count(3))
  await tap()
  await colour(count(4))

  // A recording from power-on starts without the battery save, matches what
  // the module does in Node, and replays.
  const other = page.waitForSelector('#panel', { state: 'hidden' })
  await page.click('#tools')
  await page.click('#recordPower')
  await other
  await colour(NONE)
  assert.match(await notes(), /Recording/)
  await tap()
  await tap()
  await colour(count(2))
  await run(40)
  await page.keyboard.press('KeyR')
  await says('Recorded')
  await colour(count(4))
  const made = await fetchFile('#exportRecording')
  const recording = JSON.parse(made.bytes)
  assert.equal(made.name, recording.name + '.json')
  assert.equal(recording.sha1, sha1(image))
  assert.equal(recording.state, undefined)
  const frames = expand(recording.pads)
  const module = new WebAssembly.Module(readFileSync(new URL(`../${process.env.GENC_SITE ?? 'build/site'}/player.wasm`, import.meta.url)))
  const { core } = boot(module, image, recording.region)
  const rows = frames.flatMap((pads) => [...publicFrame(core, ...pads), ...Array(STREAMS.length - 3).fill(0)])
  assert.equal(drift(recording.expected, digest(Uint32Array.from(rows))), undefined)

  await close()
  await page.keyboard.press('KeyP')
  await says(`Replay done. All ${frames.length} frames match`)
  await colour(count(2))
  await page.click('#overlay')
  await colour(count(4))

  // The same with one other pad parts from its hashes and says so.
  const wrong = { ...recording, pads: [[frames.length, 0, 0]] }
  await page.click('#tools')
  await page.setInputFiles('#recordingFile', file('wrong.json', JSON.stringify(wrong)))
  await says('parts from its recording between frames')
  await page.keyboard.press('KeyP')
  await colour(count(4))

  // From here on, with a state inside, after a reload.
  await page.keyboard.press('KeyR')
  await tap()
  await colour(count(5))
  await page.keyboard.press('KeyR')
  await says('Recorded')
  const here = await fetchFile('#exportRecording')
  assert.equal(typeof JSON.parse(here.bytes).state, 'string')
  await reload()
  await open('counter.md', image)
  await page.click('#tools')
  await page.setInputFiles('#recordingFile', file(here.name, here.bytes))
  await says('match the recording')
  await page.click('#overlay')

  // An imported save starts the console again.
  await page.click('#tools')
  await page.setInputFiles('#batteryFile', file('short.srm', srm.bytes.subarray(1)))
  await page.waitForSelector('#message.failed')
  srm.bytes[1] = 1
  await page.setInputFiles('#batteryFile', file('counter.srm', srm.bytes))
  await says('Imported')
  await colour(count(1))

  // No battery, nothing kept. An EEPROM is not passed off as one.
  await open('eeprom.md', counter({ kind: 0xe8 }))
  assert.match(await notes(), /EEPROM/)
  await open('stage.md', stage())
  assert.equal(await notes(), '')
  await page.waitForTimeout(1500)
  const keys = await page.evaluate(() => new Promise((resolve) => {
    indexedDB.open('GenC').onsuccess = ({ target }) => {
      const request = target.result.transaction('battery').objectStore('battery').getAllKeys()
      request.onsuccess = () => resolve(request.result)
    }
  }))
  assert.deepEqual(keys, [sha1(image)])

  // An EEPROM on a known board is kept like a battery, and exported as its bytes.
  const chip = saver('codemasters')
  await open('chip.md', chip)
  await colour(NONE)
  assert.match(await notes(), /Battery save kept/)
  await tap()
  await tap()
  await colour(count(2))
  await reload()
  await open('chip.md', chip)
  await colour(count(2))
  const bytes = await fetchFile('#exportBattery')
  assert.deepEqual([bytes.name, bytes.bytes.length, bytes.bytes[1016]], ['chip.srm', 1024, 2])
  bytes.bytes.set([4, 0xfb], 1016)
  await page.setInputFiles('#batteryFile', file('chip.srm', bytes.bytes))
  await says('Imported')
  await colour(count(4))
  // Sound starts at the first key after a reload. Get that over with.
  await tap()
  await colour(count(5))

  // Five MiB open and run, and a file beyond 16 leaves them running.
  await open('banks.md', banks())
  assert.match(await notes(), /Battery save kept/)
  await run(30)
  await page.setInputFiles('#file', file('huge.md', new Uint8Array(0x1000400)))
  await says('larger than 16 MiB')
  await run(30)
  console.log('saves, states, rewind and recordings work')
}
