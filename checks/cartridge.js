// A 16 KiB cartridge assembled in memory. It shows a red backdrop, plays a
// 440 Hz square wave on the PSG and turns the backdrop green while pad 1
// holds B. No copyrighted code or data is involved.
export const BUTTON = { up: 1, down: 2, left: 4, right: 8, a: 16, b: 32, c: 64, start: 1024 }

export function cartridge(region = 'U') {
  const rom = new Uint8Array(0x4000)
  const view = new DataView(rom.buffer)
  let pc = 0x200
  const words = (...list) => {
    for (const word of list) {
      view.setUint16(pc, word)
      pc += 2
    }
  }
  const branch = (opcode, target) => words(opcode | ((target - pc - 2) & 255))
  const psg = (byte) => words(0x13fc, byte, 0x00c0, 0x0011) // move.b #byte,$C00011

  words(0x46fc, 0x2700) //             move   #$2700,sr
  words(0x41f9, 0x00c0, 0x0004) //     lea    $C00004,a0      VDP control
  words(0x43f9, 0x00c0, 0x0000) //     lea    $C00000,a1      VDP data
  words(0x30bc, 0x8004) //             move.w #$8004,(a0)     mode 5
  words(0x30bc, 0x8144) //             move.w #$8144,(a0)     display on
  words(0x30bc, 0x8700) //             move.w #$8700,(a0)     backdrop is colour 0
  psg(0x90) //                         channel 0 at full volume
  psg(0x8e) //                         period $0FE, low four bits
  psg(0x0f) //                         period $0FE, high six bits
  words(0x13fc, 0x0040, 0x00a1, 0x0009) // move.b #$40,$A10009  TH is an output
  const loop = pc
  words(0x13fc, 0x0040, 0x00a1, 0x0003) // move.b #$40,$A10003  TH high
  words(0x4e71, 0x4e71) //             nop, nop
  words(0x1039, 0x00a1, 0x0003) //     move.b $A10003,d0      bit 4 low while B is held
  words(0x323c, 0x000e) //             move.w #$000E,d1       red
  words(0x0800, 0x0004) //             btst   #4,d0
  branch(0x6600, pc + 6) //            bne.s  released
  words(0x323c, 0x00e0) //             move.w #$00E0,d1       green
  words(0x20bc, 0xc000, 0x0000) //     move.l #$C0000000,(a0) CRAM address 0
  words(0x3281) //                     move.w d1,(a1)
  branch(0x6000, loop) //              bra.s  loop
  const stray = pc
  branch(0x6000, stray) //             bra.s  *

  view.setUint32(0, 0x00fffe00) // stack
  view.setUint32(4, 0x200) // entry
  for (let vector = 2; vector < 64; vector++) view.setUint32(vector * 4, stray)
  const text = (at, string) => rom.set(new TextEncoder().encode(string), at)
  text(0x100, 'SEGA GENESIS    ')
  text(0x120, 'GENC TEST CARTRIDGE')
  view.setUint32(0x1a4, rom.length - 1)
  text(0x1f0, region.padEnd(3))
  return rom
}

export function byteSwapped(rom) {
  const out = new Uint8Array(rom.length)
  for (let i = 0; i < rom.length; i += 2) {
    out[i] = rom[i + 1]
    out[i + 1] = rom[i]
  }
  return out
}

// Super Magic Drive layout: a 512-byte header, then 16 KiB blocks holding
// the odd bytes followed by the even bytes.
export function interleaved(rom) {
  const out = new Uint8Array(512 + rom.length)
  out[0] = rom.length / 0x4000
  out[1] = 3
  out[8] = 0xaa
  out[9] = 0xbb
  for (let block = 0; block < rom.length; block += 0x4000)
    for (let i = 0; i < 0x2000; i++) {
      out[512 + block + i] = rom[block + i * 2 + 1]
      out[512 + block + 0x2000 + i] = rom[block + i * 2]
    }
  return out
}
