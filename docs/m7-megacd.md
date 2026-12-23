# M7: Mega CD discs

A disc image from your own disk boots and plays in the page, with CD audio, the
PCM chip, backup RAM, save states, rewind and recordings.

**All of this was only ever seen with a disc that the tests generate**
(`checks/discs.js`). No commercial disc was available. What a real game does
beyond that is unknown until somebody tries one.

| File | |
|---|---|
| `core/disc.h` | sector cache, drive, CD audio, backup RAM. Part of `core/player.c` |
| `web/cue.js` | cue sheets, and where on the disc each file goes |
| `web/disc.js` | opens the files, tells discs apart, keeps the cache filled |
| `patches/c08-cdda-mute.patch` | a division by zero in the core, see below |
| `checks/discs.js`, `disc.js`, `browser-disc.js` | the test disc, its tests in Node and in Chrome |
| `lab/disc_time.js` | what a frame costs |

## No BIOS

Sega's BIOS is not needed and there is no way to supply one. The core brings a
boot ROM of its own (`source/mega-cd-boot-rom.c`, in the module before M7 too)
and does the BIOS calls of the sub 68000 in C. Its boot ROM greets licensed
discs with a warning that its Mega CD support is experimental.

A game that reaches into Sega's BIOS other than through its documented calls
cannot work.

## Files

| | |
|---|---|
| `.cue` with one `.bin`, or one a track | `MODE1/2352`, `MODE1/2048`, `AUDIO`. `INDEX 00` and `01`, `PREGAP`, `POSTGAP` |
| `.cue` with `.wav` tracks | 16 bits, stereo, 44,100 Hz |
| `.iso`, or a `.bin` without its cue sheet | the data track only, so there is no CD audio |

Choose all files at once, or drop them or their folder. If some are missing, the
page names them. Choosing just those then is enough. Names are compared without
their folder and in any case.

Not supported: CHD, discs in archives, MP3, OGG, FLAC and AIFF tracks, `MODE2`,
CD+G and other subcode, several sessions.

**Which disc it is.** SHA-1 over the track table and the first 512 sectors of the
data track, 1 MiB. Saves, states and recordings go by that, not by file names.
All ways to describe a disc above that keep its tracks give the same identity.
An `.iso` has other tracks and counts as another disc. So may another dump, if
its tool left out a pause.

## The sector cache

The core asks for a sector in the middle of a frame and wants it at once. A page
can only read a file between frames. So `web/disc.js` reads ahead, 32 sectors at a
time, into a cache in the module: 4,095 sectors, 9 MiB, in the buffer that
otherwise holds the cartridge. 128 sectors ahead of the data and 96 ahead of the
music are kept ready. The oldest go first. Those that the boot needs stay, at
most 512, so a reset never waits.

**A miss: the frame does not take place.** Both 68000s stop at once, the console
is put back to the start of the frame, and `run_frame()` returns 0. The page reads
the sector and runs the same frame again with the same input. For the game no
time has passed. What it does never depends on how fast the files are, which is
what makes recordings and tests exact. Only the player may notice: after 67 ms
the sound has a gap, after half a second the page says that it is reading.

- The copy of the console costs 0.02 ms a frame.
- In Chrome, 32 sectors from anywhere in a 600 MB file took 0.4 ms, 95% under 2 ms,
  the slowest of 1,200 took 7 ms. That was an internal SSD with the file fresh in
  memory. A USB stick or network drive will be slower.
- In the browser test, one sector a frame from all over a file for three
  seconds left the console waiting 0 to 2 times, with no gap in the sound.
- If the files are gone, the page says so and pauses.
- A single frame that needs more than the cache holds is an error, not a hang.

**Why not a Worker** with synchronous reads: it would save the copy and the
waiting in the module, but the frame would still wait for the disk, for a time
that no test can repeat. Pads, sound, canvas and tools would all have to cross
over. Nothing measured asks for it.

## What the drive does

