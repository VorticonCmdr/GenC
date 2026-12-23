/* Runs SingleStepTests/z80 packs, as written by fetch.py, on clownz80. */
#include "runner.h"

#include "libraries/clownz80/source/common.h"
#include "libraries/clownz80/source/interpreter.h"

/* Same order as fetch.py. */
enum { PC, SP, IX, IY, AF2, BC2, DE2, HL2, WZ, PAIRS };
enum { A, F, B, C, D, E, H, L, I, R, IM, IFF1, IFF2, Q, P, EI, BYTES };
enum { FLAGS = 0xd7, XY = 0x28 };

typedef struct {
    u16 pair[PAIRS];
    u8 byte[BYTES], ram_count;
    const u8 *ram;
} State;

static u8 memory[0x10000];
static Accesses got, ports;
static u8 port_input;

static cc_u16f read_memory(void *user, cc_u16f address) {
    (void)user;
    add_access(&got, 'r', address & 0xffff, 0, 0);
    return memory[address & 0xffff];
}

static void write_memory(void *user, cc_u16f address, cc_u16f value) {
    (void)user;
    add_access(&got, 'w', address & 0xffff, (u16)value, 0xff);
    memory[address & 0xffff] = (u8)value;
}

/* The packs list port accesses after those to memory, so they are kept apart. */
static cc_u16f read_port(void *user, cc_u16f address) {
    (void)user;
    add_access(&ports, 'i', address, port_input, 0xff);
    return port_input;
}

static void write_port(void *user, cc_u16f address, cc_u16f value) {
    (void)user;
    add_access(&ports, 'o', address, (u16)value, 0xff);
}

static void ignore_log(void *user, const char *format, ...) { (void)user; (void)format; }

static const ClownZ80_ReadAndWriteCallbacks callbacks = {read_memory, write_memory, read_port, write_port, ignore_log, NULL};

static const u8 *read_state(const u8 *p, State *state) {
    for (int i = 0; i < PAIRS; i++, p += 2) state->pair[i] = get16(p);
    memcpy(state->byte, p, BYTES);
    p += BYTES;
    state->ram_count = *p++;
    state->ram = p;
    return p + state->ram_count * 3;
}

static void set_up(void) { ClownZ80_Constant_Initialise(); }

static u32 test_count(const u8 **cursor) {
    *cursor += 4;
    return get32(*cursor - 4);
}

