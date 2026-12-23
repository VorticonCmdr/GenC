# M5: the renderer

Two neutral patches to `vdp.c` make a frame of the four recordings **1.195×
faster (0.630 to 0.527 ms)** on top of the CPU, sound and flag work of
[M5](m5.md), and **1.254× in widescreen (0.723 to 0.577 ms)**. No case got
slower. That module grows from 305,269 to 310,584 bytes.

The work was done and tested on the tree before `0002` to `0007` and the flags.
There it is 1.137× (0.838 to 0.737 ms), 1.180× in widescreen (0.928 to 0.787 ms),
and 294,161 to 295,692 bytes. All tables but the first are from that tree.

Measured 2026-12-23 in Google Chrome 159 headless on an Apple M1 Max, five
trials, builds and widths in turn every 100 frames. In brackets are the slowest
and the fastest trial. "Recordings" are Combat Cars, Lemmings, OutRun and
QuackShot, 25,966 frames, each frame counting once.

| With all of M5 | Before, ms | After, ms | Gain | Widescreen before | after | Gain |
|---|---:|---:|---:|---:|---:|---:|
| stage | 0.610 (0.604 to 0.613) | 0.523 (0.519 to 0.528) | 1.163× (1.159 to 1.169) | 0.699 (0.695 to 0.703) | 0.578 (0.576 to 0.586) | 1.207× (1.192 to 1.210) |
| stage-pal | 0.628 (0.623 to 0.631) | 0.564 (0.560 to 0.567) | 1.107× (1.103 to 1.127) | 0.727 (0.722 to 0.737) | 0.626 (0.622 to 0.632) | 1.161× (1.151 to 1.166) |
| stage-interlace | 0.823 (0.821 to 0.827) | 0.618 (0.613 to 0.621) | 1.334× (1.322 to 1.348) | 0.991 (0.990 to 0.997) | 0.708 (0.707 to 0.711) | 1.400× (1.393 to 1.409) |
| faults | 0.299 (0.293 to 0.303) | 0.202 (0.199 to 0.204) | 1.464× (1.452 to 1.525) | 0.392 (0.388 to 0.397) | 0.242 (0.233 to 0.243) | 1.624× (1.597 to 1.702) |
| banks | 0.538 (0.532 to 0.544) | 0.416 (0.411 to 0.422) | 1.289× (1.261 to 1.324) | 0.627 (0.621 to 0.640) | 0.455 (0.452 to 0.460) | 1.385× (1.364 to 1.403) |
| mouse | 0.542 (0.539 to 0.546) | 0.416 (0.413 to 0.421) | 1.303× (1.288 to 1.306) | 0.631 (0.626 to 0.634) | 0.453 (0.447 to 0.455) | 1.394× (1.375 to 1.406) |
| combat-cars | 0.690 (0.689 to 0.692) | 0.555 (0.553 to 0.556) | 1.243× (1.241 to 1.249) | 0.805 (0.804 to 0.807) | 0.616 (0.614 to 0.617) | 1.311× (1.303 to 1.312) |
| lemmings | 0.552 (0.552 to 0.554) | 0.471 (0.470 to 0.473) | 1.174× (1.172 to 1.176) | 0.634 (0.632 to 0.635) | 0.510 (0.510 to 0.512) | 1.241× (1.238 to 1.246) |
| outrun | 0.663 (0.660 to 0.666) | 0.567 (0.566 to 0.568) | 1.170× (1.166 to 1.176) | 0.748 (0.747 to 0.752) | 0.614 (0.612 to 0.614) | 1.222× (1.217 to 1.227) |
| quackshot | 0.588 (0.583 to 0.589) | 0.507 (0.500 to 0.509) | 1.157× (1.155 to 1.166) | 0.668 (0.663 to 0.669) | 0.553 (0.546 to 0.554) | 1.210× (1.204 to 1.215) |
| **Recordings** | 0.630 (0.627 to 0.630) | 0.527 (0.525 to 0.528) | 1.195× (1.194 to 1.196) | 0.723 (0.721 to 0.724) | 0.577 (0.575 to 0.578) | 1.254× (1.251 to 1.256) |
| **Generated** | 0.579 (0.578 to 0.579) | 0.467 (0.463 to 0.468) | 1.237× (1.236 to 1.250) | 0.681 (0.680 to 0.684) | 0.520 (0.518 to 0.523) | 1.310× (1.302 to 1.314) |

