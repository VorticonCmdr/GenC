# Defects worth reporting upstream

Found in [clownmdemu-core](https://github.com/Clownacy/clownmdemu-core) at commit
`f6af78d` (2026-12-04) with its clown68000 and clownz80. **Nothing here has been
reported.** Check first that a newer commit still has it, and `TODO.md`, which
already lists part of this. Line numbers are those of the pinned files.

"Suite" means SingleStepTests, see [the CPU checks](m1-cpu.md). Its reference
is other emulators, not hardware. `python3 checks/cpu/run.py --show TEST N`
prints a single case.

## clown68000

| Defect | Evidence |
|---|---|
| Word `MOVEM` to registers leaves sign bits above bit 31 where `cc_u32l` is 64 bits wide (`clown68000.c`, 1742: `CC_SIGN_EXTEND_ULONG` is stored unmasked) | `docs/m1-trace.md`: upper bits set at the end of 212 of 5,556 frames of a game. The core masks them when it uses them, so nothing visible is known |
| With `CC_USE_C99_INTEGERS` on 64-bit macOS, `MULS` is wrong, and whole games run differently | 769 failing `MULS` tests. 68,231 of 150,682 frame hashes differ, from frame 6 on |
| `Clown68000_Reset` passes `stuff.cycles_done` to the read callback without setting it (2384 to 2405) | By reading. The bus of the core multiplies it into a time |
| Address errors stack a fixed status word: always "supervisor program, not an instruction" | All 55,606 address errors in the suite. In 14,499 it is the only wrong value |
| Address errors also stack another PC (35,450 cases), address (2,514), SR (1,075) or opcode (120), change an address register (4,805) and take too few cycles | Suite. Reference values from MAME, so confirm them elsewhere |
| `4E74`, `7100` and `1008` execute instead of raising an illegal instruction | `checks/cpu/cases.c`. Not every such opcode was looked at |
| Undefined opcodes can reach `CC_UNREACHABLE`, so their effect depends on the compiler | By reading. Clang does nothing harmful today |
| After a double fault the CPU runs on until the current `Clown68000_DoCycles` ends | `checks/cpu/cases.c` |
| The trace bit has no effect | `checks/cpu/cases.c` |
| `CHK` that traps takes 2 cycles too many | 924 of 1,326 traps are off, by 2 in all 137 that were looked at |
| Order of bus accesses: long pushes and the words of an exception frame, `RTR` reads a byte, `MOVE from SR` lacks its dummy read, `MOVEM` to registers its extra one | Suite. Only matters for reads and writes of hardware ports |

An idea rather than a defect: `setjmp` costs a WebAssembly build a third or
more of its speed and needs exception handling. `patches/0001-no-setjmp.patch`
replaces it by a flag without changing behaviour ([M2](m2.md)).

## clownz80

| Defect | Evidence |
|---|---|
| Read-modify-write with a `DD CB` prefix on `(IX+d)` writes twice and takes 3 cycles too many. The register mode is reset before the operand is written, so IX is taken for IY | 24,000 suite tests with other bus accesses. `FD CB` is right |
| `CPI`, `CPD`, `CPIR` and `CPDR` take 3 cycles too few | 4,000 suite tests |
| Undocumented `DD CB` and `FD CB` opcodes (low three bits not 6) take 1 cycle too few | 224,000 suite tests for each prefix |
| `EX (SP),HL` writes its two bytes in the other order | Suite, 1,000 tests for each of the three forms |
| Not implemented: `IM`, `IN`, `OUT` and the block port instructions, IFF2 (`RETN`, `RETI`, `LD A,I`, `LD A,R`), `HALT` | Suite. Known from `TODO.md` except for IFF2 |
| `TODO.md` says that R is missing. It is counted, and passes | Suite |

## clownmdemu-core

| Defect | Evidence |
|---|---|
| QuackShot (revision 01) shows a black screen. Its second 256 KiB chip answers at $100000, not $040000. The header says so | `patches/c01-split-rom.patch`, [M4](m4.md) |
| No serial EEPROMs | `patches/c02-eeprom.patch`. The device was tested against its data sheets with generated programs, no real game |
| `ClownMDEmu_SaveState` leaves out the controller manager, so the phase of a six-button pad is lost with every state | `clownmdemu.c`, 580. Found in [M3](m3.md) |
| It also leaves out `mega_cd.cdd` | By reading: `ClownMDEmu_StateBackup` has no such member. Not tested |
| A DMA from the 68000's bus that the Z80 starts writes through a null pointer: `VDPDMATransferBeginCallback` sets `*m68k_terminate_early`, which `Z80WriteCallback` leaves `NULL`. It also starts `SyncZ80` inside itself | `bus-main-m68k.c`, 204 and 207. `checks/vdp.js` does it. Mended in `patches/c07-vdp-timing.patch` |
| Fills and copies take no time, there is no FIFO, and a DMA keeps the speed it started with when blanking begins or ends | [M7](m7-video.md). `TODO.md` lists the FIFO |
| A byte that the Z80 writes to a VDP port arrives in one half of the word. A console is said to put it in both (from memory) | `M68kWriteByte`, by reading |
| `ClownMDEmu_HardReset` keeps the registers of the 68000 and the Z80. A program that does not set them all runs differently after another game than from a fresh start | A second `load_rom` after 30 frames of the generated `stage`: work RAM and sound differ from frame 6 on. With the 68000's registers put right the RAM is equal, with the Z80's the sound. GenC now clears the console in `load_rom`, and `checks/saves.js` holds it to that |
| With widescreen on and the window's edge in register 17 at 29 to 31, `RenderSpritePlane` writes up to 32 bytes past a buffer on the stack | AddressSanitizer, in `checks/vdp/fuzz.py`. `patches/0021-sprite-merge.patch` clamps it, so the site is safe and the oracle is not; the fuzz leaves that input out |
| `SetUpExternalRAM`: RAM of a cartridge up to 2 MiB can be switched off through $A130F1, although such boards have no register there | The core's own `TODO` comment. No failing game is known |

Checked and right: bank switching through $A130F3 to $A130FF, tested with a
generated 5 MiB cartridge. `TODO.md` still lists mappers as missing.
