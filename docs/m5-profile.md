# M5: where frame time goes now

No single part dominates the build that ships since M2. Rendering takes a
third of the 0.86 ms a frame, the 68000 with its bus another third, FM a
sixth. Two compiler flags and seven small trial patches, none of them
enabled, make it 1.049× and 1.32× as fast, 1.367× together. All stay identical
to the oracle.

Combat Cars, Lemmings and OutRun, 19,426 frames, each frame counting once.
Google Chrome 159 headless, Apple M1 Max, 2026-12-22/23.

| | Part | ms/frame | Share | Ceiling | Basis | Trial, measured |
|---:|---|---:|---:|---:|---|---:|
| 1 | Scanline renderer, with 0.037 for conversion to RGBA | 0.28 | 33% | 1.49× | Ablation, profile agrees | `tile-rows` 1.080× |
| 2 | 68000 decode, addressing, execution | 0.20 | 23% | 1.29× | Profile | `idle-loops` 1.033×, `opcode-table` 1.011× |
| 3 | FM operators and channels | 0.15 | 17% | 1.21× | Ablation, profile agrees | `fm-quiet` 1.031× |
| 4 | 68000 bus callbacks | 0.07 to 0.09 | 8 to 11% | 1.08 to 1.12× | Profile, depends on inlining | `direct-bus` 1.094× |
| 5 | Z80 interpreter | 0.09 | 11% | 1.12× | Profile | none |
| 6 | PSG synthesis 0.022, low-pass filters 0.024 | 0.05 | 5% | 1.06× | Ablation | `psg-runs` 1.020× |
| 7 | Sync and scheduling | 0.03 to 0.04 | 3 to 5% | 1.03 to 1.05× | Profile, depends on inlining | none |
| 8 | Z80 bus callbacks | 0.01 to 0.03 | 1 to 3% | 1.01 to 1.03× | Profile, depends on inlining | `z80-direct` 1.029× |
| 9 | VDP ports and DMA | 0.01 | 1.5% | 1.02× | Profile | none |
| 10 | Resampling and mixing in the wrapper | 0.01 | 1% | 1.01× | Ablation | none |

"Ceiling" is the gain if the part cost nothing and the rest stayed put.
"Trial" is the gain of a throwaway patch in [`lab/trials`](../lab/trials).

## Recommended order

By measured gain against risk, not by share. The milestone's own rule still
applies: a finished patch has to repeat its gain.

| | Work | Gain so far | Risk to behaviour |
|---:|---|---|---|
| 1 | Flags `-flto -msimd128` | 1.049× | None seen, all streams match. Needs Wasm SIMD in the browser |
| 2 | Direct 68000 access to ROM and work RAM | 1.094× | Low to medium |
| 3 | Renderer, quick part, then a rewrite of the plane loop | 1.080×, more to come | Low, then medium |
| 4 | Skip 68000 wait loops | 1.033×, 1.006 to 1.07× by game, 0.99× on `stage` | Medium to high |
| 5 | Quiet FM operators | 1.031× | Low |
| 6 | Direct Z80 access to its RAM | 1.029× | Low |
| 7 | PSG in runs | 1.020× | Low |
| 8 | 68000 decoded once per opcode, not per execution | 1.011× for the table alone | Medium to high |

Do 2 before 8: both rewrite the same accessors. Sync is not worth a patch,
and neither is an opcode table alone.

## What each item has to change

Line-level detail is in the trial patches. Counts are means per frame over the
three recordings.

