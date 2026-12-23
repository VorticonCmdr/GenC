# M1: where frame time goes

**The largest cost is not emulation. It is the machine code the compiler
makes for the 68000 loop because that loop sits in the function that calls
`setjmp`.** It takes 0.47 of 1.31 ms per frame, 36%, on three recordings in
Chrome. The `setjmp` calls themselves cost about 0.005 ms. Moving the loop
into its own function recovers 99% of the loss and keeps every exception.

Combat Cars, Lemmings and OutRun, 19,426 frames, each frame counting once.
Shipped module, Chrome 159, Apple M1 Max:

| | Part | ms/frame | Share | Basis |
|---:|---|---:|---:|---|
| 1 | Slow 68000 loop caused by `setjmp` | 0.47 | 36% | Paired builds with and without |
| 2 | VDP rendering | 0.24 | 18% | Ablation, profile agrees |
| 3 | 68000 interpreter itself | 0.19 | 14% | Profile without cost 1 |
| 4 | YM2612 (FM) | 0.14 | 11% | Ablation, profile agrees |
| 5 | Z80 interpreter | 0.09 | 7% | Profile without cost 1 |
| 6 | 68000 bus callbacks | 0.07 to 0.09 | 5 to 7% | Profile, depends on inlining |
| 7 | PSG 0.02 and its and the FM's low-pass filter 0.02 | 0.04 | 3% | Ablation |
| 8 | Palette to RGBA in the wrapper | 0.03 | 3% | Ablation |
| 9 | Sync and scheduling | 0.02 to 0.04 | 2 to 3% | Profile, depends on inlining |
| 10 | Z80 bus callbacks | 0.01 to 0.03 | 1 to 2% | Profile, depends on inlining |
| 11 | VDP ports and DMA | 0.01 | 1% | Profile |
| 12 | Resampling and mixing in the wrapper | 0.006 | 0.4% | Ablation |

## Recommended order of work

"Ceiling" is the throughput gain if the part cost nothing, against the
0.847 ms/frame that remains after step 1. Real gains will be smaller.

| | Work | Measured basis |
|---:|---|---|
| M2, first | Apply [`lab/outline.patch`](../lab/outline.patch): the instruction loop in a function of its own | 1.31 to 0.85 ms, 1.55×. Faster in all 975 paired blocks. Module 401 to 253 KiB |
| M2, then | Replace `longjmp` with a flag | At most 0.005 ms more. The reason to do it is browsers without exception handling, not speed. A check per instruction runs 7,500 to 12,000 times a frame and must cost less than that |
| M2, with it | Turn on `-flto` | 2.8 to 3.3% on the recordings on top of the outline patch |
| M5, 1 | Scanline renderer: `RenderTilePair`, then the sprite and plane merge | 0.24 ms, ceiling 1.39× |
| M5, 2 | FM operators. All 24 run for 889 samples a frame whether they sound or not | 0.14 ms, ceiling 1.20× |
| M5, 3 | 68000 decode and addressing: `DecodeOpcode` and `DecodeAddressMode` are 7 of its 22 points | 0.19 ms, ceiling 1.29× |
| M5, 4 | Direct reads from ROM and RAM. They are 98 to 99.9% of all 68000 reads on the recordings | 0.07 to 0.09 ms, ceiling 1.09 to 1.12× |
| M5, 5 | PSG synthesis and filter at 224 kHz | 0.04 ms, ceiling 1.05× |

Two candidates named in the plan have little to give. Fewer sync slices act
on 0.02 to 0.04 ms. Cheaper PSG *resampling* acts on 0.006 ms: the cost is in
generating and filtering 3,732 PSG samples a frame, not in resampling them.

## Throughput of the shipped module

Uncapped, five trials, median with the fastest and slowest trial. Page,
worker and Node took turns within every trial.

