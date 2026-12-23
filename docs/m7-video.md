# M7: widescreen and VDP timing

Written 2026-12-23. No hardware and no network were at hand. What rests on
memory is marked.

## Widescreen

**Widescreen** below the picture draws 56 more pixels on either side: 432 by 224
instead of 320 by 224, or 368 instead of 256 columns. The console's own picture
keeps its size and its 4:3 in the middle of a 9:5 frame. The margins of a
256-column picture are a little wider than that frame and are cut by 3% on
either side.

It shows what the VDP has beside its picture, which no game was written for:

| Game | In the margins |
|---|---|
| OutRun | Road, sky, clouds and palms go on without a seam. The display panel and the start banner end at the old edge, and so does the title picture (black) |
| Combat Cars | The track goes on on most of the screen. At the far side, 50 pixels or so are black or another part of the track, as the map is only loaded that far. Menus and score table: black or the backdrop |
| QuackShot | The street goes on on one side. On the other there is often a strip of another place, with a hard edge, and the city behind is right. Map and texts: black |
| Lemmings | Wrong. The level is 240 pixels wide in a plane that repeats, so both sides show the opposite edge of the level again. The title's text line and backdrop stop at the edge |

Sprites also appear in the margins if the game leaves them there. The core
raises the limits of sprites a line with the width, so rarely a sprite shows in
the middle that a console would have dropped.

So it is off to begin with and kept for each cartridge
(`genc:wide:v1:<SHA-1>` in local storage), not for all: it suits OutRun and
spoils Lemmings.

**It changes the picture only.** `node lab/check.js --wide` runs every case with
it, 28,966 frames, against the same oracle: sound, work RAM, video RAM, colour
RAM, Z80 RAM and CPU registers are equal in each frame. Switched off, the row
distance is 320 as before, and no recorded hash changed.

**Recordings** are made and replayed with the standard picture, as they contain
hashes of it. The page goes back to widescreen afterwards. So they do not depend
on the setting, and none is stored in them. **States** and rewind steps carry the
picture with its margin. A state loaded with the other setting is cut or gets
black margins until the next frame.

In the module: `set_widescreen(1)`, `frame_margin()` (0 or 56), and
`frame_width()` and `frame_stride()` include both margins. Direct pointing counts
from the edge of the console's picture. In the margins the pointer is beyond it,
so the game scrolls.

## What the core did about VDP timing

The plan says that DMA is instant and never stops the 68000. That is not so.
Measured with `meter()` of `checks/scenes.js`, with the core before patch c07,
H40:

| | Before | With c07 |
|---|---|---|
| 68000 to VRAM, 2,048 bytes in VBlank | 10.2 lines | 10.1 lines |
| 256 bytes with the display on | 14.4 lines | 14.4 lines |
| 10,400 bytes from the start of VBlank on | 51 lines, all at the speed of blanking | 198 lines |
| 7,680 bytes from line 0 on, into VBlank | goes on through all of it, over 400 lines by its rate | 243 lines |
| Fill of 2,048 bytes in VBlank | no time, never busy | 10.3 lines, busy |
| Copy of 1,024 bytes in VBlank | no time, never busy | 10.2 lines, busy |
| 64 words to VRAM by the 68000, display on | 1.5 lines, as fast as it can | 6.8 lines |
| The same in VBlank | 1.5 lines | 1.5 lines |
| Status after 8 quick writes, display on | empty | full from the fifth on |

So the 68000 did stop, and the Z80 with it once it needed the bus. Missing were
the change of speed where blanking begins or ends, time for fills and copies, the
busy flag, and the FIFO.

## c07-vdp-timing

The VDP gets a number of accesses for each line. A VRAM byte takes one, a word
of colour or scroll RAM too. Writes of the CPUs wait in a FIFO of four and go
first, then a DMA. The 68000 stops while a DMA reads from its bus, or if more
than four writes wait. Status bits 9 (FIFO empty), 8 (full) and 1 (DMA) tell so.
The speed changes with VBlank, display enable and width, at the cycle at which
the core changes these.

Accesses a line:

| | H32 display | H32 blank | H40 display | H40 blank | Source |
|---|---:|---:|---:|---:|---|
| 68000 to VDP, and the FIFO | 16 | 166 | 18 | 204 | As the core had them. The display figures agree with the wiki below. For blanking the sources differ: the wiki's totals give 161 and 198 a line, the Genesis Software Manual is remembered as 167 and 205 |
| Fill | 15 | 166 | 17 | 204 | Agrees with the wiki |
| Copy | 8 | 83 | 9 | 102 | Agrees with the wiki |
| FIFO length 4, bits 9, 8, 1 | | | | | Agrees with the wiki |
| CPU writes get the 16 or 18 accesses of a line | | | | | Agrees with the wiki: 16 and 18 access slots a line |

