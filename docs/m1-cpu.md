# CPU conformance checks (M1)

Single-step tests for the two CPU cores, so that M2 can replace the 68000's
`setjmp`/`longjmp` and prove that nothing else moved. Measured 2026-12-22 on
an Apple M1 Max.

## Run

```sh
python3 -I checks/cpu/fetch.py              # once: 341 MB download, 311 MB kept in .cache/cpu
python3 checks/cpu/run.py                   # the gate, about 3 s
python3 checks/cpu/run.py --exact           # also fail on any difference at all: use this for M2
python3 checks/cpu/run.py --show ADD.l 12   # what differs in one test
python3 checks/cpu/run.py --groups --exceptions   # the tables below
python3 checks/cpu/run.py --core DIR        # test a core that is not the shipping one
python3 checks/cpu/run.py --baseline        # re-measure the core with the COMPAT patches
```

The gate builds `prepared_core()`, the core with the patches that ship, and
compares every test with the baseline. Since M4 that is the core with the
`COMPAT` patches of `build.py`, which change behaviour on purpose. It needs
Clang (`cc`, or set `CC`).

**The Z80 numbers below are those of the unmodified core.** [M4](m4-z80.md) has
fixed all of them but 7,383 tests. The 68000 results still hold.

Exit code 1 means that a test which passed in some category now fails in it,
or that a hand-written case stopped agreeing with the 68000 manual. With
`--exact` it also means that any test ended differently, passing or not.

| file in `checks/cpu/` | purpose |
|---|---|
| `manifest.tsv` | size and SHA-256 of every upstream file |
| `baseline/*.tsv` | per file: tests, failures by category, hash of all outcomes |
| `baseline/*.failures.xz` | per test: which categories fail |
| `baseline/cases.txt`, `z80-cases.txt` | output of the hand-written cases |

## What is compared

