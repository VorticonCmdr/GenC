// Mega CD discs from local files. An image is never read as a whole. A few
// sectors are read when it is opened, and the rest while the game runs.
import { SECTOR, layOut, parseCue } from './cue.js'

const DATA = 2048
const IDENTITY = 512 // sectors that tell discs apart, 1 MiB
const CHUNK = 32 // sectors read at once
const AHEAD = [128, 96] // sectors kept ready for data and for audio
const KNOWN = /^SEGA(DISC|BOOTDISC|DATADISC)/

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const slice = async (file, from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer())
const list = (names) => names.map((name) => `"${name}"`).join(', ')

// A cartridge image can be called .bin too.
export async function isDisc(files) {
  if (files.some(({ name }) => /\.(cue|iso|chd)$/i.test(name))) return true
  const heads = await Promise.all(files.map((file) => slice(file, 0, 32)))
  return heads.map((head) => new TextDecoder('latin1').decode(head)).some((head) => KNOWN.test(head) || KNOWN.test(head.slice(16)))
}

// Finds the samples in a WAV file. Only what a CD holds is accepted.
async function samples(file) {
  const bad = Error(`"${file.name}" is not a WAV file with 16 bits, stereo, at 44,100 Hz.`)
  const riff = new TextDecoder('latin1').decode(await slice(file, 0, 12))
  if (!/^RIFF[^]{4}WAVE$/.test(riff)) throw bad
  let fits = false
  for (let at = 12; at + 8 <= file.size; ) {
    const head = new DataView((await slice(file, at, at + 24)).buffer)
    const name = head.getUint32(0)
    const length = head.getUint32(4, true)
    if (name === 0x666d7420 && head.byteLength === 24) // 'fmt '
      fits = [1, 0xfffe].includes(head.getUint16(8, true)) && head.getUint16(10, true) === 2 &&
        head.getUint32(12, true) === 44100 && head.getUint16(22, true) === 16
    if (name === 0x64617461) { // 'data'
      if (!fits) throw bad
      return { start: at + 8, end: Math.min(at + 8 + length, file.size) }
    }
    at += 8 + length + (length & 1)
  }
  throw bad
}

// Returns a function that reads `count` sectors from `from` on. Each takes
// 2,352 bytes, of which one with data only uses the first 2,048.
const reader = (files, pieces) => async (from, count) => {
  const out = new Uint8Array(count * SECTOR)
  await Promise.all(pieces.map(async (piece) => {
    const first = Math.max(from, piece.from)
    const last = Math.min(from + count, piece.to)
    if (first >= last) return
    const { bytes, skip, audio } = piece
    const at = piece.at + (first - piece.from) * bytes
    const read = await slice(files[piece.file], at, at + (last - first) * bytes)
    // The last sector of a WAV file may be incomplete.
    if (audio) out.set(read, (first - from) * SECTOR)
    else for (let i = 0; i < last - first; i++) out.set(read.subarray(i * bytes + skip, i * bytes + skip + DATA), (first - from + i) * SECTOR)
  }))
  return out
}

// The sectors that ClownMDEmu_SoftReset reads: the first, 32 from where the
// IP is, and all of the SP.
function bootSectors(head) {
  const word = (at) => new DataView(head.buffer, head.byteOffset).getUint32(at)
  const wanted = new Set([0])
  const add = (at, count) => {
    for (let i = 0; i < count; i++) wanted.add(Math.floor(at / DATA) + i)
  }
  if (word(0x30) !== 0x200 || word(0x34) !== 0x600) add(word(0x30), 32)
  add(word(0x40), Math.ceil(Math.min(word(0x44), 0x80000 - 0x6000) / DATA))
  return wanted
}

// The files of a drop, with those in a dropped folder. Call it right in the
// event, the browser takes the list away afterwards.
export async function dropped(transfer) {
  const entries = [...transfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean)
  const files = [...transfer.files]
  if (!entries.some((entry) => entry.isDirectory)) return files
  const found = await Promise.all(entries.map(async (entry) => {
    const ask = (of, how) => new Promise((resolve, reject) => of[how](resolve, reject))
    if (entry.isFile) return [await ask(entry, 'file')]
    const reader = entry.createReader()
    const inside = []
    for (let some; (some = await ask(reader, 'readEntries')).length; ) inside.push(...some)
    return Promise.all(inside.filter((one) => one.isFile).map((one) => ask(one, 'file')))
  }))
  // Folders come with the likes of .DS_Store.
  return found.flat().filter(({ name }) => !name.startsWith('.'))
}

