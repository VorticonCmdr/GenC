# M1: trace check

One command says whether the shipped sources behave like the oracle, the pristine
core with the patches in `COMPAT`. Those change behaviour on purpose, see
[M4](m4.md). Until M4 there were none, and the oracle was the unpatched core.

```sh
npm run m1:build     # site, oracles and probe. Needs a WASI SDK and a host cc
npm run m1:check     # exit 0: identical. 1: a difference. 2: nothing to judge
```

| Command | Purpose |
|---|---|
| `npm run m1:check -- stage outrun` | Only these cases |
| `npm run m1:check -- --platform` | The oracle's sources as Wasm against the native build |
| `npm run m1:compat` | The pristine core against the oracle: what `COMPAT` changes, and whether `lab/compat.js` lists it |
| `python3 build.py --without NAME`, then `node lab/check.js --without` | The same for one patch |
| `python3 build.py --trial FILE.patch`, then `npm run m1:check -- --trial` | Judge a patch before enabling it. Builds into `build/trial`, not the site |
| `npm run m1:record [-- names]` | Write recordings and refresh expected hashes |
| `node lab/shot.js outrun 600` | Write frame 600 to `build/shots` to look at |

ROMs are looked up by the SHA-1 of the cartridge file, unpacked if zipped,
in `GENC_ROMS` or `./roms`. A recording without its ROM is reported and
skipped. Without any ROM the generated cartridges still run. That is the
mode for CI. The check refuses to run if a source is newer than a build.

## What is compared

| Build | Core | Role |
|---|---|---|
| `build/m1/reference` | pristine plus `COMPAT`, native `-O2` | Oracle |
| `build/m1/reference.wasm` | pristine plus `COMPAT`, Wasm | Tells a patch from a platform difference |
| `build/m1/pristine` | pristine, native `-O2` | Shows what `COMPAT` changes |
| `build/site/player.wasm` | shipped | Judged through its public exports |
| `build/m1/probe.wasm` | shipped sources plus `lab/probe.c` | Judged on hidden state too |

Every frame gives one 32-bit MurmurHash3 a stream:

| Stream | Contents | Site | Probe |
|---|---|---|---|
| video | Width, height and the visible pixels | yes | yes |
| audio | The frame's 48 kHz stereo PCM | yes | yes |
| ram | 64 KiB of 68000 work RAM | yes | yes |
| vram | 64 KiB of video RAM | | yes |
| colour | CRAM and VSRAM | | yes |
| z80 ram | 8 KiB | | yes |
| cpu | 68000 and Z80 registers | | yes |

A failure names the case, the first differing frame and each stream that
differs in it, with both hashes. A trap counts as a difference.

Expected hashes pin the oracle itself. They are running digests kept every 60
frames, in `checks/expected.json` for generated cartridges and inside each
recording. They catch changes that move the oracle and the shipped build
together: a new core version, a `COMPAT` patch, or an edit to `core/player.c`. The report then
names a span of 60 frames. If the change is intended, run `m1:record`.

## Native against Wasm

With the integer widths described below, two builds of the unpatched core were
bit-identical: 21,526 frames, seven streams, no difference (Apple clang 21 on
arm64, clang 21 for wasm32, Node 25.6). So the native build is the oracle.

- **Floating point is not a risk at this commit.** The table generators in
  `fm-operator.c` and `psg.c` are inside `#if 0`. The tables are integer
  constants, and the native binary imports no `libm` function. The low-pass
  filter factors are floating-point constants folded by the compiler.
- **Integer width is.** The core's 32-bit types are `long`: 64 bits on the
  host, 32 on wasm32. Three native builds against the same Wasm build:

| Native integer types | Differing hashes, of 150,682 | Notes |
|---|---|---|
| wasm32 widths, forced | 0 | What the oracle uses |
| The core's default | 0 | Registers do hold bits above 31, see below |
| `-DCC_USE_C99_INTEGERS` | 68,231 | From frame 6 on. Six of eight cases run into it |

  With the default types, word `MOVEM` leaves sign bits above bit 31 in data
  registers (`clown68000.c`, line 1742). At the end of a frame that was seen
  in 212 of 5,556 Lemmings frames and 155 of 600 `stage` frames. The core
  masks such values when it uses them, so no stream changed here. That is
  luck of the code paths, not a guarantee, so the oracle forces wasm32 widths
  with `lab/host.h`, which includes `checks/cpu/wasm-types.h`. The probe
  refuses to compile with other widths, because its register hash would drop
  the extra bits unseen.

Only arm64 macOS has been measured. On another host, run `--platform` first.

## Cases

Generated in memory by `checks/scenes.js`, with `checks/m68k.js` as assembler:

| Case | Frames | Covers |
|---|---|---|
| stage | 600 | NTSC, 320 by 224. Planes A and B with line and column scrolling, window, 40 sprites, DMA from ROM and RAM, fill and copy, nested H-int and V-int, one FM voice from the 68000, a Z80 program on FM, PSG and DAC, both pads with the six-button protocol |
| stage-pal | 300 | The same at 256 by 240, PAL, shadow and highlight, whole-plane horizontal scrolling |
| stage-interlace | 300 | The same at 320 by 448, Japanese region, whole-plane vertical scrolling |
| banks | 300 | 5 MiB, all seven bank registers rewritten every frame, DMA from a bank, battery RAM behind $A130F1 |
| eeprom-sega, -ea, -codemasters | 300 each | A count in a serial EEPROM, bit by bit |
| mouse | 300 | A Sega Mouse in port 1, in port 2, then in both, with a pad in the other, see [M6](m6.md) |
| faults | 300 | Address error, illegal, division by zero, CHK, TRAPV, privilege, line A and F, TRAP, STOP. Then an exception on an odd stack, which halts the 68000 |

Recorded from `lab/plays.js`. The scripts are tracked, the recordings are not.

Recordings that the player made from power-on can be put into `recordings/` too,
see [M3](m3.md#recordings).
Frame ranges were read off dumped frames, to about 20 frames:

| Case | Frames | Reaches |
|---|---|---|
| combat-cars | 8,770 | Three races: 860 to 2600 one player, 4240 to 6040 and 7400 to 8770 two-player team. About 82 s of racing. The game's own time limit ends a race after 30 s |
| outrun | 5,100 | Driving from 520 to the end, 76 s without a break |
| lemmings | 5,556 | Fun 1 from 890 to 2800, solved with diggers. Fun 2 from 3140 to 5080. Fun 1 again from 5460. About 66 s in levels |
| quackshot | 6,540 | Duckburg from 1134 to 4033 and 4172 to 6481, two lives, 86 s |

A full run takes about 40 s on an M1 Max, the generated cases about 3 s.

## Limits

- Not hashed: FM, PSG and VDP registers, cartridge RAM and EEPROM. A fault there
  shows only once it reaches a stream above. With a disc, the stream `cpu` has
  all of the Mega CD state in it.
- The oracle uses the same `core/player.c` as the shipped build. If a patch
  needs a change there, the reference build must keep compiling.
- The core has no 68000 trace mode. `faults` pins that no trace exception is
  taken. Bus errors cannot be provoked.
- A patch meant to change behaviour fails this check in `PATCHES`. It belongs in `COMPAT`.
- The generated pictures and sounds prove sameness, not accuracy.
