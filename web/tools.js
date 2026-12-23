// The panel "Saves and playback", its shortcuts, and the battery save.
import { read, session, write } from './session.js'
import { pack, unpack } from './state.js'
import { identify, readBattery, readSlot, saveBattery, saveSlot } from './storage.js'

const SLOTS = [1, 2, 3, 4]
const $ = (id) => document.getElementById(id)
const seconds = (frames) => `${(frames / 60).toFixed(1)} s`

export const differs = (a, b) => a.length !== b.length || a.some((byte, i) => byte !== b[i])

function note(id, text, failed = false) {
  $(id).hidden = !text
  $(id).textContent = text
  $(id).classList.toggle('failed', failed)
}

function download(name, bytes) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes]))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// `page` offers cartridge(): { sha1, title }, say, pause and show.
export function tools(core, page) {
  const game = session(core)
  let slot = 1
  let stored // the battery save as the browser has it
  let trouble // why battery saves are not being kept
  let timer
  let recording
  let result // of a replay that has ended
  let resume = false
  let toast

  const name = () => page.cartridge().title.replace(/\.\w{2,3}$/, '')
  function tell(text, failed = false) {
    page.say(text, failed)
    $('message').textContent = text
    $('message').classList.toggle('failed', failed)
    $('toast').textContent = text
    $('toast').hidden = false
    clearTimeout(toast)
    toast = setTimeout(() => ($('toast').hidden = true), failed ? 5000 : 1500)
  }
  async function attempt(task) {
    try {
      await task()
    } catch (error) {
      tell(error.message || 'The browser refused to store this.', true)
    }
    update()
  }

  function flush() {
    clearTimeout(timer)
    timer = undefined
    const ram = game.battery()
    if (!ram || trouble || !differs(ram, stored)) return
    stored = ram.slice()
    return saveBattery(page.cartridge().sha1, stored).then(
      () => update(),
      () => {
        trouble = 'The browser refused to keep the battery save. Export it before you leave.'
        update()
      },
    )
  }

  function update() {
    const playing = game.mode === 'play'
    const battery = game.ram === 'battery'
    const type = game.disc ? '.brm' : '.srm'
    const eeprom = 'This cartridge saves to an EEPROM, but GenC does not know how its board is wired. Its saves will not work.'
    note('battery', battery ? trouble ?? `${game.disc ? 'Backup RAM' : 'Battery save'} kept in this browser` : game.ram === 'eeprom' ? eeprom : '', !battery || !!trouble)
    $('batteryInfo').textContent = !battery
      ? game.ram === 'eeprom' ? eeprom : 'This cartridge keeps no save of its own.'
      : trouble ?? (game.battery()
          ? 'Kept in this browser automatically. Importing a save switches the console off and on.'
          : 'Not touched while a recording from power-on or a replay runs.')
    $('batteryTitle').textContent = game.disc ? 'Backup RAM' : 'Battery save'
    $('exportBattery').textContent = `Export ${type}`
    $('importBattery').textContent = `Import ${type}`
    $('exportBattery').disabled = $('importBattery').disabled = !battery || !playing
    $('loadState').disabled = $('importState').disabled = !playing
    $('recordHere').disabled = $('recordPower').disabled = $('importRecording').disabled = !playing
    $('stop').disabled = playing
    $('replay').disabled = !playing || !recording
    $('exportRecording').disabled = !recording
    $('recordingInfo').textContent = recording
      ? `${recording.name}: ${seconds(recording.expected?.frames ?? recording.pads.reduce((sum, [n]) => sum + n, 0))}. Export it to keep it.`
      : 'A recording from power-on starts with an empty battery save. Your game comes back afterwards.'
    for (const id of ['reset', 'rewind', 'region', 'wide']) $(id).disabled = !playing
    progress()
  }

  function progress() {
    const { mode } = game
    const run = game.progress
    if (mode === 'play') note('activity', '')
    if (mode === 'record') note('activity', 'Recording. R stops it.')
    if (mode !== 'replay') return
    const { parted } = run
    if (parted && !result) {
      result = `The replay parts from its recording between frames ${parted.from} and ${parted.to} (${parted.stream}).`
      tell(result, true)
    }
    const good = run.checked ? 'matches the recording so far' : 'has no hashes to check'
    note('activity', result ?? `Replay, frame ${run.frame} of ${run.total}, ${good}. P stops it.`, !!parted)
  }

  async function slots() {
    const { sha1 } = page.cartridge()
    const states = await Promise.all(SLOTS.map((n) => readSlot(sha1, n)))
    $('slots').replaceChildren(
      ...SLOTS.map((n, i) => {
        const button = document.createElement('button')
        const time = states[i]?.saved.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
        button.textContent = `${n} · ${time ?? 'empty'}`
        button.setAttribute('aria-pressed', n === slot)
        button.onclick = () => choose(n)
        return button
      }),
    )
  }
  function choose(n) {
    slot = ((n + SLOTS.length - 1) % SLOTS.length) + 1
    tell(`Slot ${slot}`)
    return attempt(slots)
  }

  const save = () =>
    attempt(async () => {
      const { sha1 } = page.cartridge()
      const to = slot
      await saveSlot(sha1, to, await pack(game.save()))
      navigator.storage?.persist?.()
      tell(`Saved in slot ${to}`)
      await slots()
    })
  async function apply(bytes, from) {
    game.load(await unpack(bytes))
    page.show()
    tell(`Loaded ${from}`)
  }
  async function content() {
    const state = await readSlot(page.cartridge().sha1, slot)
    if (!state) throw Error(`Slot ${slot} is empty.`)
    return state.bytes
  }
  const load = () => attempt(async () => apply(await content(), `slot ${slot}`))

  const record = (powerOn) =>
    attempt(() => {
      flush()
      game.record(powerOn)
      leave(true)
    })
  const replay = () =>
    attempt(() => {
      if (!recording) throw Error('There is no recording yet.')
      flush()
      game.replay(recording)
      result = undefined
      leave(true)
    })
  function stop() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '')
    const slug = name().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const made = game.stop(`${slug || 'recording'}-${stamp}`)
    if (made) {
      recording = made
      tell(`Recorded ${seconds(made.expected.frames)}. P replays it.`)
    }
    result = undefined
    page.show()
    update()
  }

  function leave(run = resume) {
    resume = run
    if ($('panel').open) $('panel').close()
    else page.pause(!run)
  }
  $('panel').onclose = () => page.pause(!resume)
  $('closePanel').onclick = () => leave()
  $('tools').onclick = () => {
    if ($('panel').open) return
    resume = page.pause(true)
    $('message').textContent = ''
    update()
    attempt(slots)
    $('panel').showModal()
  }
  $('saveState').onclick = save
  $('loadState').onclick = load
  $('recordHere').onclick = () => record(false)
  $('recordPower').onclick = () => record(true)
  $('replay').onclick = replay
  $('stop').onclick = stop
  $('exportBattery').onclick = () => download(`${name()}${game.disc ? '.brm' : '.srm'}`, game.battery().slice())
  $('exportState').onclick = () => attempt(async () => download(`${name()} ${slot}.state`, await content()))
  $('exportRecording').onclick = () =>
    attempt(async () => download(`${recording.name}.json`, await write(recording)))

  function picker(button, input, use) {
    $(button).onclick = () => $(input).click()
    $(input).onchange = () => {
      const [file] = $(input).files
      if (file) attempt(() => use(file)).then(() => ($(input).value = ''))
    }
  }
  const bytes = async (file) => {
    if (file.size > 2 << 20) throw Error('This file is too large.')
    return new Uint8Array(await file.arrayBuffer())
  }
  picker('importBattery', 'batteryFile', async (file) => {
    game.insert(await bytes(file))
    if (trouble) stored = new Uint8Array(0)
    trouble = undefined
    await flush()
    leave(true)
    tell('Imported the battery save. The game starts over.')
  })
  picker('importState', 'stateFile', async (file) => apply(await bytes(file), 'the file'))
  picker('importRecording', 'recordingFile', async (file) => {
    if (file.size > 1 << 25) throw Error('This file is too large.')
    recording = await read(await file.text())
    await replay()
  })

  addEventListener('pagehide', flush)
  addEventListener('visibilitychange', () => document.hidden && flush())

  const shortcuts = {
    KeyT: save,
    KeyU: load,
    KeyR: () => (game.mode === 'play' ? record(false) : stop()),
    KeyP: () => (game.mode === 'play' ? replay() : stop()),
    KeyQ: () => $('tools').click(),
    Minus: () => choose(slot - 1),
    Equal: () => choose(slot + 1),
  }
  return {
    game,
    key(code) {
      shortcuts[code]?.()
      return code in shortcuts
    },
    flush,
    progress,
    stop,
    // What is known of a cartridge or disc, with the save to start it with. A
    // save that cannot be read is never replaced.
    async find({ rom, sha1 }) {
      sha1 ??= await identify(rom)
      try {
        return { sha1, battery: { saved: await readBattery(sha1) } }
      } catch {
        const failed = 'The browser cannot read its saves. Nothing will be kept. Export the battery save before you leave.'
        return { sha1, battery: { failed } }
      }
    },
    // The save of the running game is newer than the one in storage.
    inserted: () => ({ saved: game.battery()?.slice(), failed: trouble }),
    opened({ saved, failed } = {}) {
      stored = game.battery()?.slice()
      trouble = failed
      if (stored && saved && saved.length !== stored.length)
        trouble = 'The save in this browser has another size than this cartridge needs. Nothing will be kept.'
      else if (stored && saved && differs(saved, stored)) trouble = 'The backup RAM in this browser is damaged. Nothing will be kept.'
      result = undefined
      update()
    },
    // Called now and then while the game runs.
    watch() {
      const ram = game.battery()
      if (ram && !trouble && !timer && differs(ram, stored)) timer = setTimeout(flush, 1000)
    },
    // A replay is over. Its last picture stays until the game goes on.
    ended() {
      const { checked, parted, total } = game.progress
      result ??= checked ? `Replay done. All ${total} frames match the recording.` : `Replay done, ${total} frames. The recording has no hashes to check.`
      tell(result, !!parted)
      progress()
    },
    get over() {
      return game.mode === 'replay' && game.progress.frame === game.progress.total
    },
  }
}