**1. Renderer, `source/vdp.c`.** `RenderTilePair` runs once for two tiles,
19,898 tile rows a frame. For each it reads the map word through `ReadVRAM`
byte by byte, then four pattern bytes the same way, each with a test for the
128 KiB mode. Each of the 8 pixels is a load, a lookup in a table of 32 KiB
and a store that the next plane reads again. 52% of the tile rows are empty
and still take that path. `RenderSpritePlane` then sends all 320 pixels through
the table a third time, though 59% of the lines have no sprite. The trial
reads a row as one 32-bit word, skips it when zero and masks instead of merging
on lines without sprites. The larger step is to draw each plane into its own
line without lookups and to merge once, 8 or 16 pixels at a time.
*Risk:* an empty tile with priority still sets the not-shadowed bit. 128 KiB
VRAM, interlace, the debug register and lines drawn in two spans need the slow
path. `stage*` covers shadow, interlace and window. Gain is negative, 0.8%, on
`stage`, which has almost no empty tiles.

**2. 68000 decode and addressing, `clown68000.c`, `opcode.c`.**
`DecodeOpcode` splits every opcode into seven fields and walks nested switches
(4.2% of samples). `DecodeAddressMode` (3.2%) stores a type, an address and two
function pointers for each operand, `ReadSource` and `WriteDestination` then
switch on the type and call through the pointer. Every flag of the status
register is updated in memory by itself. Replacing only the switches by a table
of 65,536 bytes gives 1.011×, so the cost is in the operand records, not in
finding the instruction. What could reach further is handlers specialised by
size and addressing mode for the common opcodes. 64 opcodes are 77 to 87% of
all instructions.
*Risk:* cycles, order of accesses and the aborts of patch 0001 must survive.
`m1:cpu:exact` and `m1:cpu:fuzz` cover that well.

**Wait loops, same file.** New in this profile. 41% of the instructions of
Combat Cars are `bra.s *` (60FE). 53% in Lemmings are two loops of `btst` or
`tst.b` with `bne`, 23% in OutRun one of `tst.b` with `beq`. The trial
remembers the registers at a short backward branch. If they are the same the
next time and only ROM and work RAM were read, it counts whole rounds up to
the end of the slice. The gain is below the instruction share because these
instructions are cheap and each of the 475 slices has to find the loop again.
*Risk:* it rests on nothing else changing memory or interrupts within a slice.
That holds today because the Z80 only runs from a 68000 callback or between
slices. Loops that poll a VDP or I/O port are not touched. Costs 0.9% on
`stage`, which has no such loop.

**3. FM, `fm-operator.c`, `fm-channel.c`, `fm.c`.** `FM_OutputSamples` makes
889 samples of 24 operators whatever sounds: 21,328 calls of
`FM_Operator_Process`, each with phase, envelope state machine, a sine and a
power table. 57% of them return 0 because the attenuation shifts everything
out, 40% are idle, with their envelope run out. The trial returns early for both. Further:
handle a channel with four idle operators at once, and generate per channel
over a batch instead of per sample over all channels, between two register
writes.
*Risk:* `countdown`, `cycle_counter`, `delta_index` and `position` must advance
as before, or a later note differs. CSM and the LFO change operators within a
batch.

**4. Direct ROM and RAM access, `clown68000.c`, `bus-main-m68k.c`.** Every
68000 access calls a function pointer with six arguments. `M68kReadCallback`
builds a time stamp and calls `M68kReadCallbackWithCycleWithDMA`, which
switches on address / 0x200000, tests cartridge and external RAM, and works out
the bank. 99.0% of 19,738 reads and 89% of 2,742 writes are ROM or work RAM and
need none of it. The trial gives the interpreter pointers to both.
*Risk:* bank switching (the trial reads the bank register each time), external
RAM above 2 MiB, Mega CD (no pointers there), and M4's mappers, which must
take the callback or change the pointers. `Clown68000_ReadWriteCallbacks`
grows, so `checks/cpu` has to fill the new fields or it tests only the slow path.

**5. Z80 interpreter, `clownz80/source/interpreter.c`.** 6,211 instructions.
Metadata is already precomputed. What is left: `DecodeInstruction` runs four
switches for each instruction, `ReadOperand` and `WriteOperand` switch over 25
operands. A switch on opcode with the common register loads, `INC`, `DEC`,
`JR` and `DJNZ` written out would avoid both. Not tried.
*Risk:* medium. The suite covers every opcode, `R` and cycles included.