The patch was written from memory. On 2026-12-23 the table was compared with
the VDP page of the MegaDrive Wiki (md.railgun.works), which gives bytes a
frame for a display of 224 lines. Divided by 224 lines of display and 38 of
VBlank those are the figures above, except for 68000 to VDP in blanking. The
wiki also says that the 68000 stops for a transfer from its memory and runs
during fills and copies, and that colour and scroll RAM take a word an
access. Nothing was compared with a console.

The display counts as on from line -1 to 223, 225 lines, since the core clears
the VBlank flag there. That was so before.

**Left out**, because it would be invented without measurements on a console:

- Where in a line the accesses are. They are spread evenly, while a real line
  has gaps. A game that waits for HBlank to write sees the difference.
- The data moves at once when a transfer starts. Only its time is modelled. A
  game that changes the source or the picture during a fill or DMA would show it.
- Reads of the data port do not wait. Neither do writes to the control port,
  nor the Z80 when it writes into a full FIFO.
- The last words of a DMA, which leave through the FIFO, and what a second DMA
  does while a fill runs. Here it follows it.
- A DMA that the Z80 starts stops the 68000 only when the core lets the Z80
  catch up, up to a frame late.

### Effect on the cases

`node lab/check.js --without`, for this patch alone. Of all frames, how many
have the same picture as before in the same frame, and in one of up to 6 frames
earlier:

| Case | Same frame | Later | What happens |
|---|---:|---:|---|
| outrun | 5,063 of 5,100 | 36 | Title and logo come 1 or 2 frames later because the program clears video RAM by fills and waits. Every frame of the drive is the same. In work RAM 5 words differ on average, near the stack and at $FFF180 |
| quackshot | 5,770 of 6,540 | 302 | The same, up to 4 frames, before and between scenes. In the first life the level starts a little later and Donald is a pixel or two off for nine seconds (1153 to 1677). From then on the pictures are equal, but for 14 frames where the second life starts |
| lemmings | 1,550 of 5,556 | 1,568 | Starts 2 frames later. In a level it waits for the FIFO and draws some frames one later. See below |
| combat-cars | 3,197 of 8,770 | 118 | Waits for the FIFO while it loads, then starts races up to 3 frames later. With that its random numbers change: other places on the grid, other cars. Title, menus and tables are the same |
| stage, -pal, -interlace | 3 or 4 | 0 or 1 | Loading takes a frame longer, as the DMA goes on after VBlank. Everything moves by one V-int while the pads do not |
| banks | all | | One cycle in CPU time: a DMA of one word takes 17 master cycles, no longer 16 |
| faults, mouse, eeprom- | all | | No difference in any stream |

Seen in dumped frames, before and after next to each other, at 6 to 14 places in
each recording: no missing or torn graphics, and nothing stuck.

The recordings are blind. Two frames of delay made the script of Lemmings
assign a second digger and miss level 2. `lab/plays.js` now waits 2 frames
longer before the level, and Fun 1 is solved and Fun 2 played as before. The
other scripts are unchanged: OutRun drives to the end, QuackShot takes two lives,
Combat Cars runs its three races.

### Frame time

Node, M1 Max, busy machine (load above 16), 11 interleaved pairs of 1,200
frames, CPU time:

| | Before | After | Ratio, median (quartiles) |
|---|---:|---:|---|
| combat-cars | 0.919 ms | 0.918 ms | 1.003 (0.996 to 1.017) |
| lemmings | 0.824 ms | 0.814 ms | 0.995 (0.979 to 1.011) |
| outrun | 0.936 ms | 0.941 ms | 1.003 (1.001 to 1.011) |
| quackshot | 0.900 ms | 0.932 ms | 1.033 (1.007 to 1.043) |
| stage | 0.842 ms | 0.848 ms | 1.006 (0.994 to 1.024) |

QuackShot may be 3% slower, the rest is noise. The module grew by 3.1 KB for the patch and 0.9 KB for widescreen,
to 281,777 bytes, and still imports nothing.

### State

Version 4. A state from before is refused. New: a margin of the picture (2 bytes)
and the timing of the VDP (15 bytes). The countdown of the old DMA (4) is gone.
`checks/vdp.js` takes states with a fill, a copy, a DMA and a filled FIFO under
way, continues them exactly, and shows that they go wrong without those bytes.

## Mode 4

Not implemented. The Genesis VDP shows the Master System's Mode 4 when bit 2
of register 1 is 0. The core keeps this bit but only uses it to lock the
registers above 10.

Nothing that GenC can run needs it. Master System and Game Gear programs are for
the Z80 and need another memory map and ports, which the core has not. Of the
four games none ends a single one of its 25,966 frames with the bit cleared. No Genesis
game that uses it is known to us (from memory, not searched). A generated
cartridge could show Mode 4, but there would be nothing to hold it to.

It becomes useful with Master System support: a Z80 map with that console's
banking, ports $7E, $7F, $BE, $BF, $DC and $DD, and a renderer with its tile
format, palette and 192 lines.