| Case | Frames | Page ms/frame | frames/s | Real time | p95 block | Worker | Node 25.6 | First 60 frames |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| combat-cars | 8,770 | 1.338 (1.322 to 1.341) | 747 | 12.5× | 1.644 | 1.342 | 1.434 | 1.63 |
| lemmings | 5,556 | 1.163 (1.159 to 1.165) | 860 | 14.3× | 1.319 | 1.165 | 1.216 | 1.98 |
| outrun | 5,100 | 1.385 (1.376 to 1.395) | 722 | 12.0× | 1.423 | 1.392 | 1.464 | 1.88 |
| quackshot, black screen | 600 | 1.218 (1.213 to 1.224) | 821 | 13.7× | 1.478 | 1.219 | 1.284 | 1.97 |
| stage | 600 | 1.184 (1.179 to 1.192) | 845 | 14.1× | 1.206 | 1.202 | 1.436 | 1.63 |
| stage-pal | 300 | 1.300 (1.290 to 1.312) | 769 | 15.4× | 1.322 | 1.316 | 1.448 | 1.78 |
| stage-interlace | 300 | 1.405 (1.395 to 1.411) | 712 | 11.9× | 1.424 | 1.408 | 1.467 | 1.90 |
| faults | 300 | 0.609 (0.601 to 0.610) | 1,641 | 27.4× | 0.677 | 0.611 | 0.628 | 0.81 |

A worker is not measurably different from a page: 0.1 to 0.4% slower on the
recordings, with overlapping trials. Node is secondary data. Its spread was
large on the short cases, up to 1.24 to 1.79 ms on `stage`. The last column
is a new module before V8 has optimised it.

## What `setjmp` costs

`shim` is the same source with a `setjmp` that returns 0 and a `longjmp` that
traps, built without exception handling. `outline` keeps `setjmp` and
exception handling and only applies `lab/outline.patch`. Five trials, all
three builds in turn on the same 100 frames. Ranges are over trials.

| Case | Shipped | Shim | Gain | Outline | Gain |
|---|---:|---:|---:|---:|---:|
| combat-cars | 1.339 | 0.871 | 1.535× (1.529 to 1.538) | 0.880 | 1.522× (1.518 to 1.527) |
| lemmings | 1.174 | 0.766 | 1.533× (1.530 to 1.536) | 0.771 | 1.524× (1.523 to 1.525) |
| outrun | 1.409 | 0.870 | 1.624× (1.616 to 1.628) | 0.876 | 1.613× (1.607 to 1.618) |
| stage | 1.157 | 0.763 | 1.516× (1.512 to 1.519) | 0.775 | 1.499× (1.492 to 1.512) |
| stage-pal | 1.263 | 0.815 | 1.548× (1.541 to 1.565) | 0.821 | 1.542× (1.527 to 1.547) |
| stage-interlace | 1.389 | 0.996 | 1.391× (1.381 to 1.405) | 1.003 | 1.387× (1.378 to 1.413) |
| faults | 0.609 | traps | | 0.468 | 1.302× (1.293 to 1.320) |
| quackshot | 1.249 | traps | | 0.604 | 2.070× (2.062 to 2.072) |

The shim is valid on six cases. Those raise no exception through `longjmp` in
any frame, and every frame of video, audio and work RAM matched the oracle.
`faults` jumps 2,506 times in 240 of its 300 frames. QuackShot jumps once in
600 frames, which is enough.

**Why the loop is slow.** A `longjmp` could return into the function that
called `setjmp` from any call in it, so the compiler has to keep every live
value recoverable at every call. The interpreter loop has about 300 calls.
The compiled `Clown68000_DoCycles` has:

| | Shipped | Shim |
|---|---:|---:|
| Wasm instructions | 80,636 | 20,821 |
| `local.get`, `set` and `tee` | 48,008 | 7,414 |
| Locals | 94 | 19 |

Three observations rule out the call itself. The loop is entered only 453 to
547 times a frame, so the loss would be 0.8 to 1.3 µs an entry. `outline`
makes the same `setjmp` calls and is 0.5 to 8.6 µs *per frame* slower than
the shim in the recordings' trials. And the gap persists in Node with
`--no-liftoff` (1.56×) and `--liftoff-only` (1.46×), one trial each, so it is
not a missing V8 optimisation tier.

`lab/outline.patch` is a trial and is not enabled. It passed
`npm run m1:check -- --trial` (8 of 8 cases, seven streams) and
`checks/cpu/run.py --exact` (every outcome identical to the unmodified core).
It still needs exception handling in the browser.

## How often things happen

Means per frame, from `lab/count.js`:

| | combat-cars | lemmings | outrun | stage | faults |
|---|---:|---:|---:|---:|---:|
| `Clown68000_DoCycles` entries, one `setjmp` each | 484.9 | 453.1 | 482.0 | 482.4 | 487.0 |
| 68000 instructions | 12,036 | 7,467 | 10,414 | 8,122 | 735 |
| 68000 bus reads | 18,023 | 19,827 | 22,589 | 12,977 | 1,399 |
| of those from ROM or work RAM | 98.1% | 99.9% | 99.2% | 99.8% | 99.9% |
| 68000 bus writes | 1,452 | 4,530 | 3,014 | 1,704 | 385 |
| DMA reads through the same function | 414 | 2,157 | 576 | 676 | 0 |
| Z80 instructions | 6,602 | 5,576 | 6,233 | 5,584 | 0 |
| Z80 bus reads | 13,628 | 12,343 | 12,793 | 14,875 | 0 |
| Z80 bus writes | 338 | 794 | 745 | 146 | 0 |
| FM batches, for 889 stereo samples | 329 | 498 | 315 | 60 | 1 |

The most entries in one NTSC frame were 488, two for each visible line and one
for the others. PAL reached 553.

## Audio and video

Ablation: each part switched off in a build of its own, three trials, all
eight builds in turn. The value is the time saved, median with range over
trials. The streams the part does not feed still matched the oracle.

| Switched off | combat-cars | lemmings | outrun | stage |
|---|---:|---:|---:|---:|
| FM synthesis | 0.139 (0.133 to 0.141) | 0.146 (0.145 to 0.147) | 0.147 (0.142 to 0.152) | 0.143 (0.141 to 0.147) |
| PSG synthesis | 0.015 (0.014 to 0.018) | 0.023 (0.023 to 0.026) | 0.021 (0.021 to 0.031) | 0.018 (0.016 to 0.029) |
| Low-pass filters | 0.021 (0.010 to 0.022) | 0.023 (0.022 to 0.025) | 0.025 (0.025 to 0.026) | 0.021 (0.018 to 0.022) |
| Resampling and mix | 0.004 (0.004 to 0.005) | 0.004 (0.004 to 0.007) | 0.007 (0.005 to 0.017) | 0.008 (0.005 to 0.011) |
| **Audio, sum** | **0.18, 13%** | **0.20, 17%** | **0.20, 14%** | **0.19, 16%** |
| Rendering and conversion | 0.324 (0.318 to 0.332) | 0.206 (0.205 to 0.206) | 0.261 (0.254 to 0.264) | 0.283 (0.277 to 0.285) |
| of that, conversion to RGBA | 0.043 (0.043 to 0.044) | 0.025 (-0.047 to 0.026) | 0.032 (0.032 to 0.033) | 0.025 (0.022 to 0.028) |
| **Video share** | **24%** | **17%** | **19%** | **24%** |
| All of it at once | 0.516 | 0.405 | 0.458 | 0.473 |

The parts add up to what switching everything off saves, within 0.015 ms on
these four. So 1.18 to 1.39 ms splits into 13 to 17% audio, 17 to 24% video
and the rest CPUs, buses and scheduling. One of three Lemmings trials ran
slower without the conversion, so that range includes a negative value.

After the outline patch the same milliseconds are about 23% audio and 32%
video.

## Compiler flags

Gain over the row's own baseline, three trials, builds in turn:

| Baseline and flag | combat-cars | lemmings | outrun | stage |
|---|---:|---:|---:|---:|
| Shipped, `-O3` | 1.013× | 1.022× | 1.016× | 1.001× |
| Shipped, `-flto` | 1.121× | 1.111× | 1.126× | 1.075× |
| Shipped, `-msimd128` | 1.005× | 1.009× | 1.001× | 1.009× |
| Shim, `-O3` | 0.997× | 0.998× | 0.994× | 0.998× |
| Shim, `-flto` | 1.025× | 1.028× | 1.028× | 1.012× |
| Shim, `-msimd128` | 1.012× | 1.019× | 1.008× | 1.006× |
| Outline, `-flto` | 1.028× | 1.029× | 1.033× | 1.016× |