**6. PSG and filters, `psg.c`, `low-pass-filter.c`.** 3,732 samples, four
channels, each sample loading and storing the countdown. 89% of the channel
samples are at zero volume. The trial writes runs between two edges and takes
most of the 0.022 ms. The filter (0.024 ms) divides by a constant for every
sample. It is recursive with truncation, so it cannot be vectorised without
changing the sound.

**7. Sync, `bus-common.c`, `sync.c`, `bus-z80.c`.** 475 `DoCycles` calls and
705 `SyncFM` calls, for Z80 reads of the FM status and writes to it. `SyncCPUCommon`
does two rounds for each Z80 instruction. Little to gain, and it decides the
interleaving of the CPUs, so the risk is high.

**8. Z80 bus, `bus-z80.c`.** 13,041 reads through two functions and a switch.
At least 93% are Z80 RAM. The trial reads it directly and gains as much as the upper
end of the profile's range.

## The trials together

Five trials each, builds in turn every 100 frames, ms/frame saved and gain
(fastest and slowest trial):

| Build | Recordings | combat-cars | lemmings | outrun | stage |
|---|---|---:|---:|---:|---:|
| shipped, ms/frame | 0.866 | 0.902 | 0.792 | 0.885 | 0.792 |
| `idle-loops` | 1.033× (1.028 to 1.034) | 1.026× | 1.069× | 1.006× | 0.991× |
| `direct-bus` | 1.094× (1.092 to 1.098) | 1.072× | 1.132× | 1.100× | 1.056× |
| `opcode-table` | 1.011× (1.008 to 1.015) | 1.012× | 1.011× | 1.011× | 1.005× |
| `fm-quiet` | 1.031× (1.027 to 1.034) | 1.027× | 1.041× | 1.030× | 1.040× |
| `psg-runs` | 1.020× (1.018 to 1.024) | 1.023× | 1.021× | 1.019× | 1.025× |
| `tile-rows` | 1.080× (1.074 to 1.084) | 1.105× | 1.069× | 1.050× | 0.992× |
| `z80-direct` | 1.029× (1.026 to 1.034) | 1.029× | 1.036× | 1.024× | 1.020× |
| `together` | 1.323× (1.320 to 1.330) | 1.321× | 1.380× | 1.279× | 1.149× |

`together` is all seven in one module. The gains almost multiply: the product
is 1.335×. In a second run, with the flags on top:

| Build | Recordings | combat-cars | lemmings | outrun | stage |
|---|---|---:|---:|---:|---:|
| shipped, ms/frame | 0.846 | 0.877 | 0.772 | 0.870 | 0.769 |
| `lto-simd` | 1.047× (1.047 to 1.051) | 1.044× | 1.063× | 1.046× | 1.028× |
| `together` | 1.325× (1.321 to 1.331) | 1.318× | 1.387× | 1.285× | 1.145× |
| `together-lto-simd` | 1.367× (1.363 to 1.371) | 1.362× | 1.445× | 1.305× | 1.156× |

`together-lto-simd` came from a throwaway script: `together.patch` compiled with
the `lto-simd` flags. `build.py` has no option for that.

Every trial alone, `together` and `together` with the flags matched the oracle on 8
of 8 cases, 21,526 frames, all seven streams (`lab/check_lab.js`).

## Compiler flags

Gain over the shipped `-O2`, five trials, builds in turn, eight cases:

