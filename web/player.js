import { gamepad, groups, keyName, keyboards } from './inputs.js'
import { presenter } from './video.js'
import { extract, isZip } from './zip.js'

// Stereo frames kept queued ahead of the speaker, about 67 ms.
const TARGET = 3200
const REGIONS = ['', 'Americas · NTSC', 'Japan · NTSC', 'Europe · PAL']
const $ = (id) => document.getElementById(id)
const screen = presenter($('screen'))
const keys = [0, 0]
let core, game, panel, input, discs
let cartridge // { rom, sha1, title } of the running game, or what openDisc() in disc.js returns
let playing = false
let paused = false
let sound
let generation = 0
let produced = 0
let consumed = 0
let last = 0
let owed = 0
let shown = 0

function say(text, error = false) {
  $('status').textContent = text
  $('status').classList.toggle('error', error)
}

// Loaded after the imports above. Asking for all modules at once overflows
// the queue of Python's web server, which holds five connections.
async function load() {
  const { tools } = await import('./tools.js')
  discs = await import('./disc.js')
  const { controls } = await import('./controls.js')
  const { instance } = await WebAssembly.instantiateStreaming(fetch('player.wasm'))
  core = instance.exports
  panel = tools(core, {
    cartridge: () => cartridge,
    say,
    pause: setPaused,
    show() {
      input.clear()
      show()
    },
  })
  game = panel.game
  input = controls(core, {
    live: () => playing && !paused && !rewinding && game.mode !== 'replay',
    pause: setPaused,
    say,
    widen(on) {
      game.wide = on
      show()
    },
  })
  $('choose').disabled = $('open').disabled = false
  say('Ready. Open a cartridge or disc image to play.')
}
// The module is built with Wasm SIMD. This is the smallest module that has it:
// one function that makes a vector of zeros and drops it.
const simd = () => WebAssembly.validate(Uint8Array.of(
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 9, 1, 7, 0, 65, 0, 253, 15, 26, 11))
const ready = load().catch((error) => {
  say(simd() ? 'Could not load the player. Reload the page or rebuild the site.'
    : 'This browser is too old for the player. It needs Chrome 91, Firefox 89, Safari 16.4 or newer.', true)
  throw error
})

// Browsers only start audio after a gesture. Until then the console is
// paced by the clock and runs silent.
async function startSound() {
  if (sound) return sound.context.resume()
  const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  sound = { context }
  await context.audioWorklet.addModule('audio.js')
  const node = new AudioWorkletNode(context, 'console-output', {
    numberOfInputs: 0,
    outputChannelCount: [2],
  })
  const gain = context.createGain()
  node.connect(gain).connect(context.destination)
  node.port.onmessage = ({ data }) => {
    if (data.generation !== generation) return
    consumed = data.consumed
    // Read by the browser checks.
    $('screen').dataset.audio = consumed
    $('screen').dataset.underruns = data.underruns
  }
  Object.assign(sound, { node, gain })
  setVolume()
  resetSound()
}

function resetSound() {
  generation++
  produced = consumed = 0
  sound?.node?.port.postMessage({ reset: generation })
}

const audible = () => !!sound?.node && sound.context.state === 'running'

function setVolume() {
  const muted = $('mute').getAttribute('aria-pressed') === 'true'
  if (sound?.gain) sound.gain.gain.value = muted ? 0 : ($('volume').value / 100) ** 2
}

// Returns false once a replay is over, or if the frame waits for the disc.
function step() {
  const pads = [...(navigator.getGamepads?.() ?? [])].filter(Boolean)
  const count = game.frame(...(game.waiting ? [] : input.frame(keys.map((mask, i) => mask | gamepad(pads[i])), game.mode !== 'replay')))
  if (!count) return false
  if (!audible()) return true
  const samples = new Int16Array(core.memory.buffer, core.audio_buffer(), count * 2).slice()
  sound.node.port.postMessage({ generation, samples }, [samples.buffer])
  produced += count
  return true
}

const rate = () => (core.is_pal() ? 50 : 60000 / 1001)