- Sector 0 is `INDEX 01` of track 1. A pause that the files do not hold is silent.
- `MSCPLAY` goes on through the pauses to the next track, `MSCPLAY1` stops and
  `MSCPLAYR` starts over where the pause after the track begins.
- CD audio runs at 44,100 Hz. The core asks for 735 samples in an NTSC frame, but
  735.735 are due, so the wrapper asks for those itself. It and the PCM chip
  (32,552 Hz) are stretched onto the frame like FM.
- The number of tracks and the end of the disc are filled in for the BIOS calls
  that ask, which the core leaves at 1 and 0. The test disc does not ask.

**`c08-cdda-mute`.** If a game set the master volume of CD audio to 0 and later to
anything else, the core divided by 0. In Wasm that ends the module. Now the
volume counts as full from there, because the old one is lost.

## Saves

**Backup RAM** is kept per disc like a battery save. The core does the backup RAM
calls of the BIOS file by file, so the store is a list of files, 16 KiB with room
for more than the 6,400 bytes that games are told they have. If there is no longer
room for all of that, writing fails, which a game can report, and the old
file stays. `.brm` export and import use this layout: a heading `GenC BACKUP RAM`,
then for each file 11 bytes of name, a flag, two bytes of length and the contents.
It is **not** the 8 KiB image of the chip that other emulators write.
A real console has one backup RAM for all games. Here each disc has its own.

**States** take 1.16 MB, 21 KB in gzip for the test disc. A real game will not
pack that well. Added to the format of [M3](m3.md) are, in this order, 878,960
bytes: backup RAM, PRG-RAM, Word RAM, wave RAM, the sectors in the CDC, the sub
68000, its interrupts, communication and graphics registers, CDC, CD audio, PCM
channels and filters, and the drive. A disc's states go with that disc only.

**Rewind** has the same 16 MiB. A snapshot every four frames is a difference to the
one before and takes 0.13 ms. It holds 200 s and more of the test disc at rest and
64 to 73 s while it reads one or two sectors a frame, each into the same place. A
game that fills most of its memory anew all the time would get down to a second.
If going back needs a sector that has left the cache, it waits as in play.

**Recordings** name the disc by its identity. A replay with another one is refused.

## Speed

`node lab/disc_time.js`, M1 Max, busy, 15 trials of 300 frames that took turns,
median in ms a frame. A frame may take 16.7.

| | Node 25 | Chrome 159 |
|---|---:|---:|
| generated cartridge | 0.85 | 0.82 |
| test disc: both 68000s, a picture from the graphics chip | 1.22 | 1.35 |
| and CD audio and PCM | 1.23 | 1.35 |
| PCM and two sectors a frame | 1.24 | 1.34 |

The sub 68000 of the test disc is never idle. Its picture is small, 64 by 64.

## What the core lacks

From its `TODO.md` and its source. Any of it can stop a real game.

- The priority modes of the graphics chip. Its work is done in no time.
- Sectors arrive at once, not 75 a second. Games that wait for the drive's pace
  may run ahead of themselves.
- Interrupts of the drive, the CDC and subcode. The graphics interrupt comes only
  at the end of a frame.
- The half of Word RAM in 1M mode that shows it as single pixels.
- Many BIOS calls: stopping is only pausing, no seeking in music, no current time,
  the table of contents has no times of single tracks. Listing the files in backup
  RAM fails and formatting does nothing.
- Backup RAM cartridges, CD+G, discs of another region (they are not refused).
- The graphics chip does not check its addresses. A broken or hostile disc can
  overwrite other memory of the module, though nothing outside it.

## Tests

`npm test` boots the test disc in each format, once also through the check that the
boot ROM makes on licensed discs. It compares the data, the pitch, side and level
of the tones, repeats and pauses, backup RAM, and that late sectors, states, rewind
and recordings change nothing. `m1:check` has two disc cases, against the native
build. `browser-disc.js` opens the files through the real file input, listens to
what goes to the speakers and drops a folder.

Seen on the generated disc only: everything. Not tested at all: other browsers,
slow disks, protected files in backup RAM, `MODE1` tracks after the first.