No trial of `-flto` was slower than its baseline on these cases. On `faults`
it was 1% slower with the outline patch. `-O3` has no
effect once the loop is fixed. Autovectorisation is worth about 1%. All
outputs matched. With `setjmp`, `-flto` needs
`-Wl,-mllvm,-wasm-enable-sjlj,-mllvm,-exception-model=wasm`. Without that the
module links, runs, and throws on the first 68000 exception.

## The real page

`build/site` as served, driven by recorded pads for 85 seconds, measured from
a Chrome trace. The tick is the page's whole animation callback: emulation,
audio posting and painting.

| Case | fps | Tick mean | median | p95 | p99 | max | Underruns | Main thread busy |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| outrun | 59.93 | 1.63 ms | 1.63 | 1.88 | 3.20 | 3.52 | 0 | 12.3% |
| combat-cars | 59.95 | 1.48 ms | 1.51 | 1.97 | 3.05 | 4.58 | 0 | 11.5% |
| stage | 59.95 | 1.38 ms | 1.38 | 1.63 | 2.66 | 4.54 | 0 | 10.9% |

- None of 15,323 ticks came near the 16.7 ms budget. The mean uses 8 to 10%
  of it, the worst 27%. No animation frame was later than 25 ms.
- About 4% of ticks run no console frame and about as many run two. The audio
  clock and the display are not in step. That is the p99.
- `run_frame` alone averaged 1.50, 1.35 and 1.27 ms in a second run of each
  case, 1 to 8% more than uncapped. Painting and posting take the
  other 0.1 ms.
- The first second is not in the table. Its longest tick was 13 to 17 ms.

## Method

- **Machine.** Apple M1 Max, macOS (Darwin 27.2), Chrome 159.0.8154.113 headless
  through Playwright 1.66, Node 25.6.1. Shipped module SHA-1 `ba7f0915c18f`.
- **It was not idle.** Other work ran throughout: several Vite servers, two of
  them taking about a core each, a DOSBox, a conferencing service and two
  Java processes. A headless Android emulator, about one more core, started
  before the runs reported here and came and went during them. The load
  average was 6 to 29 on ten cores in the benchmarks and up to 40 in the page
  run. The data records it for every trial.
- So nothing is compared across runs. Builds alternate every 100 frames in
  the same page, places alternate within a trial, and the order rotates. An
  earlier page run and worker run on either side of the emulator's start were
  discarded and repeated this way. The shipped module's median for a case
  moved by up to 3% between runs, which is what comparing across them would
  have added.
- **Benchmark.** Each trial is a fresh page. Warm-up replays the case on a
  throwaway instance: in full in the first trial, for 3,000 frames in the
  others. Then a new
  instance replays every frame from boot, timed in blocks of 100. ms/frame is
  the whole replay divided by its frames.
- **A broken build cannot look good.** The native oracle runs first and must
  match the pinned hashes. The first trial compares video, audio and RAM on
  every warm-up frame, every trial compares them at each block end. A build
  without FM, presented as complete, was rejected at frame 1.
- **Profile.** Chrome's sampling profiler on `named.wasm`, which is the
  shipped module byte for byte plus a name section. Two captures a case at
  173 and 263 µs, one charge per sample to the innermost function. Functions
  map to subsystems by the source file they are written in.
- **Second opinions.** The same with one object per source file, so nothing is
  inlined across files. The same with V8's own inlining off. And macOS
  `sample` on the native oracle.

## Profiles compared

Shares in %, three recordings. The first two rows contain the slow loop.

| | 68000 | 68000 bus | Z80 | Z80 bus | Sync | Video | VDP ports | FM | PSG | Filter | Wrapper |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Shipped | 50.0 | 4.8 | 7.0 | 0.9 | 2.0 | 20.7 | 1.0 | 11.2 | 1.9 | 0.0 | 0.5 |
| Shipped, split, V8 inlining off | 46.7 | 7.0 | 8.0 | 2.3 | 3.1 | 16.0 | 1.0 | 10.5 | 1.3 | 1.5 | 2.4 |
| Outline | 22.4 | 7.7 | 10.7 | 1.4 | 3.3 | 32.0 | 1.5 | 17.2 | 3.0 | 0.0 | 0.6 |
| Outline, split | 22.3 | 7.8 | 10.4 | 1.2 | 2.3 | 31.7 | 1.5 | 17.9 | 3.0 | 1.4 | 0.6 |
| Outline, split, V8 inlining off | 23.7 | 11.0 | 11.2 | 3.3 | 4.5 | 22.8 | 1.4 | 14.6 | 1.8 | 2.0 | 3.4 |
| Native, macOS `sample` | 19.5 | 11.0 | 8.8 | 3.5 | 2.3 | 27.6 | 0.9 | 15.7 | 2.4 | 2.9 | 5.0 |