function tick(now) {
  requestAnimationFrame(tick)
  const elapsed = Math.min(now - last, 100)
  last = now
  if (!playing) return
  if (rewinding) return goBack(elapsed)
  if (paused) return
  let frames = 0
  let more = true
  if (audible()) {
    while (more && produced - consumed < TARGET && frames < 4) frames += more = step()
  } else {
    owed += (elapsed * rate()) / 1000
    for (; more && owed >= 1 && frames < 4; owed--) frames += more = step()
    if (owed > 4) owed = 0
  }
  if (frames) show()
  if (Math.floor((shown + frames) / 30) > Math.floor(shown / 30)) panel.watch()
  $('screen').dataset.frame = shown += frames
  if (game.mode !== 'play') panel.progress()
  if (more || waits(now)) return
  panel.ended()
  setPaused(true)
}

// The console stands still until a sector of the disc is there. Usually that
// is over before anybody notices.
let since = 0
let told = false
function waits(now) {
  if (game.failure) {
    say(game.failure.message, true)
    setPaused(true)
    return true
  }
  if (!game.waiting) return false
  // Read by the browser checks.
  $('screen').dataset.waits = 1 + +($('screen').dataset.waits ?? 0)
  since ||= now
  if (!told && now - since > 500) say('Reading the disc…'), (told = true)
  return true
}

function show() {
  since = 0
  if (told) (told = false), describe()
  screen.paint(core)
  // Games switch display modes between screens.
  if (size !== `${core.frame_width()}×${core.frame_height()}`) describe()
}

// Hold to rewind: at the speed of the game for a second, then at three times
// that. It is silent.
let rewinding = false
let held = 0
function setRewinding(value) {
  value &&= playing && game.mode === 'play'
  if (rewinding === value) return
  rewinding = value
  input.clear()
  held = owed = 0
  $('rewind').setAttribute('aria-pressed', rewinding)
  $('overlay').hidden = !paused || rewinding
  resetSound()
}
function goBack(elapsed) {
  held += elapsed
  owed += (elapsed * rate() * (held < 1000 ? 1 : 3)) / 1000
  const frames = Math.floor(owed)
  owed -= frames
  if (frames && game.rewind(frames)) show()
}
requestAnimationFrame(tick)

let region = 0
let size = ''
function describe() {
  size = `${core.frame_width()}×${core.frame_height()}`
  say([cartridge.title, cartridge.toc && 'Mega CD', REGIONS[region], size, cartridge.note].filter(Boolean).join(' · '))
}

function start(next, battery) {
  if (next.rom?.length >= core.rom_capacity()) return say(`${next.title} is larger than ${core.rom_capacity() >> 20} MiB.`, true)
  if (playing) panel.flush()
  const wanted = +$('region').value
  const accepted = next.toc ? game.openDisc(next, wanted, battery.saved) : game.open(next.rom, next.sha1, wanted, battery.saved)
  if (!accepted) return say(`${next.title} is not a ${next.toc ? 'disc' : 'cartridge'} image this player accepts.`, true)
  cartridge = next
  region = accepted
  playing = true
  owed = 0
  resetSound()
  $('welcome').hidden = true
  $('pause').disabled = $('tools').disabled = false
  panel.opened(battery)
  setPaused(false)
  describe()
  input.opened(cartridge).catch((error) => say(error.message, true))
}

let opening = 0
let partial = { files: [], missing: [] } // a disc of which files were not chosen yet

async function readCartridge(file) {
  if (file.size > 2 * core.rom_capacity()) throw Error(`${file.name} is too large for a cartridge. A disc in an archive has to be unpacked first.`)
  const rom = new Uint8Array(await file.arrayBuffer())
  if (!isZip(rom)) return { rom, title: file.name }
  const { bytes, name } = await extract(rom)
  return { rom: bytes, title: name }
}

async function open(files) {
  const mine = ++opening
  try {
    await ready
    if (files.some(({ name }) => partial.missing.includes(name.toLowerCase()))) files = [...files, ...partial.files]
    const next = (await discs.isDisc(files)) ? await discs.openDisc(files) : await readCartridge(files[0])
    partial = { files: [], missing: [] }
    const { sha1, battery } = await panel.find(next)
    if (mine !== opening) return
    if (playing && game.mode !== 'play') throw Error('Stop the recording or replay first.')
    start({ ...next, sha1 }, sha1 === cartridge?.sha1 ? panel.inserted() : battery)
  } catch (error) {
    if (error.missing) partial = { files, missing: error.missing.map((name) => name.toLowerCase()) }
    say(error.message, true)
  }
}