| Flags | Bytes | Recordings | combat-cars | lemmings | outrun | stage | faults | Oracle |
|---|---:|---|---:|---:|---:|---:|---:|---|
| `-O3` | 271,461 | 0.997× (0.995 to 1.000) | 0.999× | 1.000× | 0.994× | 0.995× | 0.992× | 8 of 8, 7 streams |
| `-O2 -flto` | 251,709 | 1.034× (1.033 to 1.039) | 1.036× | 1.037× | 1.035× | 1.015× | 0.999× | 8 of 8, 7 streams |
| `-O2 -msimd128` | 259,196 | 1.014× (1.014 to 1.019) | 1.016× | 1.021× | 1.009× | 1.014× | 1.016× | 8 of 8, 7 streams |
| `-O2 -flto -msimd128` | 261,487 | 1.049× (1.048 to 1.055) | 1.047× | 1.061× | 1.045× | 1.031× | 1.020× | 8 of 8, 7 streams |
| `-O3 -flto` | 263,074 | 1.035× (1.034 to 1.037) | 1.034× | 1.036× | 1.034× | 1.015× | 1.000× | 8 of 8, 7 streams |
| `-O3 -flto -msimd128` | 274,928 | 1.049× (1.048 to 1.053) | 1.049× | 1.057× | 1.046× | 1.028× | 1.020× | 8 of 8, 7 streams |

**Use `-O2 -flto -msimd128`.** It was faster than the shipped build in every
trial of every case, and the module grows by 1.4%. `-flto` alone gives 1.034×
and a module 2.4% smaller, and is the choice if a browser without Wasm SIMD
matters. `-O3` gives nothing, alone or on top. `SHIPPED` in `build.py` was not
changed. With these flags the names-kept build is still the stripped one plus
names, so the check in `build.py --lab` keeps working.

## Throughput

Five trials, median with the fastest and slowest:

| Case | Frames | ms/frame | frames/s | Real time | p95 block |
|---|---:|---:|---:|---:|---:|
| stage | 600 | 0.784 (0.780 to 0.787) | 1,275 | 21.3× | 0.795 |
| stage-pal | 300 | 0.841 (0.838 to 0.845) | 1,189 | 23.8× | 0.854 |
| stage-interlace | 300 | 1.031 (1.024 to 1.033) | 970 | 16.2× | 1.039 |
| faults | 300 | 0.467 (0.464 to 0.469) | 2,140 | 35.7× | 0.490 |
| combat-cars | 8,770 | 0.882 (0.876 to 0.886) | 1,133 | 18.9× | 1.109 |
| lemmings | 5,556 | 0.789 (0.781 to 0.792) | 1,267 | 21.1× | 0.852 |
| outrun | 5,100 | 0.880 (0.879 to 0.884) | 1,136 | 19.0× | 0.914 |
| quackshot | 600 | 0.607 (0.603 to 0.607) | 1,649 | 27.5× | 0.683 |

The served page, `lab/bench_player.js`, 85 seconds of play:

| Case | fps | Tick mean | p95 | p99 | max | Underruns | Main thread busy |
|---|---:|---:|---:|---:|---:|---:|---:|
| outrun | 59.94 | 1.07 ms | 1.42 | 2.06 | 3.00 | 0 | 8.4% |
| combat-cars | 59.94 | 0.97 ms | 1.32 | 1.98 | 2.52 | 0 | 7.8% |

## Counters

Means per frame, `node lab/count.js`:

