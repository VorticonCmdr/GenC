import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { BUTTON, byteSwapped, cartridge, interleaved } from './cartridge.js'

const site = new URL(`../${process.env.GENC_SITE ?? 'build/site'}/`, import.meta.url)
const wasm = await readFile(new URL('player.wasm', site))
const module = await WebAssembly.compile(wasm)

async function boot(image, region = 0) {
  const { exports } = await WebAssembly.instantiate(module)
  const core = { ...exports, loaded: 0 }
  if (image) {
    new Uint8Array(core.memory.buffer, core.rom_buffer(), image.length).set(image)
    core.loaded = core.load_rom(image.length, region)
  }
  return core
}

function pixel(core, x, y) {
  const at = core.framebuffer() + (y * core.frame_stride() + x) * 4
  return [...new Uint8Array(core.memory.buffer, at, 4)]
}

function run(core, frames, pad1 = 0) {
  let samples = 0
  for (let i = 0; i < frames; i++) samples += core.run_frame(pad1, 0)
  return samples
}

const RED = [255, 0, 0, 255]
const GREEN = [0, 255, 0, 255]

// The numbers of a module's sections, each a byte, a LEB128 length and a body.
function sections(bytes) {
  const found = []
  for (let at = 8; at < bytes.length; ) {
    found.push(bytes[at++])
    let length = 0
    for (let shift = 0, more = true; more; shift += 7) {
      more = bytes[at] > 127
      length += (bytes[at++] & 127) * 2 ** shift
    }
    at += length
  }
  return found
}

test('the module needs no imports and no exception handling', () => {
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  // Section 13 declares the tags that Wasm exceptions are thrown with.
  assert.ok(!sections(wasm).includes(13))
})

test('an empty console produces nothing', async () => {
  const core = await boot()
  assert.equal(core.run_frame(0, 0), 0)
  assert.equal(core.wram(), 0)
})

test('files outside the size limits are rejected', async () => {
  const core = await boot()
  assert.equal(core.load_rom(0x1ff, 0), 0)
  assert.equal(core.load_rom(core.rom_capacity(), 0), 0)
  assert.equal(core.load_rom(0x4000, 4), 0)
})

test('a rejected file leaves the running game intact', async () => {
  const core = await boot(cartridge())
  run(core, 4)
  assert.equal(core.load_rom(16, 0), 0)
  run(core, 2)
  assert.deepEqual(pixel(core, 128, 112), RED)
})

test('an NTSC cartridge boots to a 256 by 224 picture', async () => {
  const core = await boot(cartridge())
  assert.equal(core.loaded, 1)
  assert.equal(core.is_pal(), 0)
  run(core, 4)
  assert.equal(core.frame_width(), 256)
  assert.equal(core.frame_height(), 224)
  for (const [x, y] of [[0, 0], [128, 112], [255, 223]]) assert.deepEqual(pixel(core, x, y), RED)
})

test('NTSC audio keeps the 48 kHz clock', async () => {
  const core = await boot(cartridge())
  // 60 frames at 60000/1001 frames a second.
  assert.equal(run(core, 60), 48048)
})

test('a European header selects PAL', async () => {
  const core = await boot(cartridge('E'))
  assert.equal(core.loaded, 3)
  assert.equal(core.is_pal(), 1)
  assert.equal(run(core, 50), 48000)
  assert.deepEqual(pixel(core, 128, 112), RED)
})

test('the region can be forced', async () => {
  const core = await boot(cartridge('E'), 2)
  assert.equal(core.loaded, 2)
  assert.equal(core.is_pal(), 0)
})

test('hex region flags are understood', async () => {
  assert.equal((await boot(cartridge('8'))).loaded, 3)
  assert.equal((await boot(cartridge('1'))).loaded, 2)
  assert.equal((await boot(cartridge('F'))).loaded, 1)
})

test('pad 1 reaches the game', async () => {
  const core = await boot(cartridge())
  run(core, 4)
  run(core, 3, BUTTON.b)
  assert.deepEqual(pixel(core, 128, 112), GREEN)
  run(core, 3, BUTTON.a | BUTTON.c | BUTTON.start)
  assert.deepEqual(pixel(core, 128, 112), RED)
})

test('reset restarts the program', async () => {
  const core = await boot(cartridge())
  run(core, 3, BUTTON.b)
  core.reset()
  run(core, 3)
  assert.deepEqual(pixel(core, 128, 112), RED)
})

test('byte-swapped and interleaved dumps decode to the same game', async () => {
  const rom = cartridge()
  const headered = new Uint8Array(512 + rom.length)
  headered.set(rom, 512)
  for (const image of [byteSwapped(rom), interleaved(rom), headered]) {
    const core = await boot(image)
    assert.equal(core.loaded, 1)
    run(core, 4, BUTTON.b)
    assert.deepEqual(pixel(core, 128, 112), GREEN)
  }
})

test('the PSG square wave arrives at 440 Hz on both channels', async () => {
  const core = await boot(cartridge())
  run(core, 30)
  const left = []
  let peak = 0
  for (let frame = 0; frame < 60; frame++) {
    const count = core.run_frame(0, 0)
    const pcm = new Int16Array(core.memory.buffer, core.audio_buffer(), count * 2)
    for (let i = 0; i < count; i++) {
      assert.equal(pcm[i * 2], pcm[i * 2 + 1])
      left.push(pcm[i * 2])
      peak = Math.max(peak, Math.abs(pcm[i * 2]))
    }
  }
  assert.ok(peak > 500, `peak ${peak}`)
  // Count rising crossings of the mean. The core low-pass filters its output.
  const mean = left.reduce((a, b) => a + b, 0) / left.length
  let cycles = 0
  for (let i = 1; i < left.length; i++) if (left[i - 1] < mean && left[i] >= mean) cycles++
  const hertz = (cycles * 48000) / left.length
  assert.ok(Math.abs(hertz - 440.4) < 3, `${hertz.toFixed(1)} Hz`)
})

test('two runs of the same input are identical', async () => {
  const digest = async () => {
    const core = await boot(cartridge())
    let hash = 2166136261
    for (let frame = 0; frame < 40; frame++) {
      const count = core.run_frame(frame % 7 < 3 ? BUTTON.b : 0, 0)
      const bytes = new Uint8Array(core.memory.buffer, core.audio_buffer(), count * 4)
      for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0
      hash = Math.imul(hash ^ pixel(core, 5, 5)[1], 16777619) >>> 0
    }
    return hash
  }
  assert.equal(await digest(), await digest())
})