// Returns whether the game was running.
function setPaused(value) {
  const running = playing && !paused
  // Going on after a replay means going back to the game before it.
  if (!value && playing && panel.over) panel.stop()
  paused = value && playing
  input.clear()
  $('pause').textContent = paused ? 'Resume' : 'Pause'
  $('overlay').hidden = !paused
  if (!sound?.node) return running
  if (paused) sound.context.suspend()
  else {
    resetSound()
    sound.context.resume()
  }
  return running
}

function key(event, down) {
  if (down && (event.target.matches?.('input, select') || $('panel').open || $('controls').open)) return
  if (playing && !sound?.node && down) startSound()
  for (const player of [0, 1]) {
    const bit = keyboards[player].indexOf(event.code)
    if (bit < 0) continue
    keys[player] = down ? keys[player] | (1 << bit) : keys[player] & ~(1 << bit)
    if (playing) event.preventDefault()
  }
  if (!playing) return
  if (event.code === 'Comma') setRewinding(down)
  if (!down || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.code === 'Space') setPaused(!paused)
  else if (!panel.key(event.code)) return
  event.preventDefault()
}
addEventListener('keydown', (event) => key(event, true))
addEventListener('keyup', (event) => key(event, false))
addEventListener('blur', () => {
  keys.fill(0)
  input?.clear()
  setRewinding(false)
})

// Space would otherwise press whichever button was clicked last.
for (const button of document.querySelectorAll('button'))
  button.addEventListener('click', () => button.blur())

for (const id of ['choose', 'open'])
  $(id).onclick = () => {
    startSound()
    $('file').click()
  }
$('file').onchange = () => {
  if ($('file').files.length) open([...$('file').files])
  $('file').value = ''
}
$('pause').onclick = () => setPaused(!paused)
$('overlay').onclick = () => {
  startSound()
  setPaused(false)
}
$('reset').onclick = () => {
  game.reset()
  setPaused(false)
}
$('rewind').onpointerdown = () => setRewinding(true)
for (const end of ['pointerup', 'pointercancel', 'pointerleave']) $('rewind').addEventListener(end, () => setRewinding(false))
$('region').onchange = () => playing && start(cartridge, panel.inserted())
$('mute').onclick = () => {
  const muted = $('mute').getAttribute('aria-pressed') !== 'true'
  $('mute').setAttribute('aria-pressed', muted)
  setVolume()
}
$('volume').oninput = setVolume
$('full').onclick = () =>
  document.fullscreenElement ? document.exitFullscreen() : $('viewport').requestFullscreen?.()
$('viewport').onpointerdown = () => playing && startSound()

let depth = 0
addEventListener('dragenter', (event) => {
  event.preventDefault()
  depth++
  $('drop').hidden = false
})
addEventListener('dragleave', () => {
  if (--depth <= 0) $('drop').hidden = true
})
addEventListener('dragover', (event) => event.preventDefault())
addEventListener('drop', (event) => {
  event.preventDefault()
  depth = 0
  $('drop').hidden = true
  // The files have to be taken before the event ends.
  const files = discs ? discs.dropped(event.dataTransfer) : Promise.resolve([...event.dataTransfer.files])
  files.then((chosen) => chosen.length && open(chosen), (error) => say(error.message, true))
})

$('keyRows').replaceChildren(
  ...keyboards.map((codes, player) => {
    const row = document.createElement('tr')
    const cells = [`Player ${player + 1}`, ...groups.map((g) => g.map((i) => keyName(codes[i])).join(' '))]
    row.append(...cells.map((text, i) => Object.assign(document.createElement(i ? 'td' : 'th'), { textContent: text })))
    return row
  }),
)

// The build writes the source location into licenses.txt for published sites.
fetch('licenses.txt')
  .then((response) => response.text())
  .then((text) => {
    const url = text.match(/^Source: (https:\/\/\S+)/m)?.[1]
    if (!url) return
    $('source').href = url
    $('source').hidden = false
  })
  .catch(() => {})