| | combat-cars | lemmings | outrun | stage | faults |
|---|---:|---:|---:|---:|---:|
| `Clown68000_DoCycles` entries | 484.9 | 453.1 | 482.0 | 482.4 | 487.0 |
| 68000 instructions | 12,036 | 7,466 | 10,414 | 8,122 | 735 |
| `instruction_aborted` set | 0.0 | 0.0 | 0.0 | 0.0 | 8.4 |
| 68000 reads | 18,023 | 19,827 | 22,589 | 12,977 | 1,399 |
| of those from the instruction stream | 15,472 | 14,974 | 14,758 | 11,394 | 1,037 |
| 68000 writes | 1,452 | 4,530 | 3,014 | 1,704 | 385 |
| DMA reads | 414 | 2,157 | 576 | 676 | 0 |
| Z80 instructions | 6,602 | 5,576 | 6,232 | 5,584 | 0 |
| Z80 reads | 13,628 | 12,343 | 12,793 | 14,875 | 0 |
| Z80 writes | 338 | 794 | 745 | 146 | 0 |
| `SyncFM` calls | 656 | 1,012 | 452 | 71 | 1 |
| FM samples | 889 | 889 | 889 | 889 | 889 |
| Operator calls that return 0, of 24 a sample | 14,335 | 11,819 | 9,083 | 14,571 | 21,328 |
| Idle operators | 7,152 | 10,202 | 9,031 | 14,426 | 21,328 |
| PSG channel samples at zero volume, of 4 × 3,732 | 14,928 | 10,800 | 13,177 | 7,993 | 11,196 |
| Lines drawn | 318 | 224 | 224 | 224 | 224 |
| Lines without a sprite | 255 | 78 | 75 | 3 | 224 |
| Tile rows drawn | 24,185 | 14,713 | 18,175 | 18,752 | 15,232 |
| Empty tile rows | 12,296 | 9,831 | 7,897 | 258 | 15,232 |

`instruction_aborted` is set in no frame of the three recordings, once in 600
frames of QuackShot and 2,506 times in 240 of the 300 frames of `faults`.

Where the 68000 goes, share of its reads and writes:

| | combat-cars | lemmings | outrun | All three |
|---|---:|---:|---:|---:|
| Reads, ROM | 86.71% | 76.68% | 68.61% | 78.39% |
| Reads, work RAM | 11.43% | 23.26% | 30.56% | 20.58% |
| Reads, VDP ports | 1.78% | 0.01% | 0.82% | 0.99% |
| Reads, Z80 area | 0.01% | 0.00% | 0.00% | 0.01% |
| Reads, I/O ports | 0.04% | 0.01% | 0.00% | 0.02% |
| Reads, control | 0.03% | 0.03% | 0.01% | 0.02% |
| Writes, ROM | 0.00% | 0.00% | 0.00% | 0.00% |
| Writes, work RAM | 89.17% | 98.03% | 73.55% | 88.85% |
| Writes, VDP ports | 9.21% | 1.66% | 26.27% | 10.56% |
| Writes, Z80 area | 0.59% | 0.02% | 0.07% | 0.17% |
| Writes, I/O ports | 0.70% | 0.06% | 0.02% | 0.20% |
| Writes, control | 0.31% | 0.24% | 0.11% | 0.22% |

"Control" is bus request, reset and the other registers from 0xA11000. Reads
from the instruction stream (opcodes, extension words, immediates) are 77% of
all reads. A data read within 4 bytes of the program counter would be counted
as one.

## Ablation

One part off in each build, time saved, five trials, builds in turn:

| Off | Recordings | combat-cars | lemmings | outrun | stage |
|---|---|---:|---:|---:|---:|
| FM synthesis | 0.148 (0.145 to 0.151) | 0.148 | 0.149 | 0.149 | 0.144 |
| PSG synthesis | 0.022 (0.020 to 0.026) | 0.020 | 0.026 | 0.025 | 0.027 |
| Low-pass filters | 0.024 (0.022 to 0.028) | 0.026 | 0.026 | 0.023 | 0.026 |
| Resampling and mix | 0.009 (0.006 to 0.011) | 0.011 | 0.008 | 0.008 | 0.009 |
| Rendering and conversion | 0.282 (0.280 to 0.286) | 0.336 | 0.209 | 0.270 | 0.278 |
| of that, conversion to RGBA | 0.037 (0.034 to 0.041) | 0.048 | 0.028 | 0.031 | 0.032 |
| All of it at once | 0.474 (0.471 to 0.478) | 0.523 | 0.410 | 0.466 | 0.472 |