The tree before, and the same comparison with its flags:

| Standard width | Before, ms | After, ms | Gain | Gain with `-flto -msimd128` in both |
|---|---:|---:|---:|---:|
| stage | 0.770 (0.766 to 0.773) | 0.687 (0.684 to 0.689) | 1.121× (1.113 to 1.129) | 1.122× (1.118 to 1.132) |
| stage-pal | 0.827 (0.819 to 0.841) | 0.742 (0.739 to 0.752) | 1.115× (1.097 to 1.138) | 1.110× (1.094 to 1.119) |
| stage-interlace | 0.997 (0.982 to 1.004) | 0.786 (0.769 to 0.795) | 1.269× (1.255 to 1.293) | 1.270× (1.268 to 1.282) |
| faults | 0.452 (0.444 to 0.455) | 0.345 (0.343 to 0.354) | 1.303× (1.275 to 1.318) | 1.278× (1.269 to 1.318) |
| banks | 0.744 (0.731 to 0.748) | 0.616 (0.611 to 0.623) | 1.204× (1.194 to 1.214) | see below |
| mouse | 0.772 (0.770 to 0.775) | 0.646 (0.639 to 0.648) | 1.196× (1.190 to 1.212) | 1.197× (1.185 to 1.213) |
| combat-cars | 0.879 (0.877 to 0.881) | 0.745 (0.741 to 0.746) | 1.180× (1.176 to 1.184) | 1.182× (1.180 to 1.188) |
| lemmings | 0.766 (0.765 to 0.768) | 0.682 (0.682 to 0.683) | 1.123× (1.121 to 1.126) | 1.124× (1.119 to 1.128) |
| outrun | 0.859 (0.856 to 0.866) | 0.770 (0.767 to 0.778) | 1.119× (1.099 to 1.126) | 1.114× (1.101 to 1.124) |
| quackshot | 0.832 (0.822 to 0.833) | 0.748 (0.743 to 0.749) | 1.112× (1.106 to 1.114) | 1.111× (1.107 to 1.126) |
| **Recordings** | 0.838 (0.838 to 0.841) | 0.737 (0.735 to 0.739) | 1.137× (1.135 to 1.141) | 1.138× (1.135 to 1.146) |
| **Generated** | 0.761 (0.759 to 0.764) | 0.645 (0.641 to 0.646) | 1.180× (1.178 to 1.191) | 1.176× (1.173 to 1.187), without `banks` |

| Widescreen | Before, ms | After, ms | Gain | Gain with `-flto -msimd128` in both |
|---|---:|---:|---:|---:|
| stage | 0.861 (0.859 to 0.866) | 0.746 (0.742 to 0.752) | 1.157× (1.143 to 1.167) | 1.160× (1.157 to 1.171) |
| stage-pal | 0.932 (0.925 to 0.937) | 0.807 (0.803 to 0.818) | 1.156× (1.137 to 1.167) | 1.153× (1.123 to 1.161) |
| stage-interlace | 1.170 (1.159 to 1.180) | 0.877 (0.868 to 0.879) | 1.335× (1.325 to 1.348) | 1.331× (1.306 to 1.356) |
| faults | 0.542 (0.533 to 0.550) | 0.389 (0.372 to 0.390) | 1.398× (1.365 to 1.446) | 1.377× (1.342 to 1.412) |
| banks | 0.827 (0.817 to 0.828) | 0.651 (0.648 to 0.661) | 1.266× (1.252 to 1.274) | 1.272× (1.265 to 1.290) |
| mouse | 0.854 (0.852 to 0.858) | 0.679 (0.676 to 0.682) | 1.258× (1.250 to 1.270) | 1.267× (1.259 to 1.274) |
| combat-cars | 0.989 (0.987 to 0.992) | 0.804 (0.801 to 0.807) | 1.232× (1.225 to 1.234) | 1.240× (1.237 to 1.242) |
| lemmings | 0.844 (0.843 to 0.845) | 0.721 (0.720 to 0.724) | 1.170× (1.165 to 1.174) | 1.181× (1.176 to 1.186) |
| outrun | 0.943 (0.934 to 0.948) | 0.816 (0.810 to 0.823) | 1.156× (1.134 to 1.170) | 1.167× (1.146 to 1.176) |
| quackshot | 0.905 (0.902 to 0.910) | 0.794 (0.787 to 0.798) | 1.143× (1.133 to 1.150) | 1.146× (1.139 to 1.162) |
| **Recordings** | 0.928 (0.926 to 0.930) | 0.787 (0.782 to 0.789) | 1.180× (1.173 to 1.187) | 1.190× (1.184 to 1.197) |
| **Generated** | 0.864 (0.862 to 0.865) | 0.699 (0.697 to 0.702) | 1.236× (1.230 to 1.240) | 1.235× (1.219 to 1.240), without `banks` |