Suites, both MIT: [m68000](https://github.com/SingleStepTests/m68000) at
`64b2531` (317,500 tests, from MAME's microcoded core) and
[z80](https://github.com/SingleStepTests/z80) at `ebe1875` (1,604,000 tests,
from a translation of Ares).

Each test runs one instruction on flat RAM. Failures are counted separately
as `regs`, `pc`, `flags` (68000: SR; Z80: the six documented flags), `ram`,
`cycles`, `bus` (a different set of accesses), `order` (the same set or not,
in a different sequence) and `xy` (Z80 flag bits 3 and 5). "State right" means
the first four pass. For 68000 exceptions each stack frame field is also
tracked per test.

Two hashes per 68000 test cover what pass and fail cannot. The first is
everything the core did in that instruction, including tests that fail today.
The second is a longer run: three calls of 90 to 153 cycles through random
code, with interrupts at varying levels and early stops.

## Results for the unmodified core

| | tests | all right | state right |
|---|---:|---:|---:|
| 68000 | 317,500 | 219,313 (69.1%) | 261,894 (82.5%) |
| Z80 | 1,604,000 | 737,728 (46.0%) | 1,574,789 (98.2%) |

### 68000 exceptions

| exception | tests | all right | state right | regs | flags | ram | cycles | bus | order | frame fields that differ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| none | 240542 | 219313 | 240542 | 0 | 0 | 0 | 0 | 3682 | 21229 |  |
| address error | 55606 | 0 | 0 | 4805 | 1075 | 55606 | 55606 | 55606 | 55606 | status word 55606, address 2514, opcode 120, SR 1075, PC 35450 |
| privilege violation | 11276 | 0 | 11276 | 0 | 0 | 0 | 0 | 0 | 11276 |  |
| CHK | 1326 | 0 | 1326 | 0 | 0 | 0 | 924 | 0 | 1326 |  |
| line A | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |  |
| line F | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |  |
| TRAP | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |  |
| TRAPV | 1250 | 0 | 1250 | 0 | 0 | 0 | 0 | 0 | 1250 |  |

- **Without an exception, all 240,542 tests end in the right state with the
  right cycle count.** What remains is bus behaviour: long accesses and pushes
  in the other word order, no dummy read in MOVE from SR, no extra read at the
  end of MOVEM to registers, and a byte read instead of a word read in RTR.
- **Privilege violation, line A, line F, TRAP, TRAPV and CHK are right** in
  state and stack frame. The frame is written in a different order. CHK
  counts wrong cycles in 924 of 1,326 traps, 2 too many in all 137 sampled.
- **All 55,606 address errors end in the wrong state.** The core always
  stacks a status word that says "supervisor program, not an instruction",
  whatever the access was. The suite has the real function code and that bit
  clear. In 14,499 tests this is the only error in the state. Others also
  stack a different PC (35,450), access address (2,514), SR (1,075) or opcode
  (120), or end with a wrong address register (4,805). All cycle counts are
  wrong, and too low in all 9,296 sampled.

### Not in the suite, covered by `cases.c`

The suite has no illegal instruction (vector 4), divide by zero (5), trace
(9), interrupt, odd stack pointer, odd vector or halt. 31 judged cases cover
them, plus unjudged ones that record what the core does now, and a run of all
65,536 opcodes in both modes. 26 agree with the manual. The five that differ:

- `4E74`, `7100` and `1008` are undefined on a 68000 but execute. The core
  raises vector 4 only in opcode lines 0, 4 and E.
- After a double fault the core sets `halted` but keeps executing until the
  current `DoCycles` call ends. It only stays halted from the next call.
- The trace bit has no effect.

The clown68000 state has no bus error input, so vector 2 cannot occur.

### For M2

Two behaviours of the `longjmp` paths are easy to change by accident. Only
the longer runs and `cases.txt` show them, so M2 needs `--exact`:

- An exception raised through `longjmp` (address error, illegal, privilege,
  lines A and F) skips the interrupt check. A pending interrupt is taken one
  handler instruction later. TRAP, TRAPV, CHK and divide by zero do not jump,
  and take it at once.
- Cycles added before the jump still count.

If M2 fixes the double fault on purpose, `--exact` will report it. Check that
the cases listed are the only change, then rewrite the baseline.

### 68000 by instruction

Every test passes in every category for: ABCD, ANDItoCCR, BCHG, BCLR, BSET, BTST, EORItoCCR, EXG, EXT, LEA, MOVEP, NBCD, NOP, ORItoCCR, SBCD, SWAP, Scc, TAS.

| m68000 | tests | all right | state right | regs | flags | ram | cycles | bus | order |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| ADD | 7500 | 4835 | 5617 | 164 | 0 | 1883 | 1883 | 1883 | 2665 |
| ADDA | 5000 | 3170 | 3358 | 139 | 0 | 1642 | 1642 | 1642 | 1830 |
| ADDX | 7500 | 5854 | 5854 | 829 | 0 | 1646 | 1646 | 1646 | 1646 |
| AND | 7500 | 4672 | 5431 | 169 | 0 | 2069 | 2069 | 2069 | 2828 |
| ANDItoSR | 2500 | 1293 | 2500 | 0 | 0 | 0 | 0 | 0 | 1207 |
| ASL | 7500 | 7221 | 7221 | 0 | 0 | 279 | 279 | 279 | 279 |
| ASR | 7500 | 7217 | 7217 | 0 | 0 | 283 | 283 | 283 | 283 |
| BSR | 2500 | 0 | 1229 | 0 | 0 | 1271 | 1271 | 1271 | 2500 |
| Bcc | 2500 | 1830 | 1830 | 0 | 0 | 670 | 670 | 670 | 670 |
| CHK | 2500 | 197 | 1523 | 0 | 0 | 977 | 1901 | 977 | 2303 |
| CLR | 7500 | 4380 | 5510 | 165 | 0 | 1990 | 1990 | 1990 | 3120 |
| CMP | 7500 | 5425 | 5608 | 348 | 0 | 1892 | 1892 | 1892 | 2075 |
| CMPA | 5000 | 3153 | 3334 | 156 | 0 | 1666 | 1666 | 1666 | 1847 |
| DBcc | 2500 | 1868 | 1868 | 0 | 0 | 632 | 632 | 632 | 632 |
| DIVS | 2500 | 1518 | 1518 | 0 | 0 | 982 | 982 | 982 | 982 |
| DIVU | 2500 | 1546 | 1546 | 0 | 0 | 954 | 954 | 954 | 954 |
| EOR | 7500 | 4423 | 5549 | 175 | 0 | 1951 | 1951 | 1951 | 3077 |
| EORItoSR | 2500 | 1278 | 2500 | 0 | 0 | 0 | 0 | 0 | 1222 |
| ILLEGAL_LINEA | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |
| ILLEGAL_LINEF | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |
| JMP | 2500 | 1272 | 1272 | 0 | 0 | 1228 | 1228 | 1228 | 1228 |
| JSR | 2500 | 0 | 1341 | 0 | 0 | 1159 | 1159 | 1159 | 2500 |
| LINK | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |
| LSL | 7500 | 7238 | 7238 | 0 | 0 | 262 | 262 | 262 | 262 |
| LSR | 7500 | 7212 | 7212 | 0 | 0 | 288 | 288 | 288 | 288 |
| MOVE | 10000 | 6885 | 7026 | 467 | 1075 | 2974 | 2974 | 2974 | 3115 |
| MOVEA | 5000 | 3153 | 3313 | 150 | 0 | 1687 | 1687 | 1687 | 1847 |
| MOVEM | 5000 | 1343 | 2622 | 0 | 0 | 2378 | 2378 | 3657 | 3657 |
| MOVEfromSR | 2500 | 404 | 1522 | 0 | 0 | 978 | 978 | 2096 | 2096 |
| MOVEfromUSP | 2500 | 1293 | 2500 | 0 | 0 | 0 | 0 | 0 | 1207 |
| MOVEtoCCR | 2500 | 1504 | 1504 | 0 | 0 | 996 | 996 | 996 | 996 |
| MOVEtoSR | 2500 | 766 | 2056 | 0 | 0 | 444 | 444 | 444 | 1734 |
| MOVEtoUSP | 2500 | 1274 | 2500 | 0 | 0 | 0 | 0 | 0 | 1226 |
| MULS | 2500 | 1548 | 1548 | 0 | 0 | 952 | 952 | 952 | 952 |
| MULU | 2500 | 1501 | 1501 | 0 | 0 | 999 | 999 | 999 | 999 |
| NEG | 7500 | 4451 | 5592 | 186 | 0 | 1908 | 1908 | 1908 | 3049 |
| NEGX | 7500 | 4428 | 5580 | 173 | 0 | 1920 | 1920 | 1920 | 3072 |
| NOT | 7500 | 4414 | 5480 | 184 | 0 | 2020 | 2020 | 2020 | 3086 |
| OR | 7500 | 4601 | 5361 | 208 | 0 | 2139 | 2139 | 2139 | 2899 |
| ORItoSR | 2500 | 1199 | 2500 | 0 | 0 | 0 | 0 | 0 | 1301 |
| PEA | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |
| RESET | 2500 | 1233 | 2500 | 0 | 0 | 0 | 0 | 0 | 1267 |
| ROL | 7500 | 7209 | 7209 | 0 | 0 | 291 | 291 | 291 | 291 |
| ROR | 7500 | 7203 | 7203 | 0 | 0 | 297 | 297 | 297 | 297 |
| ROXL | 7500 | 7228 | 7228 | 0 | 0 | 272 | 272 | 272 | 272 |
| ROXR | 7500 | 7224 | 7224 | 0 | 0 | 276 | 276 | 276 | 276 |
| RTE | 2500 | 600 | 1886 | 0 | 0 | 614 | 614 | 614 | 1900 |
| RTR | 2500 | 0 | 1285 | 0 | 0 | 1215 | 1215 | 2500 | 2500 |
| RTS | 2500 | 1263 | 1263 | 0 | 0 | 1237 | 1237 | 1237 | 1237 |
| STOP | 2500 | 1230 | 2500 | 0 | 0 | 0 | 0 | 0 | 1270 |
| SUB | 7500 | 4887 | 5678 | 167 | 0 | 1822 | 1822 | 1822 | 2613 |
| SUBA | 5000 | 3113 | 3302 | 119 | 0 | 1698 | 1698 | 1698 | 1887 |
| SUBX | 7500 | 5819 | 5819 | 827 | 0 | 1681 | 1681 | 1681 | 1681 |
| TRAP | 2500 | 0 | 2500 | 0 | 0 | 0 | 0 | 0 | 2500 |
| TRAPV | 2500 | 1250 | 2500 | 0 | 0 | 0 | 0 | 0 | 1250 |
| TST | 7500 | 5303 | 5531 | 179 | 0 | 1969 | 1969 | 1969 | 2197 |
| UNLINK | 2500 | 1385 | 1385 | 0 | 0 | 1115 | 1115 | 1115 | 1115 |

### Z80 by opcode group

| z80 | tests | all right | state right | regs | pc | flags | ram | cycles | bus | order | xy |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 00 to 3f | 64000 | 43241 | 64000 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 20759 |
| 40 to 7f | 64000 | 64000 | 64000 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 80 to bf | 64000 | 18647 | 64000 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 45353 |
| c0 to ff | 60000 | 51121 | 59007 | 993 | 0 | 0 | 0 | 2000 | 2000 | 3000 | 5879 |
| CB prefix | 256000 | 160185 | 256000 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 95815 |
| DD prefix | 252000 | 176916 | 251006 | 994 | 0 | 0 | 0 | 2000 | 2000 | 3000 | 72084 |
| DD CB prefix | 256000 | 2044 | 256000 | 0 | 0 | 0 | 0 | 248000 | 24000 | 24000 | 96063 |
| ED IN | 8000 | 0 | 32 | 6978 | 0 | 7728 | 0 | 8000 | 8000 | 8000 | 6048 |
| ED OUT | 8000 | 0 | 8000 | 0 | 0 | 0 | 0 | 8000 | 8000 | 8000 | 0 |
| ED other | 40000 | 20979 | 35039 | 3962 | 0 | 999 | 0 | 0 | 0 | 0 | 14794 |
| ED IM | 8000 | 2701 | 2701 | 5299 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ED block, memory | 8000 | 1011 | 8000 | 0 | 0 | 0 | 0 | 4000 | 0 | 0 | 5972 |
| ED block, port | 8000 | 0 | 0 | 8000 | 3990 | 7899 | 3983 | 8000 | 8000 | 8000 | 5925 |
| FD prefix | 252000 | 176903 | 251004 | 996 | 0 | 0 | 0 | 2000 | 2000 | 3000 | 72097 |
| FD CB prefix | 256000 | 19980 | 256000 | 0 | 0 | 0 | 0 | 224000 | 0 | 0 | 95850 |

Every wrong final state comes from one of these:

- IN and the block port instructions, which are not implemented. OUT and
  OTIR and its relatives never reach a port.
- `IM`, which the core ignores. It has no interrupt mode state.
- RETN and RETI, which do not copy IFF2 to IFF1. The core has no IFF2.
- `LD A,I` and `LD A,R`, which should put IFF2 in the parity flag.

Wrong with the right state:

- `DD CB` read-modify-write on `(IX+d)` writes memory twice and takes 3 cycles
  too many. The register mode is reset before the operand is written, so the
  IX case is mistaken for IY. `FD CB` is right.
- The undocumented `DD CB` and `FD CB` opcodes, those whose low three bits are
  not 6, take 1 cycle too few. CPI, CPD, CPIR and CPDR take 3 too few.
- `EX (SP),HL` writes its two bytes in the other order.
- Flag bits 3 and 5 are mostly not modelled.

`TODO.md` in the core is out of date on R: it is counted, and passes.

## Suite conventions accounted for

- **68000 PC** is the next prefetch address, 4 past the instruction. STOP
  does not refill the queue, so its final PC needs no correction.
- **68000 memory** that a test writes but does not list was 0 before.
- **Address error cycles** (`re`, `we`) never reach a real bus and are not
  compared. The core stops before the access.
- **Instruction fetches** are not compared on the 68000. The core has no
  prefetch queue.
- **TAS and TRAPV** are marked unverified by the suite's authors. The core
  agrees with both on state and cycles.
- **Z80 prefixes.** The core runs `DD` and `FD` as instructions of their own.
  The runner continues until the prefixed instruction is done.
- **Not compared on the Z80** because the core has no such state: IFF2, WZ,
  Q, P and the EI delay. The bits that Q decides show up in `xy` for SCF and CCF.
- **HALT** passes without being implemented: the suite's test covers its
  first 4 cycles, which look like a NOP.

## Limits

- Reference values come from other emulators, not from hardware. A mismatch
  in an address error frame may be MAME's.
- The runner uses the integer widths of wasm32 (`wasm-types.h`), because they
  matter. With the 64-bit `long` of a native Mac build MOVEM.w leaves extra
  high bits in registers. With `CC_USE_C99_INTEGERS` on macOS, MULS gives
  wrong results in 769 tests.
- Undefined opcodes reach `CC_UNREACHABLE` in the core. Clang ignores it in
  this version, GCC would not, so opcode sweeps are only stable with Clang.
- One instruction at a time says nothing about when within it an access
  happens, except by order.
- `--exact` finds differences from the baseline. It says nothing about
  the Wasm build itself.