The parts add up to 0.485 ms, all at once saves 0.474.

## Profiles

Share of samples in %, three recordings:

| | 68000 | 68000 bus | Z80 | Z80 bus | Sync | Video | VDP ports | FM | PSG | Filter | Wrapper |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Shipped | 22.7 | 7.7 | 10.7 | 1.4 | 3.0 | 31.3 | 1.5 | 17.9 | 3.0 | 0.0 | 0.7 |
| Shipped, split | 22.5 | 8.0 | 10.5 | 1.2 | 3.3 | 31.2 | 1.5 | 17.8 | 3.0 | 0.3 | 0.7 |
| Shipped, split, V8 inlining off | 23.2 | 10.9 | 11.1 | 3.3 | 4.5 | 23.0 | 1.4 | 15.1 | 1.9 | 2.0 | 3.5 |
| Native, macOS `sample` | 18.9 | 10.8 | 8.4 | 3.6 | 2.4 | 28.0 | 1.1 | 16.1 | 2.6 | 2.7 | 5.1 |

Top functions, shipped: `Clown68000_DoCycles` 14.4, `RenderTilePair` 14.2,
`FM_Operator_Process` 12.3, `ClownZ80_DoInstruction` 8.2,
`RenderForegroundAndSpritePlanes` 7.8, `RenderScrollPlane` 6.8,
`M68kReadCallbackWithCycleWithDMA` 6.5, `DecodeOpcode` 4.2,
`DecodeAddressMode` 3.2, `FM_OutputSamples` 2.9, `VDP_EndScanline` 2.5,
`PSG_Update` 2.3, `FM_Channel_GetSample` 2.2.

### Where the methods disagree

- **Filter: 0% in the default profile, 2.9% by ablation.** V8 inlines it into
  its caller and the sampler charges the caller: the FM and PSG callbacks, and
  even `ClownMDEmu_Iterate`. PSG and filter together are 3.0% profiled and 5.4%
  ablated. The table uses the ablation.
- **RGBA conversion: 0% profiled, 4.3% ablated, 2.9% with inlining off.** Same
  cause, charged to the renderer. Video with conversion is 31.3% profiled and
  32.7% ablated.
- **Mixing: 0.7% profiled for the whole wrapper, 1.0% ablated.** Within
  the error of both.
- **Bus callbacks: 7.7% to 10.9%.** V8 inlining again. The trial patch saves
  0.074 ms, 8.5% of the frame, which it could not do if the lower figure were
  the whole cost. Part of the saving is counted under "68000".
- **M1's predictions held.** Its outline build gave 0.24 ms for video, 0.19 for
  the 68000 and 0.14 for FM. Now it is 0.28 with conversion, 0.20 and 0.15.

## Method

