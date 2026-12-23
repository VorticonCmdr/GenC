// Forced into every lab build. lab/instrument.patch puts these macros into a
// copy of the shipped sources, lab/instrument-m1.patch some of them into the
// sources of the oracle. Without a LAB_ define they vanish: build.py checks that the
// result is then the shipped module.
#ifndef LAB_SKIP_FM
#define LAB_SKIP_FM 0
#endif
#ifndef LAB_SKIP_PSG
#define LAB_SKIP_PSG 0
#endif
#ifndef LAB_SKIP_FILTER
#define LAB_SKIP_FILTER 0
#endif
#ifndef LAB_SKIP_VIDEO
#define LAB_SKIP_VIDEO 0
#endif

#ifdef LAB_COUNT
// Keep in step with lab/count.js.
enum {
    LAB_ABORTS, LAB_M68K_SYNCS, LAB_M68K_ENTRIES, LAB_M68K_INSTRUCTIONS,
    LAB_Z80_SYNCS, LAB_Z80_INSTRUCTIONS, LAB_Z80_READS, LAB_Z80_WRITES,
    LAB_FM_SYNCS, LAB_FM_BATCHES, LAB_FM_FRAMES, LAB_PSG_BATCHES, LAB_PSG_SAMPLES,
    // Only in the shipped sources from here to the next comment.
    LAB_STREAM_READS, // 68000 reads at the program counter: opcodes, extension words, immediates
    LAB_M68K_DIRECT, // 68000 accesses without a callback
    LAB_M68K_SKIPPED, // 68000 instructions of wait loops that were only counted
    LAB_FM_SILENT_OPERATORS, LAB_FM_IDLE_OPERATORS, LAB_FM_IDLE_CHANNELS, LAB_PSG_SILENT_SAMPLES,
    LAB_LINES, LAB_LINES_WITHOUT_SPRITES, LAB_SPRITE_CACHE_FILLS, LAB_TILES, LAB_BLANK_TILES,
    // Eight each, by lab_area().
    LAB_READS,
    LAB_WRITES = LAB_READS + 8,
    LAB_DMA_READS = LAB_WRITES + 8,
    LAB_Z80_WINDOW_READS = LAB_DMA_READS + 8,
    LAB_Z80_WINDOW_WRITES = LAB_Z80_WINDOW_READS + 8,
    LAB_COUNTERS = LAB_Z80_WINDOW_WRITES + 8
};
extern unsigned lab_counts[LAB_COUNTERS], lab_opcodes[0x10000];
// ROM below and above 2 MiB, the rest up to the Z80 (Mega CD, 32X), the Z80
// area, the I/O ports, bus request and other control, VDP ports, work RAM.
static inline unsigned lab_area(unsigned long address) {
    if (address >= 0xE00000) return 7;
    if (address >= 0xC00000) return 6;
    if (address >= 0xA11000) return 5;
    if (address >= 0xA10000) return 4;
    if (address >= 0xA00000) return 3;
    return address >= 0x400000 ? 2 : address >= 0x200000;
}
#define LAB_ADD(name, n) (lab_counts[LAB_##name] += (n))
#define LAB_BUS_KIND(kind, address) (++lab_counts[(kind) + lab_area(address)])
#define LAB_STREAM(address, program_counter) LAB_ADD(STREAM_READS, (address) + 4 - (program_counter) <= 6)
#define LAB_DIRECT(page, kind, word_address) ((page) ? (LAB_BUS(kind, (word_address) * 2), (void)LAB_ADD(M68K_DIRECT, 1)) : (void)0)
// The last opcodes, for the rounds of a wait loop that are not stepped through.
// The shipped sources skip them, the oracle's do not. Both have to count the same.
static __attribute__((unused)) unsigned lab_round[LAB_COUNTERS];
static __attribute__((unused)) unsigned short lab_recent[256];
#define LAB_OPCODE(opcode) (++lab_opcodes[(opcode) & 0xFFFF], lab_recent[lab_counts[LAB_M68K_INSTRUCTIONS] % 256] = (opcode))
#define LAB_LOOP_ROUND() do { \
    for (unsigned i = 0; i < LAB_COUNTERS; ++i) lab_round[i] = lab_counts[i]; \
} while (0)
#define LAB_LOOP_SKIP(rounds) do { \
    const unsigned skip = (rounds), last = lab_counts[LAB_M68K_INSTRUCTIONS]; \
    const unsigned length = last - lab_round[LAB_M68K_INSTRUCTIONS]; \
    for (unsigned i = 0; i < length; ++i) lab_opcodes[lab_recent[(last - i) % 256]] += skip; \
    for (unsigned i = 0; i < LAB_COUNTERS; ++i) lab_counts[i] += (lab_counts[i] - lab_round[i]) * skip; \
    LAB_ADD(M68K_SKIPPED, length * skip); \
} while (0)
// An operator is silent from an attenuation of 0x340: InversePow2 then shifts
// everything out. It is idle once its envelope has run out as well.
#define LAB_FM_SAMPLE(state) do { \
    for (unsigned c = 0; c < 6; ++c) { \
        unsigned idle = 0; \
        for (unsigned o = 0; o < 4; ++o) { \
            const FM_Operator *op = &(state)->channels[c].state.operators[o]; \
            LAB_ADD(FM_SILENT_OPERATORS, !op->ssgeg.enabled && op->attenuation + op->total_level >= 0x340); \
            idle += !op->ssgeg.enabled && op->attenuation == 0x3FF && op->envelope_mode == FM_OPERATOR_ENVELOPE_MODE_RELEASE; \
        } \
        LAB_ADD(FM_IDLE_OPERATORS, idle); \
        LAB_ADD(FM_IDLE_CHANNELS, idle == 4); \
    } \
} while (0)
#define LAB_PSG_FRAMES(state, frames) LAB_ADD(PSG_SILENT_SAMPLES, (frames) * \
    (((state).tones[0].attenuation == 15) + ((state).tones[1].attenuation == 15) + ((state).tones[2].attenuation == 15) + ((state).noise.attenuation == 15)))
#define LAB_TILE(byte0, byte1, byte2, byte3) (LAB_ADD(TILES, 1), LAB_ADD(BLANK_TILES, !((byte0) | (byte1) | (byte2) | (byte3))))
#define READS LAB_READS
#define WRITES LAB_WRITES
#define DMA_READS LAB_DMA_READS
#define Z80_WINDOW_READS LAB_Z80_WINDOW_READS
#define Z80_WINDOW_WRITES LAB_Z80_WINDOW_WRITES
#else
#define LAB_ADD(name, n) ((void)0)
#define LAB_BUS_KIND(kind, address) ((void)0)
#define LAB_STREAM(address, program_counter) ((void)0)
#define LAB_DIRECT(page, kind, word_address) ((void)0)
#define LAB_OPCODE(opcode) ((void)0)
#define LAB_LOOP_ROUND() ((void)0)
#define LAB_LOOP_SKIP(rounds) ((void)0)
#define LAB_FM_SAMPLE(state) ((void)0)
#define LAB_PSG_FRAMES(state, frames) ((void)0)
#define LAB_TILE(byte0, byte1, byte2, byte3) ((void)0)
#endif
#define LAB(name) LAB_ADD(name, 1)
#define LAB_BUS(kind, address) LAB_BUS_KIND(kind, address)
