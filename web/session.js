// One cartridge or disc in one console: play with a rewind history, recording and
// replay. Nothing here touches the page or browser storage.
import { drive } from './disc.js'
import { history } from './history.js'
import { parse, player, poke, portWord, recorder } from './recording.js'
import { fromBase64, loadState, pack, saveState, toBase64, unpack } from './state.js'

const NAMES = ['none', 'battery', 'volatile', 'eeprom']

export function session(core, options) {
  const past = history(core, options)
  let rom, key, region, setting // `rom` is null for a disc
  let disc // instead of a ROM, see drive() in disc.js
  let waiting // what was pressed in a frame that waits for a sector
  let mode = 'play'
  let work, from // the recorder or player, and the state a recording starts from
  let kept // where to go back to
  let count = 0
  let wide = false
  const plain = (port1, port2, writes) => {
    poke(core, writes)
    return core.run_frame(port1, port2)
  }
  let run = plain
  // What recorder and player see of the console. It notes the sample count.
  const watched = { ...core, run_frame: (...input) => (count = run(...input)) }

  function loadRom(wanted, bytes) {
    // The running game reads its ROM from there, so refuse a file before that.
    if (bytes.length < 0x200 || bytes.length >= core.rom_capacity()) return 0
    new Uint8Array(core.memory.buffer, core.rom_buffer(), bytes.length).set(bytes)
    return core.load_rom(bytes.length, wanted)
  }
  function power(wanted, bytes = rom, sha1 = key) {
    const loaded = bytes ? loadRom(wanted, bytes) : core.load_disc(wanted)
    if (!loaded) return 0
    waiting = undefined
    const id = Uint8Array.from(sha1.match(/../g), (byte) => parseInt(byte, 16))
    new Uint8Array(core.memory.buffer, core.cartridge_identity(), 20).set(id)
    return (region = loaded)
  }
  // Recordings hold the picture of a console, so they are made and replayed
  // without widescreen. Then they do not depend on this setting.
  const widen = () => core.set_widescreen(+(wide && mode === 'play'))
  const battery = () => new Uint8Array(core.memory.buffer, core.battery_buffer(), core.battery_size())
  function leave() {
    mode = 'play'
    run = plain
    widen()
    if (kept) {
      if (region !== kept.region) power(kept.region)
      loadState(core, kept.state)
    }
    kept = work = from = waiting = undefined
  }
  function begin(bytes, sha1, wanted, saved) {
    const loaded = power(wanted, bytes, sha1)
    if (!loaded) return 0
    ;[rom, key, setting] = [bytes, sha1, wanted]
    kept = undefined
    leave()
    if (saved?.length === core.battery_size()) {
      battery().set(saved)
      if (!bytes) core.backup_valid()
    }
    past.begin()
    return loaded
  }

  return {
    // Returns the region, or 0 for a file that is not a cartridge.
    open(bytes, sha1, wanted, saved) {
      const loaded = begin(bytes, sha1, wanted, saved)
      if (!loaded) return 0
      disc?.close()
      disc = undefined
      return loaded
    },
    // The same for what openDisc() in disc.js returns.
    openDisc(image, wanted, saved) {
      const next = drive(core, image)
      if (!next.insert()) return 0
      disc?.close()
      disc = next
      return begin(null, image.sha1, wanted, saved)
    },
    // Takes the word of each port, and what direct pointing writes to work RAM
    // before the frame, see recording.js. A replay takes all of that from the
    // recording. Returns the number of samples, or 0 after its last frame. It
    // is also 0 if the frame has to wait for the disc. The next call then
    // tries the same frame again, with the same input.
    frame(port1, port2, writes) {
      ;[port1, port2, writes] = waiting ?? [portWord(port1), portWord(port2), writes]
      if (mode === 'play') count = past.frame(port1, port2, writes)
      else if (mode === 'record') work.frame(port1, port2, writes)
      else if (!work.step()) count = 0
      waiting = this.waiting ? [port1, port2, writes] : undefined
      disc?.feed()
      return count
    },
    // Whether to draw more on either side while playing.
    set wide(value) {
      wide = value
      widen()
    },
    get waiting() {
      return !!disc && core.disc_missing() >= 0
    },
    get disc() {
      return !!disc
    },
    // An error, if the files of the disc cannot be read any more.
    get failure() {
      return disc?.failure
    },
    reset() {
      if (mode === 'play') past.reset()
    },
    rewind(frames) {
      if (mode !== 'play') return 0
      waiting = undefined
      const moved = past.rewind(frames)
      disc?.feed()
      return moved
    },
    save: () => saveState(core),
    load(bytes) {
      if (mode !== 'play') throw Error('Stop the recording or replay first.')
      loadState(core, bytes)
      waiting = undefined
      past.begin()
      disc?.feed()
    },
    // The save, unless a recording or replay runs on RAM of its own.
    battery: () => (core.battery_size() && !kept ? battery() : undefined),
    // Puts another save into the cartridge, which means switching it on again.
    insert(bytes) {
      if (mode !== 'play' || bytes.length !== core.battery_size())
        throw Error(`This ${disc ? 'disc' : 'cartridge'} needs a save of exactly ${core.battery_size()} bytes.`)
      if (disc) {
        const before = battery().slice()
        battery().set(bytes)
        const good = core.backup_valid()
        battery().set(before)
        if (!good) throw Error('This is not backup RAM that GenC exported.')
      }
      power(setting)
      battery().set(bytes)
      past.begin()
    },
    // From power-on the game starts with blank cartridge RAM, like the
    // recordings in lab/, and comes back afterwards.
    record(powerOn) {
      if (mode !== 'play') throw Error('Stop the recording or replay first.')
      mode = 'record'
      widen()
      const state = saveState(core)
      waiting = undefined
      if (powerOn) {
        kept = { state, region }
        power(region)
      } else {
        from = state
        run = past.frame
      }
      work = recorder(watched)
    },
    // Returns the finished recording, or nothing for a replay.
    stop(name) {
      const made = mode === 'record' && { name, sha1: key, region, state: from, ...work.finish() }
      leave()
      return made?.pads?.length ? made : undefined
    },
    replay(recording) {
      if (recording.sha1 !== key) throw Error(`"${recording.name}" was recorded with another cartridge or disc.`)
      if (mode !== 'play') throw Error('Stop the recording or replay first.')
      kept = { state: saveState(core), region }
      mode = 'replay'
      widen()
      try {
        power(recording.region)
        if (recording.state) loadState(core, recording.state)
      } catch (error) {
        leave()
        throw error
      }
      work = player(watched, recording)
    },
    get mode() {
      return mode
    },
    get region() {
      return region
    },
    get progress() {
      return mode === 'replay' ? work : undefined
    },
    get past() {
      return past
    },
    get ram() {
      return NAMES[core.battery_kind()]
    },
  }
}

// As in recordings/*.json, so a recording from power-on is a trace case. One
// that starts from a state has that too, and only the page can play it.
export async function write({ state, ...recording }) {
  if (state) recording.state = toBase64(await pack(state))
  return JSON.stringify(recording) + '\n'
}

export async function read(text) {
  const recording = parse(text)
  if (recording.state !== undefined) recording.state = await unpack(fromBase64(recording.state))
  return recording
}