In this run the build before with the flags took 2.8 times as long on `banks` at
the standard width, in four trials of five. Alone, with one width per page, or
under another name in another position it did not (0.725 to 0.735 ms). So this is
the benchmark with eight consoles in a page, for a reason not found. The raw
numbers are in `renderer.json`. No other build in any of the saved runs varies by
more than 6%.

## Where the time went

One part switched off at a time in the build before, three trials, ms a frame:

| With all of M5 | Before, ms | After, ms | Gain | Widescreen before | after | Gain |
|---|---:|---:|---:|---:|---:|---:|
| stage | 0.610 (0.604 to 0.613) | 0.523 (0.519 to 0.528) | 1.163× (1.159 to 1.169) | 0.699 (0.695 to 0.703) | 0.578 (0.576 to 0.586) | 1.207× (1.192 to 1.210) |
| stage-pal | 0.628 (0.623 to 0.631) | 0.564 (0.560 to 0.567) | 1.107× (1.103 to 1.127) | 0.727 (0.722 to 0.737) | 0.626 (0.622 to 0.632) | 1.161× (1.151 to 1.166) |
| stage-interlace | 0.823 (0.821 to 0.827) | 0.618 (0.613 to 0.621) | 1.334× (1.322 to 1.348) | 0.991 (0.990 to 0.997) | 0.708 (0.707 to 0.711) | 1.400× (1.393 to 1.409) |
| faults | 0.299 (0.293 to 0.303) | 0.202 (0.199 to 0.204) | 1.464× (1.452 to 1.525) | 0.392 (0.388 to 0.397) | 0.242 (0.233 to 0.243) | 1.624× (1.597 to 1.702) |
| banks | 0.538 (0.532 to 0.544) | 0.416 (0.411 to 0.422) | 1.289× (1.261 to 1.324) | 0.627 (0.621 to 0.640) | 0.455 (0.452 to 0.460) | 1.385× (1.364 to 1.403) |
| mouse | 0.542 (0.539 to 0.546) | 0.416 (0.413 to 0.421) | 1.303× (1.288 to 1.306) | 0.631 (0.626 to 0.634) | 0.453 (0.447 to 0.455) | 1.394× (1.375 to 1.406) |
| combat-cars | 0.690 (0.689 to 0.692) | 0.555 (0.553 to 0.556) | 1.243× (1.241 to 1.249) | 0.805 (0.804 to 0.807) | 0.616 (0.614 to 0.617) | 1.311× (1.303 to 1.312) |
| lemmings | 0.552 (0.552 to 0.554) | 0.471 (0.470 to 0.473) | 1.174× (1.172 to 1.176) | 0.634 (0.632 to 0.635) | 0.510 (0.510 to 0.512) | 1.241× (1.238 to 1.246) |
| outrun | 0.663 (0.660 to 0.666) | 0.567 (0.566 to 0.568) | 1.170× (1.166 to 1.176) | 0.748 (0.747 to 0.752) | 0.614 (0.612 to 0.614) | 1.222× (1.217 to 1.227) |
| quackshot | 0.588 (0.583 to 0.589) | 0.507 (0.500 to 0.509) | 1.157× (1.155 to 1.166) | 0.668 (0.663 to 0.669) | 0.553 (0.546 to 0.554) | 1.210× (1.204 to 1.215) |
| **Recordings** | 0.630 (0.627 to 0.630) | 0.527 (0.525 to 0.528) | 1.195× (1.194 to 1.196) | 0.723 (0.721 to 0.724) | 0.577 (0.575 to 0.578) | 1.254× (1.251 to 1.256) |
| **Generated** | 0.579 (0.578 to 0.579) | 0.467 (0.463 to 0.468) | 1.237× (1.236 to 1.250) | 0.681 (0.680 to 0.684) | 0.520 (0.518 to 0.523) | 1.310× (1.302 to 1.314) |

