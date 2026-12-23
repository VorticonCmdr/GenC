// Writes frames of a recording to build/shots as PNG, to see what it reaches.
//   node lab/shot.js outrun 600 1200 1800
//   node lab/shot.js outrun --every 300
//   node lab/shot.js outrun 600 --wide      in widescreen, as outrun-wide-00600.png
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { cases } from './cases.js'
import { boot } from './trace.js'

const root = new URL('../', import.meta.url)

export function png(core) {
  const [width, height, stride] = [core.frame_width(), core.frame_height(), core.frame_stride()]
  const pixels = Buffer.from(core.memory.buffer, core.framebuffer(), stride * height * 4)
  const rows = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++)
    pixels.copy(rows, y * (width * 4 + 1) + 1, y * stride * 4, (y * stride + width) * 4)
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length)
    out.writeUInt32BE(body.length, 0)
    out.write(type, 4, 'latin1')
    body.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 6], 8)
  const signature = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')
  return Buffer.concat([signature, chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

if (import.meta.main) {
  const wide = process.argv.includes('--wide')
  const [name, ...rest] = process.argv.slice(2).filter((arg) => arg !== '--wide')
  const item = (await cases()).find((entry) => entry.name === name && entry.image)
  if (!item) throw Error(`No recording called ${name}, or its ROM is absent`)
  const every = rest[0] === '--every' ? Number(rest[1]) : 0
  const wanted = new Set(rest.map(Number))
  const module = new WebAssembly.Module(readFileSync(new URL('build/site/player.wasm', root)))
  const { core } = boot(module, item.image, item.region)
  core.set_widescreen(+wide)
  mkdirSync(new URL('build/shots/', root), { recursive: true })
  item.frames.forEach((pads, i) => {
    core.run_frame(...pads)
    if (!wanted.has(i + 1) && !(every && (i + 1) % every === 0)) return
    const file = new URL(`build/shots/${name}${wide ? '-wide' : ''}-${String(i + 1).padStart(5, '0')}.png`, root)
    writeFileSync(file, png(core))
    console.log(file.pathname)
  })
}