static Result run_test(const u8 **cursor, u32 index, int show) {
    static const char *const pair_name[] = {"pc", "sp", "ix", "iy", "af'", "bc'", "de'", "hl'"};
    static const char *const byte_name[] = {"a", "f", "b", "c", "d", "e", "h", "l", "i", "r", "im", "iff1", "iff2"};
    State before, want, after;
    Accesses expected = {.count = 0};
    Result result = {0};
    ClownZ80_State z80;
    const u8 *p = read_state(read_state(*cursor, &before), &want);
    const unsigned want_cycles = *p++;
    unsigned cycles = 0;

    for (unsigned n = *p++; n; n--, p += 4) {
        add_access(&expected, (char)p[0], get16(p + 1), p[3], p[0] == 'r' ? 0 : 0xff);
        if (p[0] == 'i') port_input = p[3];
    }
    *cursor = p;

    memset(&z80, 0, sizeof z80);
    ClownZ80_State_Initialise(&z80);
    z80.program_counter = before.pair[PC];
    z80.stack_pointer = before.pair[SP];
    z80.ixh = before.pair[IX] >> 8, z80.ixl = before.pair[IX] & 0xff;
    z80.iyh = before.pair[IY] >> 8, z80.iyl = before.pair[IY] & 0xff;
    z80.a_ = before.pair[AF2] >> 8, z80.f_ = before.pair[AF2] & 0xff;
    z80.b_ = before.pair[BC2] >> 8, z80.c_ = before.pair[BC2] & 0xff;
    z80.d_ = before.pair[DE2] >> 8, z80.e_ = before.pair[DE2] & 0xff;
    z80.h_ = before.pair[HL2] >> 8, z80.l_ = before.pair[HL2] & 0xff;
    z80.a = before.byte[A], z80.f = before.byte[F], z80.b = before.byte[B], z80.c = before.byte[C];
    z80.d = before.byte[D], z80.e = before.byte[E], z80.h = before.byte[H], z80.l = before.byte[L];
    z80.i = before.byte[I], z80.r = before.byte[R];
    z80.interrupt_mode = before.byte[IM];
    z80.interrupt_delayed = before.byte[EI];
    z80.interrupts_enabled = before.byte[IFF1], z80.interrupts_enabled_backup = before.byte[IFF2];

    for (int i = 0; i < before.ram_count; i++) memory[get16(before.ram + i * 3)] = before.ram[i * 3 + 2];
    got.count = ports.count = 0;
    /* The core treats a DD or FD prefix as an instruction of its own. */
    do cycles += ClownZ80_DoInstruction(&z80, &callbacks);
    while (z80.register_mode != CLOWNZ80_REGISTER_MODE_HL);

    for (unsigned i = 0; i < ports.count; i++) {
        const Access *a = &ports.item[i];
        add_access(&got, a->kind, a->address, a->value, a->mask);
    }

    after = before; /* The core has no WZ, Q or P. */
    after.pair[PC] = z80.program_counter;
    after.pair[SP] = z80.stack_pointer;
    after.pair[IX] = (u16)(z80.ixh << 8 | z80.ixl);
    after.pair[IY] = (u16)(z80.iyh << 8 | z80.iyl);
    after.pair[AF2] = (u16)(z80.a_ << 8 | z80.f_);
    after.pair[BC2] = (u16)(z80.b_ << 8 | z80.c_);
    after.pair[DE2] = (u16)(z80.d_ << 8 | z80.e_);
    after.pair[HL2] = (u16)(z80.h_ << 8 | z80.l_);
    after.byte[A] = z80.a, after.byte[F] = z80.f, after.byte[B] = z80.b, after.byte[C] = z80.c;
    after.byte[D] = z80.d, after.byte[E] = z80.e, after.byte[H] = z80.h, after.byte[L] = z80.l;
    after.byte[I] = z80.i, after.byte[R] = z80.r;
    after.byte[IM] = z80.interrupt_mode;
    after.byte[EI] = z80.interrupt_delayed;
    after.byte[IFF1] = z80.interrupts_enabled, after.byte[IFF2] = z80.interrupts_enabled_backup;

    if (after.pair[PC] != want.pair[PC]) result.fail |= FAIL_PC;
    for (int i = SP; i <= HL2; i++) if (after.pair[i] != want.pair[i]) result.fail |= FAIL_REGS;
    for (int i = A; i <= IFF2; i++) if (i != F && after.byte[i] != want.byte[i]) result.fail |= FAIL_REGS;
    if (after.byte[EI] != want.byte[EI]) result.fail |= FAIL_REGS;
    if ((after.byte[F] ^ want.byte[F]) & FLAGS) result.fail |= FAIL_FLAGS;
    if ((after.byte[F] ^ want.byte[F]) & XY) result.fail |= FAIL_XY;
    if (cycles != want_cycles) result.fail |= FAIL_CYCLES;
    for (int i = 0; i < want.ram_count; i++)
        if (memory[get16(want.ram + i * 3)] != want.ram[i * 3 + 2]) result.fail |= FAIL_RAM;
    for (unsigned i = 0; i < got.count; i++) {
        if (got.item[i].kind != 'w') continue;
        int listed = 0;
        for (int j = 0; j < want.ram_count; j++) listed |= get16(want.ram + j * 3) == got.item[i].address;
        if (!listed) result.fail |= FAIL_RAM;
    }
    result.fail |= compare_accesses(&expected, &got);

    if (show) {
        printf("test %u, fail bits %02x, %u cycles, want %u\n", index, result.fail, cycles, want_cycles);
        for (int i = 0; i <= HL2; i++) show_field(pair_name[i], before.pair[i], want.pair[i], after.pair[i]);
        show_field("ei", before.byte[EI], want.byte[EI], after.byte[EI]);
        for (int i = 0; i <= IFF2; i++) show_field(byte_name[i], before.byte[i], want.byte[i], after.byte[i]);
        for (int i = 0; i < want.ram_count; i++) {
            const u16 at = get16(want.ram + i * 3);
            if (memory[at] != want.ram[i * 3 + 2]) printf("  (%04x) want %02x, got %02x\n", at, want.ram[i * 3 + 2], memory[at]);
        }
        show_accesses("want", &expected);
        show_accesses("got ", &got);
    }

    result.single = mix(0, cycles);
    for (int i = 0; i <= HL2; i++) result.single = mix(result.single, after.pair[i]);
    for (int i = 0; i <= IFF2; i++) result.single = mix(result.single, after.byte[i]);
    result.single = mix(result.single, after.byte[EI] << 1 | z80.halted);
    for (unsigned i = 0; i < got.count; i++) {
        const Access *a = &got.item[i];
        result.single = mix(result.single, (u64)a->kind << 32 | a->address << 8 | a->value);
        if (a->kind == 'w') memory[a->address] = 0;
    }
    for (int i = 0; i < before.ram_count; i++) memory[get16(before.ram + i * 3)] = 0;
    return result;
}