Top functions, shipped: `Clown68000_DoCycles` 45.4, `RenderTilePair` 9.4,
`FM_Operator_Process` 7.6, `ClownZ80_DoInstruction` 5.4,
`RenderForegroundAndSpritePlanes` 5.2, `RenderScrollPlane` 4.5,
`M68kReadCallbackWithCycleWithDMA` 4.1, `DecodeOpcode` 2.3.
Outline: `RenderTilePair` 14.7, `RunInstructions` (the loop) 14.3,
`FM_Operator_Process` 11.7, `ClownZ80_DoInstruction` 8.4,
`RenderForegroundAndSpritePlanes` 8.0, `RenderScrollPlane` 6.7,
`M68kReadCallbackWithCycleWithDMA` 6.6, `DecodeOpcode` 4.0,
`DecodeAddressMode` 3.2.

### Where the methods disagree

- **68000: 50% in Chrome, 20% native.** Both are right. Native code does not
  have the slow loop. Without it Chrome says 22%.
- **The exception cost is invisible in the profile.** `__wasm_setjmp` gets
  under 0.1% of samples. The cost is spread through `Clown68000_DoCycles`,
  and only the paired builds show it.
- **RGBA conversion: 0% in the default profile, 2.7% by ablation, 4.3%
  native.** V8 inlines `scanline_rendered` into the renderer and the sampler
  charges the renderer. With inlining off it appears, at 2.2%. Video plus
  conversion agrees: 20.7% profiled, 20.9% ablated.
- **PSG and filter: 1.9% profiled, 3.3% ablated.** Inlining again, this time
  into the scheduler. The ablation is used in the ranking.
- **Bus callbacks: 4.8 to 7.0% of the shipped module, 7.7 to 11.0% of the
  outline build.** V8 inlines part of them into the interpreter. Turning that
  off makes calls dearer than they are, and the recordings in the split builds
  11 to 31% slower. The truth lies between, hence the ranges in the ranking.
- **`faults` cannot be profiled.** With the sampler on it takes 1.25 ms
  instead of 0.61, and half of that is `__wasm_longjmp`. Its profile is in the
  data and is not used here.

## Limits

- One machine, one browser, headless. No phone, no headed run, no Firefox or
  Safari. Apple's cores may hide costs that a small core shows.
- Three commercial games. The averages weight Combat Cars at 45%.
- Splitting parts 1 and 3 assumes that the interpreter in the outline build is
  what the shipped one would cost without the defect.
- The shares for Z80, buses, sync and ports rest on the sampler alone. They
  cannot be switched off without changing what the game does.
- Ceilings assume every other cost stays put. None of the M5 items has been
  tried.
- Pads in the page run are pressed when the page reaches each recorded frame,
  up to a frame late, so play drifts from the recording. Frames are not
  compared with the oracle there.
- Hidden state (VRAM, CRAM, Z80 RAM, registers) was checked for the outline
  patch. The other lab builds were judged on video, audio and work RAM.

## Reproduce

```sh
export WASI_SDK_PATH=/absolute/path/to/wasi-sdk
npm run m1:build && npm run m1:lab
npm run m1:bench                                   # shipped module, all cases
npm run m1:bench -- outrun --builds site,shim,outline
npm run m1:bench -- --where page,worker,node
npm run m1:profile -- outrun --builds named,outline-named
node lab/count.js && node lab/profile_native.js    # the second needs macOS
node lab/bench_player.js outrun                    # the served page, about 3 minutes
```

Private ROMs are looked up as in [m1:check](m1-trace.md). Without them the
generated cases run. The builds are listed under `VARIANTS` in `build.py`.
None of them ships. Raw data is in [m1-data](m1-data/), and
`npm run m1:profile -- --read docs/m1-data/profile.json` prints a saved profile.