// Opens what the user chose: a cue sheet with its files, or one image.
export async function openDisc(chosen) {
  const cues = chosen.filter(({ name }) => /\.cue$/i.test(name))
  const images = chosen.filter(({ name }) => /\.(bin|iso|img)$/i.test(name))
  let files, cue, title, note
  const packed = chosen.find(({ name }) => /\.chd$/i.test(name))
  if (packed && !cues.length) throw Error(`GenC cannot read "${packed.name}". Turn it into a cue sheet with BIN files first.`)
  if (cues.length > 1) throw Error(`There are several cue sheets: ${list(cues.map(({ name }) => name))}. Open one disc at a time.`)
  if (cues.length) {
    title = cues[0].name
    if (cues[0].size > 1 << 20) throw Error(`"${title}" is not a cue sheet.`)
    cue = parseCue(await cues[0].text())
    files = cue.map((file) => chosen.find(({ name }) => name.toLowerCase() === file.name.toLowerCase()))
    const missing = cue.filter((_, i) => !files[i]).map(({ name }) => name)
    if (missing.length) {
      const error = Error(`Missing: ${list(missing)}. Choose the cue sheet and all of its files together, or drop their folder.`)
      throw Object.assign(error, { missing })
    }
  } else if (images.length > 1) throw Error('A disc in several files needs its cue sheet. Choose all of them together.')
  else {
    files = [images[0] ?? chosen[0]]
    title = files[0].name
    const head = await slice(files[0], 0, 16)
    const raw = head[0] === 0 && head.subarray(1, 11).every((byte) => byte === 255)
    cue = [{ name: title, tracks: [{ mode: raw ? 'MODE1/2352' : 'MODE1/2048', pregap: 0, postgap: 0, index: [0, 0] }] }]
    note = 'no CD audio without a cue sheet'
  }
  const sizes = await Promise.all(files.map((file, i) => (cue[i].wave ? samples(file) : { start: 0, end: file.size })))
  const { tracks, pieces, sectors } = layOut(cue, sizes)
  const read = reader(files, pieces)
  const count = Math.min(IDENTITY, tracks[0].end)
  const start = await read(0, count)
  if (!KNOWN.test(new TextDecoder('latin1').decode(start.subarray(0, 16)))) throw Error(`"${title}" is not a Mega CD disc.`)

  const toc = Uint32Array.from([tracks.length, sectors, ...tracks.flatMap((track) => [track.start, track.end, +track.audio])])
  const known = [new TextEncoder().encode('GenC disc 1\n'), toc]
  for (let i = 0; i < count; i++) known.push(start.subarray(i * SECTOR, i * SECTOR + DATA))
  if (!crypto.subtle) throw Error('GenC needs a page on https or localhost to tell discs apart.')
  const sha1 = hex(new Uint8Array(await crypto.subtle.digest('SHA-1', await new Blob(known).arrayBuffer())))
  const boot = await Promise.all([...bootSectors(start)].filter((sector) => sector < tracks[0].end).map(async (sector) =>
    [sector, sector < count ? start.slice(sector * SECTOR, (sector + 1) * SECTOR) : await read(sector, 1)]))
  return { title, sha1, toc, sectors, tracks, boot, read, note }
}

// Keeps the sector cache of a module filled from a disc. Nothing here decides
// what a game sees, only how soon.
export function drive(core, disc) {
  const going = new Set()
  let closed = false
  let failure
  function put(sector, bytes, keep) {
    const at = core.disc_slot(sector, keep)
    if (at) new Uint8Array(core.memory.buffer, at, SECTOR).set(bytes)
    else if (sector === core.disc_missing()) failure = Error('This game reads more of the disc at once than GenC can hold.')
  }
  async function fetch(sector) {
    const from = sector - (sector % CHUNK)
    if (going.has(from)) return
    going.add(from)
    try {
      const count = Math.min(CHUNK, disc.sectors - from)
      const bytes = await disc.read(from, count)
      for (let i = 0; i < count && !closed; i++) put(from + i, bytes.subarray(i * SECTOR, (i + 1) * SECTOR), 0)
    } catch {
      failure = Error('The files of the disc cannot be read any more. Open them again.')
    }
    going.delete(from)
  }
  return {
    insert() {
      new Uint32Array(core.memory.buffer, core.state_buffer(), disc.toc.length).set(disc.toc)
      if (!core.insert_disc()) return 0
      for (const [sector, bytes] of disc.boot) put(sector, bytes, 1)
      return 1
    },
    // Asks for what the next frames will want. Call it after every frame, and
    // while one is waiting.
    feed() {
      const missing = core.disc_missing()
      if (missing >= 0 && !core.disc_has(missing)) fetch(missing)
      for (const audio of [0, 1])
        for (let i = 0; i < AHEAD[audio]; i += CHUNK / 4) {
          const sector = core.disc_ahead(audio, i)
          if (sector < 0) break
          if (!core.disc_has(sector)) fetch(sector)
        }
    },
    close() {
      closed = true
    },
    get failure() {
      return failure
    },
  }
}
