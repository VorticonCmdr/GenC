# GenC: research and plan

Written 2026-12-22, last updated 2026-12-23. M0 to M7 are built, M7 without Mode 4.
What is left is in section 8. Goal: a browser Sega Genesis / Mega Drive player built the
way RippleSNES is built on LakeSnes: one vendored C core, a thin Wasm wrapper,
a patch series, and a static web player. ROMs stay local, none are shipped.

## 1. Which core plays the LakeSnes role

**Recommendation: [clownmdemu-core](https://github.com/Clownacy/clownmdemu-core)**
(pinned at `f6af78d`, 2026-12-04).

There is no MIT-licensed, complete Genesis emulator in C. The closest match
to LakeSnes in shape is ClownMDEmu's core, and it differs in one way that
shapes the project: it is **AGPL-3.0-or-later**, not MIT. That is accepted
(see section 7).

Why it fits:

- A self-contained library with no frontend code. About 12,000 lines of C89
  for the Genesis parts (LakeSnes is 8,400). One unity file builds it.
- All original code: 68000, Z80, VDP, YM2612 and PSG by one author under one
  licence. No MAME or Musashi lineage to untangle.
- No globals, no heap, no pointers inside the state. `ClownMDEmu_SaveState`
  is a struct copy, which is what rewind and replay need.
- Video arrives one scanline at a time as palette indices, audio as separate
  FM and PSG streams. That is already the "direct output" shape RippleSNES
  had to patch LakeSnes into.
- Actively maintained, unlike LakeSnes (frozen since 2023). Fixes can go
  upstream, and upstream can fix things for us.

### Candidates considered

| Core | Licence | Verdict |
|---|---|---|
| clownmdemu-core | AGPL-3.0+ | **Use.** Clean, small, complete enough, active |
| Genesis Plus GX | Custom, non-commercial | Best compatibility, but large, global state, and the licence forbids any commercial use |
| PicoDrive | Same non-commercial terms | Fast, but ARM-assembly heritage and the same licence problem |
| BlastEm | GPL-3.0 | Accurate, but built around generated CPU cores and its own frontend. Hard to vendor as a small library |
| jgenesis | GPL-3.0, Rust | Good emulator, already has its own web frontend. Different toolchain, nothing to build on in C |
| Nuked-MD | GPL-2.0 | Cycle-exact chip simulation, far too slow for Wasm |
| gwenesis | AGPL-3.0 header | Dead since 2022, and it bundles MAME `fm.c` and Marat Fayzullin's Z80, whose terms conflict with its own licence |
| megado | No licence file | C core plus a TypeScript web frontend, but legally unusable without asking the author |
| Kiwi | MIT | 476-line VDP on Musashi. No sound, dummy Z80. A demo, not a base |

### The licence decision

Shipping a Wasm build of clownmdemu-core makes the published player an AGPL
work. In practice: the repository must carry the AGPL, your patches to the
core are AGPL, and the player needs a visible link to the exact source.
Your own wrapper and web files may still carry MIT notices, and code copied
from RippleSNES is yours to reuse.

If AGPL is unacceptable, the only permissive route is assembling a new core
from Musashi (MIT), superzazu/z80 (MIT), ymfm (BSD-3, C++) and a VDP, bus and
PSG written from scratch. That is writing an emulator, not wrapping one, and
the VDP is where Genesis compatibility is won or lost. I would not start
there.

## 2. What I measured

I built the pinned core two ways and ran your four local ROMs for 1,800
frames each with scripted Start/C presses. Apple M1 Max.

| ROM | Native `-O2` | Wasm in Node 25 | Result |
|---|---|---|---|
| Combat Cars (NA) | 0.61 ms/frame | 0.76 ms/frame (22× real time) | In race |
| OutRun (NA) | 0.66 ms/frame | 0.87 ms/frame (19×) | In race |
| Lemmings (NA) | 0.59 ms/frame | 0.80 ms/frame (21×) | In level |
| QuackShot (NA, Rev A) | black screen | traps (shim build only) | **Fails** (plays since M4) |

- The Wasm module is 270 KB and compiled with the WASI toolchain already in
  your RippleSNES checkout (`.tools`, clang 21). No source changes needed
  beyond a wrapper.
- **Speed is not the blocker this time.** Unpatched LakeSnes needed about
  5 ms for a Lemmings frame. This core starts at 0.8 ms.
- **`setjmp` is the first porting problem.** The 68000 core uses
  `setjmp`/`longjmp` for exceptions. The numbers above use a shim that traps
  instead. Building with real Wasm exception handling works and produces the
  same OutRun frame, but takes 1.40 ms/frame instead of 0.87 and grows the
  module to 453 KB. M1 found the cause: not the calls (about 0.005 ms a
  frame) but the code clang generates for the instruction loop when it
  shares a function with `setjmp`. Solved in M2 by
  `patches/0001-no-setjmp.patch`.
- **QuackShot Rev A is a cartridge-board problem**, not a CPU bug. The 512 KB
  dump needs special address mirroring. Genesis Plus GX special-cases it in
  `md_cart.c`. The core's TODO lists cartridge mappers as unimplemented.
- Audio generation is about 21% of native frame time on OutRun.
- A full state copy is 1.13 MB and takes 22 µs. Most of it is Mega CD RAM
  that a cartridge game never touches.

The probe sources are throwaway and live in the session scratchpad. M0
rebuilds them properly.

## 3. Known gaps in the core

From its `TODO.md`, filtered to what affects cartridge games:

- No cartridge mappers (Super Street Fighter II bank switching, board quirks
  such as QuackShot).
- No EEPROM saves. SRAM works. *Since M4:* EEPROMs on Sega, Electronic Arts
  and Codemasters boards, untested with real games. Acclaim boards and
  chips with two address bytes are missing.
- VDP has no FIFO or DMA timing and no Mode 4. Rendering is per scanline, so
  mid-line effects are approximated. *Since M7:* fills, copies and the FIFO
  take time, to the line. Where in a line an access falls is not modelled.
  The core already stopped the 68000 for a DMA from its memory.
- Z80 lacks `HALT`, `IN`/`OUT` and interrupt modes 0 and 2. Interrupt timing
  is approximate. *Since M4:* fixed. What remains is WZ and Q (flag bits 3
  and 5 of `BIT n,(HL)`, `SCF`, `CCF`) and wait states on the 68000 bus.
- 68000 exceptions are incomplete. Address errors stack a wrong status
  word, and trace mode does nothing (found in M1, see `docs/m1-cpu.md`).
- On a 64-bit host with the default integer types, `MOVEM.w` leaves garbage
  above bit 31 of the registers. Wasm is not affected. Worth reporting
  upstream.
- Pads only (3- and 6-button, multitaps). No Sega Mouse. *Since M6:* a Sega
  Mouse in either port, untested with real games.
- No Master System, Game Gear or 32X. Mega CD is present.

## 4. Layout

Same as RippleSNES so the tooling carries over:

```
vendor/clownmdemu/   pinned core + clown68000 + clownz80, unmodified, with licences
patches/             one patch per change, applied to a temp copy at build time
core/player.c        Wasm wrapper: exports, palette, audio mix, snapshots
web/                 static player
checks/              node --test and Python trace comparisons
lab/                 benchmarks, profiles, isolated experiments
build.py             applies patches, compiles, assembles build/site
```

What changes compared with the SNES wrapper:

- **ROM input.** Accept raw `.md`/`.gen`/`.bin` and interleaved `.smd`, with
  or without a 512-byte header. The core wants big-endian 16-bit words. Your
  Lemmings viewer already detects these formats.
- **Region.** Read the header at `$1F0` and set region and NTSC/PAL before
  reset. Offer a manual override.
- **Video.** Keep a 192-entry RGBA table (normal, shadow, highlight) updated
  by the colour callback, and write each scanline straight into RGBA. Frame
  size varies: 256 or 320 wide, 224 or 240 high, doubled in interlace mode 2.
- **Audio.** FM is stereo at about 53,267 Hz, PSG mono at about 223,722 Hz.
  The wrapper must resample and mix to 48 kHz. Start with Clownacy's
  `mixer.h` and `clownresampler` (0BSD), then measure.
- **Pacing.** NTSC is 59.92 fps and PAL 49.70. Pace by the audio queue with
  a fractional sample accumulator, as `player.c` does today.
- **Input.** The core asks per button through a callback. The wrapper holds
  two bitmasks: Up, Down, Left, Right, A, B, C, X, Y, Z, Start, Mode.

What ports nearly unchanged from RippleSNES: the AudioWorklet ring, worker
scheduling, storage, touch pad, gamepad handling, recorder and playback UI,
the isolated dev server, the patch-applying `build.py` skeleton and the
Pages workflow.

## 5. Milestones

Each one ends with something checkable. Order differs from RippleSNES
because the baseline is fast and compatibility is the weak side.

**M0. Player. Built.** Vendor the core, write `core/player.c`, `build.py` and the
web player with video, sound, keyboard and gamepad. Ship the exception-
handling build first because it is correct. Publish through Pages with the
AGPL notice and source link.
*Done when:* Combat Cars, OutRun and Lemmings play with sound in Chrome,
Firefox and Safari, and `npm test` boots a tiny generated cartridge in Node.
*Status:* 18 Node tests pass. In headless Chrome the three games run at
59.9 fps with 48 kHz audio and no underruns. Firefox and Safari are not
tested yet. The Pages workflow has published since 2026-12-23. ZIP archives are accepted,
which the plan did not ask for.

**M1. Verification and baseline.** Native reference build of the unpatched
core. Record pad input for your ROMs and compare per-frame video hash, audio
hash and RAM between reference and Wasm. Add the SingleStepTests 68000 and
Z80 suites (both MIT) as CPU checks. Benchmark and profile in Chrome
only (decided 2026-12-22; Firefox and WebKit are not downloaded).
*Done when:* one command says whether a patch changed behaviour, and a
profile ranks where frame time goes.
*Status: built.*
- `npm run m1:check` replays four generated cartridges and four private
  recordings (21,526 frames) against a native build of the unpatched core
  and compares picture, sound and memory per frame. The native oracle
  forces the integer widths Wasm has. See `docs/m1-trace.md`.
- `npm run m1:cpu:exact` runs SingleStepTests for both CPUs (1.9 million
  tests) against a per-test baseline, and `m1:cpu:fuzz` runs random programs
  through the patched and unpatched 68000. See `docs/m1-cpu.md`.
- `npm run m1:bench` and `m1:profile` measure in headless Chrome. See
  `docs/m1-results.md`. All timings were taken on a busy machine, so the
  ratios are more reliable than the absolute values.

**M2. Remove `setjmp`.** Replace `longjmp` with a pending-exception flag
checked in the instruction loop. First patch, because it is both the largest
known speedup and a correctness requirement.
*Done when:* SingleStepTests pass, recordings match, and the plain build
is at or below the shimmed 0.8 ms/frame.
*Status: built.* Every M1 gate is identical to the unpatched core. In
headless Chrome, Lemmings went from 1.19 to 0.79 ms/frame, OutRun from 1.43
to 0.89 and Combat Cars from 1.36 to 0.90, within about 1.5% of the shim.
The module shrank from 410 KB to 258 KB and no longer uses Wasm exception
handling. See `docs/m2.md`.

**M3. Saves and playback.** Battery SRAM in IndexedDB, state slots, rewind,
replay. Snapshot only the cartridge-relevant part of the state so rewind
history stays small.
*Done when:* a save survives reload, and a replay reproduces the recorded
frame hashes.
*Status: built.* Battery RAM and four state slots per game live in
IndexedDB, keyed by the SHA-1 of the cartridge file. Rewind keeps 16 MiB of
differences, which is about 170 s of OutRun and 480 s of Lemmings.
Recordings made in the player use the format of the trace check. Opening a
cartridge now needs https or localhost. See `docs/m3.md`.

**M4. Compatibility pass.** In this order: QuackShot board mirroring, SSF2
mapper, EEPROM saves, Z80 `HALT` and I/O, interrupt timing. Each fix is a
`COMPAT` patch that can be left out with `build.py --without`, has a test
that fails without it, and is listed in `lab/compat.js` with the cases it
may change. Offer fixes upstream.
*Done when:* QuackShot reaches gameplay, and each fix has a test that fails
without it.
*Status: built.* See `docs/m4.md` and `docs/m4-z80.md`.
- QuackShot plays. Its second ROM chip sits at $100000, which the header
  shows (`c01`). A scripted run reaches the first level and stays in it.
- SSF2 banking already worked in the core. The wrapper now takes 16 MiB.
  Proven with a generated 5 MiB cartridge only.
- EEPROM saves on three board families (`c02`). The board table was checked
  against two public sources. Proven with generated cartridges only.
- Z80 (`c03` to `c05`): SingleStepTests went from 46.0% to 99.5% right in
  every respect, and 100% end in the right state. Picture and work RAM of
  all recordings are unchanged; sound timing shifts slightly. No local game
  uses Z80 interrupts, `HALT` or ports.
- Interrupt timing: assessed over all recordings, no fault found, nothing
  changed. Reopen when a game fails.
- `docs/upstream.md` lists what is worth reporting to the core's author.
  Nothing has been sent.
- Open: a real EEPROM game, a real game over 4 MiB, a game that drives
  sound from the Z80 interrupt, and the length of the Z80 interrupt line
  (171 cycles, from the core's own notes).

**M5. Performance.** Driven by a profile of the build that ships, see
`docs/m5-profile.md`. That profile was taken before M3, M4 and M6 were
merged, at about 0.86 ms a frame over three recordings in headless Chrome.
In the order of measured gain against risk, with the gain of a throwaway
trial patch where one exists:
1. Build flags `-O2 -flto -msimd128`: 1.049×. `-O3` gives nothing.
2. Direct 68000 access to ROM and work RAM, which is 99% of reads and 89% of
   writes: 1.094×.
3. Scanline renderer, 33% of a frame: 1.080× for the quick part (empty tile
   rows, lines without sprites), more for line buffers per plane.
4. Skipping 68000 wait loops: 1.033×, mostly Lemmings. Risky.
5. Quiet FM operators: 1.031×.
6. Direct Z80 RAM reads: 1.029×.
7. PSG in runs between edges: 1.020×. The filter stays.
8. Specialised 68000 handlers. An opcode table alone gives 1.011× and is not
   worth a patch.
All seven trials with the flags gave 1.367× together. Sync is left alone.
*Done when:* each kept patch shows a repeatable gain on the recordings.
*Status: built.* See `docs/m5.md` and `docs/m5-renderer.md`.
- The flags and six neutral patches (`0002` to `0007`) are in: direct 68000
  memory, quiet FM operators, direct Z80 RAM, PSG runs, wait-loop skipping
  and a path of its own for `MOVE`. An opcode table gave nothing with LTO.
- On the four recordings a frame went from 0.853 to 0.636 ms in headless
  Chrome (1.34×), measured before M7 was merged. After the merge, in Node:
  Combat Cars 1.32×, OutRun 1.33×, Lemmings 1.44×, QuackShot 1.45×.
- No hash changed. Besides the M1 gates there are now `npm run m5:stress`
  (random cartridges against the oracle, in every stream and every value of
  the save state) and `npm run m5:mutants` (31 broken shortcuts, each
  noticed by a check).
- The renderer has two more neutral patches. `0020` lists a line's tiles,
  reads each row of a tile as one word, skips empty rows and draws eight
  pixels at a time. `0021` does the last pass eight pixels at a time. On top
  of the rest, in headless Chrome: 0.630 to 0.527 ms on the recordings
  (1.195×), and 1.254× in widescreen.
- All of M5 together, the module before against the module after, taking
  turns in Node on the first 3,600 frames of each recording: Combat Cars
  1.57×, OutRun 1.54×, QuackShot 1.67×, Lemmings 1.69×. A frame now takes
  0.49 to 0.60 ms there, against 16.7 ms of real time. The module grew from
  294,161 to 310,584 bytes.
- `npm run m1:vdp:fuzz` draws random pictures with the oracle's renderer
  and the patched one in one program and compares every pixel and the whole
  VDP state: 1.1 million lines in ten seconds. It runs in CI. Its self-test
  shows that 11 deliberate mistakes are found.
- `0021` also stops a write past a buffer that the core does with
  widescreen on and a window edge of 29 to 31 (`docs/upstream.md`). The
  oracle still has it. If `0021` is ever dropped, the clamp must stay,
  as a patch of its own in `COMPAT`.
- Tried and dropped: no sprite work on lines without sprites, sprites a
  tile row at a time, a faster conversion to RGBA. Open: one line buffer
  for each plane, merged once, which a prototype with SIMD made 5% to 14%
  faster in three cases and a third slower in one.
- The module needs Wasm SIMD: Chrome 91, Firefox 89 or Safari 16.4. The page
  says so in an older browser.
- Wait-loop skipping rests on an argument and tests, not a proof. A patch
  that changes work RAM or raises an interrupt while the 68000 runs,
  without being called by it, breaks that argument. `docs/m5.md` lists
  what a new patch must tell the fast paths.

**M6. Pointing.** Sega Mouse emulation for games that support it, and
direct pointing profiles for those that do not, starting with Lemmings. The
profile format and tooling come from RippleSNES G20 to G25.
*Done when:* Lemmings is playable by mouse and by touch.
*Status: built.* See `docs/m6.md`.
- `Lemmings (NA)` plays by mouse and by touch in headless Chrome: aiming,
  assigning skills, the panel, nuke, and scrolling at the edges. A test
  plays the first level from power-on by clicks alone. Passwords, the
  rating and two-player games still need a pad.
- Touch adds an on-screen pad. It is not shown in full screen.
- Pointing writes to work RAM. Those writes are part of rewind and of
  recordings, so replays repeat them.
- Sega Mouse in either port (`c06`), with pointer lock in the page. The
  protocol was compared with public documentation. Proven with a generated
  cartridge only.
- `npm run discover` finds a game's cursor for a new profile.
- Open: a real phone or tablet, Firefox and Safari, a real mouse game,
  profile import and export (RippleSNES G25), cursors kept in level
  coordinates.

**M7. Optional.** VDP FIFO and DMA timing, Mode 4, Mega CD from local disc
images, the core's widescreen option.
*Status: built, except Mode 4.* See `docs/m7-video.md` and
`docs/m7-megacd.md`.
- **Widescreen:** a checkbox, kept per cartridge, 56 more pixels on each
  side. Only the picture changes. It suits OutRun, half suits Combat Cars
  and QuackShot, and is wrong in Lemmings, which repeats the other edge.
- **VDP timing (`c07`):** fills and copies take time and set the busy bit,
  a DMA changes speed where blanking begins or ends, and the 68000 waits
  for a full FIFO. The rates agree with a public table except one that the
  core already had. All four games still play through their scripts.
  Pictures arrive up to a few frames later than before. Lemmings' script
  needed two frames more waiting and Combat Cars draws other grid places.
  It is the riskiest patch here and can be left out with
  `build.py --without c07-vdp-timing`.
- **Mode 4:** not built. Nothing this player can run uses it. It belongs to
  Master System support, which is out of scope.
- **Mega CD:** cue/bin, ISO and WAV tracks open in the page and play, with
  CD audio, backup RAM, states, rewind and recordings. The core has its own
  boot ROM, so no Sega BIOS is needed or accepted. Sectors are read ahead
  from the files; a frame that needs one that has not arrived is not run,
  so emulated time never depends on read speed. **Seen only with a disc
  that the tests generate.** No commercial disc has been tried.
- A patch (`c08`) stops a division by zero in the core's CD audio volume.
- Open: real discs, above all. From the core's own notes, real games may
  miss sector pacing, CDC and CDD interrupts, priority modes of the
  graphics chip and many BIOS calls. Also open: bounds checks in the
  graphics chip, backup RAM files in the layout other emulators use,
  access positions within a line for the VDP.

## 6. Risks

- **Compatibility ceiling.** This core is less compatible than Genesis Plus
  GX and will stay so for timing-sensitive games. M4 covers the common
  failures, not all of them.
- **Upstream moves.** Patches against a live repository need rebasing. Pin
  a commit and re-pin deliberately.
- **Other browsers.** The module no longer needs Wasm exception handling,
  but Firefox and Safari have still never run the player.
- **Patches against a moving core.** `0001-no-setjmp` adds a flag check
  after every call that can raise. A new caller upstream that lacks one is
  silent at compile time. `m1:cpu:exact` and `m1:cpu:fuzz` are the guard.
- **Worth reporting upstream:** `MOVEM.w` on 64-bit hosts, the stale Z80 R
  register note in the TODO, and an uninitialised cycle count passed to the
  bus callback in `Clown68000_Reset`.
- **Licence.** Everything above assumes AGPL is acceptable.

## 7. Decisions

Taken 2026-12-22:

1. **Licence.** AGPL-3.0-or-later is acceptable.
2. **Scope.** Cartridge Genesis first. Mega CD stays in scope for M7.
3. **Name.** GenC, since 2026-12-23.

The first name was dropped on 2026-12-23: it was the same word as the label
Sega uses for its retro re-releases, and a public Genesis emulator under it
could have drawn a trademark complaint.

## 8. What is left

Nothing in the milestones is waiting to be built. These are untested or
undecided, as of 2026-12-23:

- **Never run:** Firefox, Safari, a phone. Only Chrome on one Mac was used,
  headless. Nobody has listened to the sound of a game; its rate and the
  pitch of test tones are checked.
- **Never tried, for want of the files:** a commercial Mega CD disc, a game
  with a serial EEPROM, a game above 4 MiB, a game that reads the Sega
  Mouse. Each is tested with a generated program only.
- **Published 2026-12-23** from <https://github.com/VorticonCmdr/GenC> to
  <https://www.decompile.tools/GenC/>. The Pages workflow builds, tests and
  deploys every push to `main`.
- **Mode 4** is not built (M7).
- **Upstream:** `docs/upstream.md` lists the defects found in the core.
  None has been reported.
- **Unverified figures:** the length of the Z80's interrupt line (171
  cycles), the rate of a DMA from the 68000 in blanking (sources differ by
  a few bytes a line), and what the Sega Mouse does after its ninth nibble.