"Lookup and rest" is what is left with all layers off, less the conversion: the
last pass through the lookup table, clearing two lines, and calls. Parts do not
quite add up, since a layer that is off also makes the others cheaper.

What the lines are like, means per frame at the standard width:

| | combat-cars | lemmings | outrun | quackshot | stage | stage-pal | stage-interlace |
|---|---:|---:|---:|---:|---:|---:|---:|
| Lines | 316 | 224 | 224 | 224 | 224 | 240 | 448 |
| of them without a sprite | 250 | 78 | 75 | 138 | 4 | 5 | 283 |
| with the display off | 30 | 19 | 8 | 20 | 0 | 0 | 0 |
| with shadow and highlight | 0 | 0 | 0 | 0 | 0 | 240 | 0 |
| in two spans, by the window | 0 | 0 | 0 | 0 | 192 | 0 | 384 |
| Window pixels | 0 | 0 | 0 | 8,275 | 22,528 | 12,274 | 45,056 |
| Tile rows | 24,089 | 14,673 | 18,164 | 17,067 | 18,752 | 16,221 | 37,504 |
| of them empty | 51% | 67% | 43% | 15% | 1% | 2% | 58% |
| Tile rows in widescreen | 33,266 | 21,232 | 25,084 | 23,588 | 25,920 | 23,899 | 51,840 |

No recording uses shadow and highlight, 128 KiB VRAM or the debug register. The
planes are the largest part of the renderer, so widescreen, which adds 38 to 47% more
tiles, costs mostly there.

## The patches

Each is applied on top of the one before. Gain of each alone, against its
predecessor in the same trial:

| | `0020`, standard | `0020`, widescreen | `0021`, standard | `0021`, widescreen |
|---|---:|---:|---:|---:|
| stage | 1.083× (1.079 to 1.088) | 1.108× (1.105 to 1.114) | 1.036× (1.028 to 1.038) | 1.042× (1.034 to 1.044) |
| stage-pal | 1.070× (1.057 to 1.088) | 1.091× (1.066 to 1.120) | 1.040× (1.011 to 1.041) | 1.046× (1.014 to 1.064) |
| stage-interlace | 1.201× (1.166 to 1.214) | 1.231× (1.215 to 1.259) | 1.064× (1.057 to 1.071) | 1.078× (1.064 to 1.110) |
| faults | 1.240× (1.194 to 1.258) | 1.306× (1.277 to 1.336) | 1.041× (1.022 to 1.079) | 1.065× (1.061 to 1.122) |
| combat-cars | 1.138× (1.135 to 1.140) | 1.172× (1.169 to 1.176) | 1.038× (1.038 to 1.045) | 1.049× (1.048 to 1.050) |
| lemmings | 1.096× (1.093 to 1.097) | 1.130× (1.126 to 1.132) | 1.022× (1.016 to 1.027) | 1.032× (1.025 to 1.037) |
| outrun | 1.100× (1.092 to 1.107) | 1.115× (1.111 to 1.119) | 1.027× (1.020 to 1.030) | 1.039× (1.034 to 1.041) |
| quackshot | 1.081× (1.077 to 1.082) | 1.100× (1.098 to 1.103) | 1.028× (1.013 to 1.030) | 1.037× (1.031 to 1.037) |
| **Recordings** | 1.108× (1.103 to 1.110) | 1.134× (1.132 to 1.135) | 1.029× (1.025 to 1.034) | 1.040× (1.037 to 1.041) |
| **Generated** | 1.127× (1.119 to 1.130) | 1.158× (1.151 to 1.161) | 1.039× (1.037 to 1.050) | 1.056× (1.054 to 1.058) |

**`0020-tile-rows`.** Every tile pair was a call that read the map and four
pattern bytes one by one, each with a test for the 128 KiB mode, and took every
pixel through a table of 32 KiB that also needs the pixel below. Now a line
first lists its tiles, then draws them. The row of a tile is one 32-bit word. An
empty one is skipped, unless its priority has to cancel shadow. Otherwise its
eight pixels go into the bytes of a 64-bit integer, and a few operations on all
of them do what the table did: a new pixel shows if it has a colour, and has
priority or covers one without.

**`0021-sprite-merge`.** The last pass sent every pixel through the table again,
even on lines without a sprite. Now it takes eight at a time. With shadow and
highlight only groups that hold a sprite pixel still use the table.

