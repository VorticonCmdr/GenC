// Cue sheets, and where on a disc each of their files goes. No file is read
// here. Sectors are counted as the drive does, from INDEX 01 of track 1.
export const SECTOR = 2352

// Bytes a sector takes in the file, and where its 2,048 bytes of data start.
const MODES = { AUDIO: [SECTOR, 0], 'MODE1/2048': [2048, 0], 'MODE1/2352': [SECTOR, 16] }
const TRACKS = 99
const LONGEST = 500000 // LAST_SECTOR in core/disc.h

const base = (name) => name.split(/[\\/]/).pop()

function sectors(time) {
  const parts = time?.match(/^(\d{1,3}):(\d\d):(\d\d)$/)
  if (!parts || parts[2] > 59 || parts[3] > 74) throw Error(`The cue sheet has a bad time, "${time}".`)
  return parts[1] * 4500 + parts[2] * 75 + +parts[3]
}

// Returns files with their tracks: [{ name, wave, tracks: [{ mode, pregap,
// postgap, index: [start of the pause, start of the track] }] }].
export function parseCue(text) {
  const files = []
  let track
  for (const line of text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    const words = line.trim().match(/"[^"]*"|\S+/g)?.map((word) => word.replace(/"/g, '')) ?? []
    const name = words[0]?.toUpperCase()
    if (name === 'FILE') {
      const type = words.at(-1).toUpperCase()
      if (words.length < 3 || (type !== 'BINARY' && type !== 'WAVE'))
        throw Error(`GenC cannot read ${base(words[1] ?? 'a file')} of this cue sheet. Audio has to be in BIN or WAV files.`)
      // A name without quotes may have spaces in it.
      files.push({ name: base(words.slice(1, -1).join(' ')), wave: type === 'WAVE', tracks: [] })
      track = undefined
    } else if (name === 'TRACK') {
      const mode = words[2]?.toUpperCase()
      if (!files.length) throw Error('The cue sheet names a track before its file.')
      if (!MODES[mode]) throw Error(`GenC cannot read tracks of the kind ${mode}.`)
      if (files.at(-1).wave && mode !== 'AUDIO') throw Error('The cue sheet has data in a WAV file.')
      files.at(-1).tracks.push((track = { mode, pregap: 0, postgap: 0, index: [] }))
    } else if (name === 'INDEX' && track && +words[1] < 2) track.index[+words[1]] = sectors(words[2])
    else if ((name === 'PREGAP' || name === 'POSTGAP') && track) track[name.toLowerCase()] = sectors(words[1])
  }
  const used = files.filter((file) => file.tracks.length)
  const tracks = used.flatMap((file) => file.tracks)
  if (!tracks.length) throw Error('This is not a cue sheet, or it has no tracks.')
  if (tracks.length > TRACKS) throw Error('The cue sheet has more than 99 tracks.')
  if (tracks[0].mode === 'AUDIO') throw Error('The disc starts with audio. Games for the Mega CD start with data.')
  for (const { index } of tracks) {
    if (index[1] === undefined) throw Error('A track of the cue sheet has no INDEX 01.')
    index[0] ??= index[1]
    if (index[0] > index[1]) throw Error('The cue sheet has its indexes in the wrong order.')
  }
  return used
}

// `sizes` has { start, end } for each file: where in it the first sector is,
// and where the last one ends. Returns the tracks as core/disc.h wants them,
// the number of sectors, and the pieces: sectors `from` to `to` are in file
// number `file` from byte `at` on. What is in no piece is silence.
export function layOut(files, sizes) {
  const tracks = []
  const pieces = []
  let now = 0
  files.forEach(({ name, tracks: list }, file) => {
    const misfit = () => Error(`The cue sheet does not fit ${name}, which may be cut short.`)
    let at = sizes[file].start + list[0].index[0] * MODES[list[0].mode][0]
    list.forEach(({ mode, pregap, postgap, index }, i) => {
      const [bytes, skip] = MODES[mode]
      const audio = mode === 'AUDIO'
      const left = (sizes[file].end - at) / bytes
      const next = list[i + 1]?.index[0]
      const length = next === undefined ? (audio ? Math.ceil(left) : Math.floor(left)) : next - index[0]
      if (length <= index[1] - index[0] || length > Math.ceil(left)) throw misfit()
      now += pregap
      tracks.push({ start: now + index[1] - index[0], audio })
      pieces.push({ from: now, to: now + length, file, at, bytes, skip, audio })
      now += length
      at += length * bytes
      now += postgap
      tracks.at(-1).end = now
    })
  })
  const first = tracks[0].start
  for (const track of tracks) (track.start -= first), (track.end -= first)
  for (const piece of pieces) (piece.from -= first), (piece.to -= first)
  if (now - first > LONGEST) throw Error('The disc is longer than any CD.')
  return { tracks, pieces, sectors: now - first }
}