As in [M1](m1-results.md#method): fresh page for each trial, warm-up on a
throwaway instance, then a replay from boot with the builds in turn every 100
frames and the order rotating. The first trial compares every frame with the
native oracle, all trials every block end. Nothing is compared across runs.

- **Machine.** Apple M1 Max, Darwin 27.2, Chrome 159.0.8154.113 headless,
  Node 25.6.1. Shipped module 257,850 bytes, SHA-1 `c13eb1327aed`.
- **It was busy.** Load average 8 to 37 on ten cores, kept for every trial in the data. Compilers and Node checks of this
  package ran during the throughput and ablation runs.
- **Profile.** Four captures a case, two at 173 and two at 263 µs. The
  build is the shipped module byte for byte plus names, which `build.py --lab`
  asserts against `build/site/player.wasm`.

## How the measurement builds are made

`build.py --lab` compiles three sets into `build/lab`:

| Names | Sources |
|---|---|
| `named`, `split`, `count`, `no-*`, `cpu-only`, flags such as `lto-simd` | what ships plus `lab/instrument.patch` |
| `sjlj`, `sjlj-*`, `shim*` | the unpatched core plus `lab/instrument-m1.patch`: M1's baseline |
| `outline*` | the same plus `lab/outline.patch` |

`build.py --lab --trial A.patch --trial B.patch` builds one module for each
patch from the shipped sources plus that patch alone, for `lab/bench.js
--builds site,A,B`. `lab/check_lab.js A B` judges them like
`m1:check -- --trial`.

**For whoever writes the next patch.** The hooks are macros from
`lab/instrument.h` that vanish without a `LAB_` define. If a patch moves the
code they sit in, `npm run m1:lab` stops:

1. `python3 lab/instrument.py open` applies what still fits and lists the rest.
2. Put the rest back by hand in `build/instrument/hooks`, delete the `.rej` files.
3. `python3 lab/instrument.py save` writes the patch again.
4. `npm run m1:build && npm run m1:lab && node lab/count.js`.

`count.js` compares instructions, aborts, and reads and writes by area with
the unpatched core and fails on a difference. A new direct path to memory needs a
`LAB_BUS` of its own, otherwise its accesses go missing there. A patch that
skips work on purpose, like `idle-loops`, changes these counts for good and
needs that comparison relaxed. All seven trials leave the hooks applying, but
with `direct-bus` `count.js` fails as described.

## Limits

- One machine, one browser, three commercial games, Combat Cars at 45%. No
  phone. Small cores may rank this differently.
- Shares of 68000, Z80, buses, sync and ports rest on the sampler. They cannot
  be switched off without changing the game.
- The trials are not finished patches. They passed the trace check, and the
  seven together pass `checks/cpu/run.py --exact`. But the CPU suites do not
  fill the new callback fields, so that run says nothing about direct access or
  skipped loops.
- `tile-rows` assumes a little-endian host, as Wasm is. The native oracle would
  need the same.
- `faults` and the short generated cases have few samples in the profile.

## Reproduce

```sh
export WASI_SDK_PATH=/absolute/path/to/wasi-sdk
npm run m1:build && npm run m1:lab
npm run m1:bench -- --save m5-data/throughput
npm run m1:bench -- combat-cars lemmings outrun stage --builds site,no-fm,no-psg,no-filter,no-mix,no-video,no-convert,cpu-only
npm run m1:bench -- --builds site,o3,lto,simd,lto-simd,o3-lto,o3-lto-simd
npm run m1:profile -- --builds named,split --rounds 4
npm run m1:profile -- --builds split --flags=--no-wasm-inlining
node lab/count.js && node lab/profile_native.js
node lab/check_lab.js lto-simd
python3 build.py --lab --trial lab/trials/direct-bus.patch
npm run m1:bench -- outrun --builds site,direct-bus
```

Raw data is in [m5-data](m5-data/).

## Note, 2026-12-23: after M5

[M5](m5.md) has built all of the above but the renderer. The numbers on this page are
those of the build before it, and some commands now mean something else:

- `count.js`, `sjlj-native` and the lab builds named `sjlj`, `shim` and `outline` use the
  oracle's sources, the pristine core plus `COMPAT`, where they used the pristine core.
  Since M4 that is what "unchanged" is measured against.
- `site` has the flags of `lto-simd`. The builds `o2`, `lto`, `simd` and
  `o3-lto-simd` show what each flag does now. `o3`, `o3-lto` and `lto-simd` are gone.
- `count.js` allows for `0006-wait-loops`: its hooks count the skipped rounds, too.
- With link-time optimisation `m1:profile` cannot tell the filters from FM and
  PSG. Add `--builds split`.
- Of the trials only `tile-rows` and `opcode-table` still apply. The others are in
  `patches/`, as finished patches or in part.
- `python3 build.py --lab --steps` builds one module for every step of `PATCHES`.
- The renderer's patches, `0020` and `0021`, and what was measured for them are in
  `m5-renderer.md`. `0020` replaces the `tile-rows` trial.