The integer has 64 bits where the compiler has `long long` (C99) and the width of
`long` otherwise, four pixels at least. Nothing depends on alignment. Byte order
matters in one place, `UnpackPixels`, which turns the group round on a
big-endian host. The file still compiles as C89 with `-pedantic -Wall -Wextra`
and without a warning.

`core/player.c` did not change.

## What proves that nothing else changed

`checks/vdp/fuzz.py` links the oracle's `vdp.c` and the shipped one into one
program and draws the same random frames with both. It compares every callback's
arguments, every pixel index in them, the colours reported, the port reads and
the whole of `VDP_State`. After every line it looks at the flag for sprite
masking, after every 32 lines at the rest.

```sh
npm run m1:vdp:fuzz          # 4,000 frames, seed 1, about 10 s with compiling
npm run m1:vdp:selftest      # does the test notice mistakes, about 36 s
python3 checks/vdp/fuzz.py 50000 11
python3 checks/vdp/fuzz.py --trial FILE.patch
```

What 4,000 frames with seed 1 draw, in lines:

| | Lines | | Lines |
|---|---:|---|---:|
| All | 1,140,192 | Line, cell, full horizontal scrolling | 260,101, 252,749, 255,286 |
| Widescreen, mostly 7 tiles | 572,672 | Vertical scrolling by column | 507,894 |
| 256 wide | 255,180 | Shadow and highlight | 508,521 |
| 240 high | 259,299 | Double resolution | 359,280 |
| Display off | 115,172 | 128 KiB VRAM | 64,435 |
| Two spans, window on one side | 430,534 | A layer forced by the debug register | 70,939 |
| Window on all of the line | 251,848 | Layers hidden by it | 17,512 |
| With sprites | 483,438 | Sprite limit reached | 29,305 |
| A masking sprite on the line | 141,136 | Masking allowed at the end of a line | 33,484 |

139,633 changes are made while the picture is drawn, between lines or within one,
through the VDP's ports as a program does it: registers, scroll values, sprites,
colours, fills, copies and transfers. The run fails if a kind of line in the
table is missing.

Also run on what ships: 200,000 frames, 50,000 each with seeds 21 to 24, and
`0020` alone with 4,000, no difference. And 1,500 frames with AddressSanitizer
and UBSan, no report.

The self-test changes the patched source. Three changes imitate other hosts and
have to pass: groups of four pixels, big-endian, both. Eleven are mistakes and
have to be found, among them an empty tile with priority that keeps the shadow,
one sprite pixel too many on a line, 128 KiB VRAM read like 64, sprites in the
wrong order and a line that is not cleared. All are, most
within the first ten frames, the last in frame 526.

Two of them come from this work. A first version of `0021` ignored that a forced
layer leaves pixels with priority but without colour; the test found it. And it
did not see a missing clear at first, because the oracle, run just before, left
the right pixels at the same place of the stack. It now spoils the stack before
each line.

The other gates, on the patched build: `m1:check` 15 of 15 cases,
`lab/check.js --wide` 15 of 15, `m1:compat` as before, `m1:cpu:exact`,
`m1:cpu:fuzz`, 149 Node tests, the browser tests. `0020`
alone passes `m1:check` too, through `lab/check_lab.js`. `0021` needs `0020`, so
it was not judged by itself.

**`--wide` leaves the picture out.** The oracle's program has no widescreen
switch. `lab/bench_renderer.js` does compare it: the oracle built as Wasm draws
the same frames in widescreen, and the first trial checks every picture of the ten
cases in the table above. The EEPROM and disc cases are not among them.

## Tried and dropped

| | Result |
|---|---|
| Sprites drawn a row of a tile at a time (`0022`, not kept) | 1.001× (1.000 to 1.006) on the recordings, 1.004× (1.003 to 1.012) on `stage`. Not worth 24 lines |
| Lines without sprites skip clearing the sprite line and reading it | 1.003 to 1.005× on Combat Cars and OutRun, but 0.982× (0.978 to 0.991) on `stage` |
| The same by reading a line of zeros | 0.996 to 1.003×, nothing |
| Conversion to RGBA eight at a time, with a short cut for one colour | Up to 1.029×, but 0.982× (0.978 to 0.984) on `stage-interlace` |
| Unrolled, short cut for 16, or two pixels a store | 0.995 to 1.009×, within the noise in most cases |
| Row of a tile unpacked by a table | No faster than 32-bit arithmetic |
| Flips without a branch | 7% slower drawing on `stage`, 14% on Combat Cars. Flips are predictable, operations count |
| Four pixels at a time instead of eight | Planes 11 to 17% slower to draw. Still the fallback |
| Groups assembled from bytes instead of `memcpy` | Clang does not merge the 64-bit stores. 7 to 10% slower drawing than with stores of four bytes |
| Clearing only the visible width | Nothing |
| **Each plane in a line of its own, merged once** | See below |

