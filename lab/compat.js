// What each COMPAT patch in build.py is for, and the cases of lab/check.js
// that behave differently because of it. `npm run m1:compat` compares this
// with what it finds: a case that changed and is not listed here is a side
// effect that somebody has to look at.
export const compat = {
  'c01-split-rom': {
    what: 'QuackShot (Rev A) has its second ROM chip at $100000',
    cases: ['quackshot'],
  },
  'c02-eeprom': {
    what: 'serial EEPROMs on the boards listed in core/boards.h',
    cases: ['eeprom-sega', 'eeprom-ea', 'eeprom-codemasters'],
  },
  'c03-z80-instructions': {
    what: 'Z80 instructions that were wrong or took the wrong time, see docs/m4-z80.md',
    cases: ['stage', 'stage-pal', 'stage-interlace', 'combat-cars', 'lemmings', 'outrun', 'quackshot'],
  },
  'c04-z80-interrupts': {
    what: 'Z80 HALT, interrupt modes and timing, and no time lost at a Z80 reset',
    cases: ['stage', 'stage-pal', 'stage-interlace', 'combat-cars', 'lemmings', 'outrun', 'quackshot'],
  },
  'c05-z80-undocumented-flags': {
    what: 'bits 3 and 5 of the Z80 flags',
    cases: ['stage', 'stage-pal', 'stage-interlace', 'combat-cars', 'lemmings', 'outrun', 'quackshot'],
  },
  'c06-sega-mouse': {
    what: 'a Sega Mouse in a controller port, see docs/m6.md',
    cases: ['mouse'],
  },
  'c07-vdp-timing': {
    what: 'DMA, fills, copies and the FIFO of the VDP take their time, see docs/m7-video.md',
    cases: ['stage', 'stage-pal', 'stage-interlace', 'banks', 'combat-cars', 'lemmings', 'outrun', 'quackshot', 'disc', 'disc-pal'],
  },
  'c08-cdda-mute': {
    what: 'CD audio comes back after a game has set its master volume to 0, see docs/m7-megacd.md',
    // checks/disc.js has the test. The unpatched native build divides by 0
    // there, which ends it on x86.
    cases: [],
  },
}
