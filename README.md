# GenC

A browser Sega Genesis / Mega Drive player built on
[ClownMDEmu](https://github.com/Clownacy/clownmdemu-core).

**[Play it at decompile.tools/GenC](https://www.decompile.tools/GenC/).** Choose
**Open ROM** or drop your own cartridge or Mega CD disc image onto the player.
Your file stays in the browser. No games are included.

It is one Wasm module, a thin wrapper and a static page, in the layout of
[RippleSNES](https://github.com/VorticonCmdr/RippleSNES). The [plan](PLAN.md)
says which milestones are built.

## Build and play

You need Python 3.10+, Node.js 20+ and a WASI SDK with Clang, wasm-ld and
wasi-libc. Only the M1 checks below also need its `libsetjmp`, to build the
core without the `setjmp` patch.

```sh
export WASI_SDK_PATH=/absolute/path/to/wasi-sdk
npm run build
npm start
```

Open [the local player](http://127.0.0.1:5296/). With a split installation,
set `WASI_CC` and `WASI_SYSROOT` instead. A local, ignored `.tools`
directory with `bin` and `sysroot` is also recognised. Only serve
`build/site`.

The browser needs Wasm SIMD: Chrome or Edge 91, Firefox 89 or Safari 16.4, or
newer. Only Chrome has been tested.

- **Files.** Raw `.md`, `.gen` and `.bin` images, byte-swapped images and
  interleaved `.smd` dumps, with or without a 512-byte header, up to 16 MiB.
  A `.zip` holding one of these also works.
- **Mega CD discs.** Choose the `.cue` together with all of its `.bin` or `.wav`
  files, or drop their folder. An `.iso` works too, without CD audio. No BIOS is
  needed. So far only a generated test disc has been played. See
  [M7](docs/m7-megacd.md).
- **Region.** Taken from the header of the game. The Region menu overrides it
  and restarts the game.
- **Controls.** Player 1 uses the arrow keys, Z X C for A B C, A S D for
  X Y Z, Enter for Start and right Shift for Mode. Standard gamepads work
  without setup. Touch screens have a pad below the picture. Space pauses.
- **Direct pointing.** In games with a tested profile, so far Lemmings, the
  checkbox below the picture puts the cursor under your mouse or finger.
  Clicks and taps are C, the left and right edge scroll. **Controls** gives
  other mouse buttons something to do. See [M6](docs/m6.md).
- **Sega Mouse.** **Controls** puts one into either port, for games made for it.
- **Widescreen.** The checkbox below the picture draws 56 more pixels on either
  side. No game was made for it: OutRun fills them, Lemmings shows the other end
  of the level there. Off to begin with, and kept for each cartridge. See
  [M7](docs/m7-video.md).
- **Sound.** 48 kHz stereo. The audio queue paces the console at 59.94 fps
  for NTSC or 50 fps for PAL.

## Saves and playback

**Saves** (Q) opens the panel. Everything stays in this browser unless you
export it. See [M3](docs/m3.md) for the formats.

- **Battery saves** are kept automatically, per cartridge. A line under the
  screen says so. Export and import them as `.srm`. A disc has its own backup
  RAM, as `.brm`.
- **Save states.** Four slots per cartridge. T saves, U loads, - and =
  change the slot.
- **Rewind.** Hold the comma key or the Rewind button. It reaches back some
  three to eight minutes, with a disc about one or more.
- **Recordings.** R records from here and stops, P replays and says whether
  the replay matches. A recording from power-on also works as a case for
  `m1:check` below.

## Publishing

Every push to `main` is built, tested and then published to
[GitHub Pages](https://www.decompile.tools/GenC/) by
[the workflow](.github/workflows/pages.yml). It runs the Node tests, the trace
check, the report of intended changes and the fuzzers for both CPUs and the
renderer. A failing check publishes nothing. `licenses.txt` on the site names
the commit it was built from, which is the source the AGPL asks for. A private
fork is built and tested but not published.

The player needs a secure page, so serve it over HTTPS or from `localhost`.
`python3 lab/lan.py` serves `build/site` to the local network over HTTPS with
a certificate it makes itself.

## Tests

```sh
npm test                 # Node: generated cartridges, no ROM needed
npm ci && npm start &    # then, with Google Chrome installed:
npm run test:browser
GENC_ROM=/path/to/game.md npm run test:browser
```

`npm run discover` finds the cursor of a game for a new pointing profile.

The Node tests assemble small cartridges in memory and check the picture,
pads, region handling, dump formats, the pitch of a PSG tone, and that saves,
rewind and recordings are exact. The browser
test drives the built page and writes screenshots to `build/`. `GENC_ROM`
adds a ten second run of a private cartridge.

## Checking a change to the core

```sh
npm run m1:build && npm run m1:check   # do the neutral patches change anything?
npm run m1:compat                      # what differs from upstream on purpose?
npm run m1:cpu:fetch                   # once: about 340 MB of CPU test data
npm run m1:cpu:exact                   # did any 68000 or Z80 outcome change?
npm run m1:cpu:fuzz                    # random programs, needs no test data
npm run m1:vdp:fuzz                    # random pictures, the renderer against the oracle's
npm run m5:stress                      # random cartridges, needs m1:build
npm run m5:mutants                     # do the checks notice a broken shortcut? 15 minutes
```

`node lab/check.js --wide` is `m1:check` in widescreen, where only the picture may differ.

`m1:check` replays generated cartridges, and recordings of any private ROMs
found in `roms/`, against a native build of the core with only the intended
changes, and compares picture, sound and memory frame by frame. See
[the trace check](docs/m1-trace.md) and [the two kinds of patches](docs/m4.md).
`m1:cpu` runs the SingleStepTests suites for both CPUs against a recorded
baseline. See [the CPU checks](docs/m1-cpu.md). A new board, mapper or memory
map must also tell the shortcuts of the 68000: see [M5](docs/m5.md).

`npm run m1:lab` builds measurement variants of what ships, `m1:bench` times
them in headless Chrome, `m1:profile` samples them and `node lab/count.js`
counts instructions and bus accesses. `python3 build.py --lab --trial
FILE.patch` builds a module for a patch that is not enabled, and
`node lab/check_lab.js` holds it to the oracle. `python3 build.py --lab --steps`
builds one module for every neutral patch in turn. See
[what M5 made faster](docs/m5.md), [where the time went before](docs/m5-profile.md)
and, for the build before the `setjmp` patch, [the M1 results](docs/m1-results.md).

## Limits

- No commercial Mega CD disc has been tested, and the core lists gaps in its
  Mega CD, see [M7](docs/m7-megacd.md). CHD images, MP3, OGG and FLAC tracks,
  CD+G and backup RAM cartridges are not supported.
- An EEPROM saves only on the boards listed in [M4](docs/m4.md). The page says
  so if the header of another cartridge names one.
- Of the special boards, Sega's bank switching (`SSF2`) and that of QuackShot
  (Rev A) work. No game above 4 MiB and no EEPROM game has been tested, only
  generated cartridges. Other mappers and the pad ports of J-Carts are missing.
- Direct pointing knows one game, `Lemmings (NA)`. Passwords, the rating and
  games for two still need a pad there.
- The Sega Mouse was only tested with a generated cartridge, no game.
- Transfers to video RAM and the FIFO take their time by the line, not by their
  exact place in it, and with figures from memory. See [M7](docs/m7-video.md).
- Touch was only tested in Chrome's emulation. The touch pad has no X, Y, Z and
  Mode, and does not show in full screen.

## Sources and licences

- GenC is free software under the [AGPL-3.0-or-later](LICENSE).
- [ClownMDEmu core](vendor/README.md), clown68000 and clownz80 by Clownacy,
  AGPL-3.0-or-later. Unmodified copies and their licences are in `vendor/`.
  The build applies the changes in `patches/`, see [M2](docs/m2.md),
  [M4](docs/m4.md) and [M5](docs/m5.md).
- Direct pointing, its profiles and the touch pad come from
  [RippleSNES](https://github.com/VorticonCmdr/RippleSNES) by the same author (MIT).
- Fonts are Space Grotesk and IBM Plex Mono with their
  [licences](web/space-grotesk.license.txt) in `web/`.

GenC is not affiliated with or endorsed by Sega.