The first five rows are whole frames in Chrome, against the build without the
change. The first is in `renderer-steps.json`. The next four were measured on top of
`0022`, and their data was not kept. The rest compare the drawing alone, in Node,
with frames taken from the cases, mostly in a single run.

Separate lines were the larger step the profile had in mind. In one run of the
drawing alone, a prototype took 7% less time on `stage`, but 7% more on Combat
Cars and 21% more on `stage-pal`: empty tiles now cost as much as others, while
today they cost nothing. With `-msimd128` it took 5% less on Combat Cars, 11% on
OutRun and 14% on `stage`, which would be 1 to 4% of a frame, and a third more on
`stage-pal`, whose shadow it still did with the table. It also failed the fuzz on
a line with shadow and highlight, for a reason not looked into. So these are not
the times of a correct renderer. Since
SIMD ships now, it may be worth finishing.

## For whoever changes `vdp.c` next

`COMPAT` patches come first, so a new one can make `0020` and `0021` fail to
apply. Rebase them, then run the fuzz and its self-test. These have to stay
true, or the patches have to change with them:

- **The rule for what covers what is in two places**, `VDP_Constant_Initialise`
  (still used for forced layers and for sprites with shadow) and `BlitPixels`,
  `MergeSpritePlane`. A change of priority, of shadow or of what a transparent
  pixel does goes into both.
- **Only pixels with a colour have the priority bit** (0x40) in the plane line.
  `BlitPixels` relies on it. The background is at most 0x3F, by the register and
  by `core/state.h`. A forced layer breaks the rule, so it takes the table for
  the whole line. So must anything else that breaks it.
- **Spans begin and end at multiples of eight pixels.** Blanking the left
  column fits. A change of a register in the middle of a line, drawn pixel by
  pixel, does not: finish the odd pixels with the table.
- **Tile rows are four bytes in a row in VRAM**, and lie at a multiple of four.
  Another mapping goes into `ReadTileRow`, like the 128 KiB mode.
- **Sprite collision and overflow** are not in the core: `VDP_ReadControl`
  has them as a to-do. `RenderSprites`, where they would go, is as it was.
- **`vdp.h` is unchanged.** The fuzz compares states byte by byte and stops if
  a patch in `PATCHES` changes that file.
- `lab/instrument.patch` still applies as it was, and counts the same tiles.

## A fault in the core

With widescreen on and the window's edge in register 17 at 29 to 31, the last pass
(`RenderSpritePlane`) runs up to 32 bytes past its line buffer on the stack. The
fuzz found it, AddressSanitizer confirmed it. No recording does it. `0021` ends the pass at the end of the
buffer, so what ships is safe. The oracle is not, so the fuzz leaves such a window
out with widescreen, and a run with it, patched on both sides, was clean under
AddressSanitizer. Worth reporting upstream.

## Limits

- One machine and one browser. No phone.
- The core draws a whole line at its end with the registers of that moment.
  "Within a line" above means between `VDP_BeginScanline` and
  `VDP_EndScanline`.
- Big-endian was imitated, not run.
- The fuzz's frames are random. They prove sameness, not that a picture is right.

## Reproduce

```sh
npm run m1:build && npm run m1:lab
npm run m1:vdp:fuzz && npm run m1:vdp:selftest
node lab/bench_renderer.js --builds site,NAME          # NAME.wasm in build/lab
node lab/bench_renderer.js outrun --wide on --builds a,b,c --steps   # each against the one before
```

`start.wasm` and the steps were compiled from the sources before and with one
patch more each. `build.py --lab --trial FILE.patch` makes such a module for a
patch that is not enabled. Data: `m5-data/renderer.json`, `renderer-steps.json`,
`renderer-ablation.json`, and for the first table `renderer-merged.json`.
