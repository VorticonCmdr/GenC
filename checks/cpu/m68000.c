/* Runs SingleStepTests/m68000 files (.json.bin, unchanged) on clown68000. */
#include "runner.h"
#include "m68000-bus.h"

/* Register order in the files. */
enum { D0, A0 = 8, USP = 15, SSP, SR, PC, PREFETCH, REGISTERS = PREFETCH + 2 };
/* Exception stack frame fields, for Result.frame. */
enum { FRAME_STATUS = 1, FRAME_ADDRESS = 2, FRAME_OPCODE = 4, FRAME_SR = 8, FRAME_PC = 16, FRAME_MISSING = 32,
       OUTSIDE_FRAME = 64 };

typedef struct {
    u32 reg[REGISTERS];
    u32 ram_count;
    const u8 *ram;
} State;

typedef struct {
    u32 cycles, vector;
    u32 program_reads[64];
    unsigned program_read_count;
    Accesses data;
} Bus;

static const u8 *read_state(const u8 *p, State *state) {
    p += 8;
    for (int i = 0; i < REGISTERS; i++, p += 4) state->reg[i] = get32(p);
    state->ram_count = get32(p);
    state->ram = p + 4;
    return state->ram + state->ram_count * 6;
}

static int in_stream(u32 start, u32 address) { return (address - start & 0xffffff) < 10; }

/* Splits the transaction list into program reads and data accesses. The
   cancelled address-error cycles (kinds 4 and 5) never reach a real bus. */
static const u8 *read_bus_use(const u8 *p, u32 start, Bus *bus) {
    u32 previous_kind = 0, previous_address = 0, vector_address = 0;
    p += 8;
    bus->cycles = get32(p);
    bus->vector = bus->program_read_count = bus->data.count = 0;
    u32 count = get32(p + 4);
    for (p += 8; count; count--) {
        const u32 kind = *p;
        p += 5;
        if (!kind) continue;
        const u32 function = get32(p), address = get32(p + 4);
        const u16 value = get16(p + 8);
        const u16 mask = (get32(p + 12) ? 0xff00 : 0) | (get32(p + 16) ? 0xff : 0);
        p += 20;
        /* A vector fetch directly follows the last write of the stack frame. */
        if (kind == 2 && function == 5 && previous_kind == 1 && address < 0x100 && address % 4 == 0)
            vector_address = address;
        else if (vector_address && kind == 2 && previous_address == vector_address && address == vector_address + 2)
            bus->vector = vector_address / 4;
        else
            vector_address = 0;
        previous_kind = kind, previous_address = address;
        if (kind > 3) continue;
        if ((function & 3) == 2) {
            if (bus->program_read_count == 64) exit(2);
            bus->program_reads[bus->program_read_count++] = address;
        } else if (kind == 1 || !in_stream(start, address)) {
            add_access(&bus->data, kind == 1 ? 'w' : 'r', address, value, mask);
        }
    }
    return p;
}

/* The core does not mark instruction fetches, so drop reads the suite made from
   program space and reads from the instruction itself. */
static void drop_program_reads(u32 start, const Bus *bus) {
    unsigned kept = 0;
    for (unsigned i = 0; i < got.count; i++) {
        int program = got.item[i].kind == 'r' && in_stream(start, got.item[i].address);
        for (unsigned j = 0; j < bus->program_read_count && got.item[i].kind == 'r'; j++)
            program |= bus->program_reads[j] == got.item[i].address;
        if (!program) got.item[kept++] = got.item[i];
    }
    got.count = kept;
}

static u32 listed_word(const State *state, u32 address) {
    for (u32 i = 0; i < state->ram_count; i++)
        if (get32(state->ram + i * 6) == (address & 0xffffff)) return get16(state->ram + i * 6 + 4);
    return 0x10000;
}

static void load(const State *state, const State *want, u32 start) {
    memset(&cpu, 0, sizeof cpu);
    for (int i = 0; i < 8; i++) cpu.data_registers[i] = state->reg[D0 + i];
    for (int i = 0; i < 7; i++) cpu.address_registers[i] = state->reg[A0 + i];
    cpu.user_stack_pointer = state->reg[USP];
    cpu.supervisor_stack_pointer = state->reg[SSP];
    cpu.address_registers[7] = state->reg[state->reg[SR] & 0x2000 ? SSP : USP];
    cpu.status_register = (cc_u16l)state->reg[SR];
    cpu.program_counter = start;
    /* A word that is written but not listed at the start was 0 in the suite,
       which shows in the untouched half after a byte write. */
    for (u32 i = 0; i < want->ram_count; i++) poke(get32(want->ram + i * 6), 0);
    for (u32 i = 0; i < state->ram_count; i++) poke(get32(state->ram + i * 6), get16(state->ram + i * 6 + 4));
}

static u8 compare_frame(const State *want, u32 vector) {
    const u32 frame = want->reg[SSP];
    const int rest = vector == 3 ? 8 : 0;
    u8 result = 0;
    const u32 size = vector == 3 ? 14 : 6;
    for (u32 i = 0; i < want->ram_count; i++) {
        const u32 at = get32(want->ram + i * 6);
        if ((at - frame & 0xffffff) >= size && peek(at) != get16(want->ram + i * 6 + 4)) result |= OUTSIDE_FRAME;
    }
    if (supervisor_stack() != frame) return result | FRAME_MISSING;
    #define DIFFERS(offset) (listed_word(want, frame + (offset)) != peek(frame + (offset)))
    if (vector == 3) {
        if (DIFFERS(0)) result |= FRAME_STATUS;
        if (DIFFERS(2) || DIFFERS(4)) result |= FRAME_ADDRESS;
        if (DIFFERS(6)) result |= FRAME_OPCODE;
    }
    if (DIFFERS(rest)) result |= FRAME_SR;
    if (DIFFERS(rest + 2) || DIFFERS(rest + 4)) result |= FRAME_PC;
    #undef DIFFERS
    return result;
}

#ifdef CLOWN68000_PAGE_WORDS
enum { MAPS = 16, PAGES = 0x800000 / CLOWN68000_PAGE_WORDS };
static Clown68000_DirectMemory maps[MAPS];

/* The first map has every page. In the others a page is direct, direct for reads only, or not at all. */
static void fill_maps(void) {
    u64 state = 2;
    for (int map = 0; map < MAPS; map++)
        for (int page = 0; page < PAGES; page++) {
            const unsigned choice = (unsigned)((state = mix(state, page)) >> 40) % 4;
            u16 *const words = memory + page * CLOWN68000_PAGE_WORDS;
            maps[map].read[page] = map && choice == 0 ? NULL : words;
            maps[map].write[page] = map && choice < 2 ? NULL : words;
        }
}

static u64 run_mapped(const State *before, const State *want, u32 start, u32 index, int with_callbacks) {
    u64 hash = 0;
    load(before, want, start);
    callback_hash = 0;
    for (u32 round = 0; round < 3; round++) {
        stop_every = round == 1 ? 13 : 0;
        Clown68000_Interrupt(&cpu, (index + round * 3) % 8);
        hash = mix(hash, with_callbacks ? Clown68000_DoCycles(&cpu, &callbacks, 90 + index % 64)
                                        : Clown68000_DoCyclesDirect(&cpu, &callbacks, direct, 90 + index % 64));
        hash = mix(hash_state(hash), callback_hash);
    }
    stop_every = 0;
    return hash;
}

/* The baseline knows only callbacks. So run the test with them, and again with
   some pages direct: what the CPU does, and what it still asks for and when,
   must not depend on that. */
static void check_direct(const State *before, const State *want, u32 start, u32 index) {
    static Undo after[sizeof undo / sizeof *undo];
    direct = &maps[index % MAPS];
    const u64 expected = run_mapped(before, want, start, index, 1);
    const unsigned count = undo_count;
    for (unsigned i = 0; i < count; i++) after[i].word = undo[i].word, after[i].value = memory[undo[i].word];
    restore_memory();
    /* A direct write is not in the undo list. */
    for (unsigned i = 0; i < count; i++) poke(after[i].word * 2, memory[after[i].word]);
    int same = run_mapped(before, want, start, index, 0) == expected;
    for (unsigned i = 0; i < count; i++) same &= memory[after[i].word] == after[i].value;
    direct = NULL;
    restore_memory();
    if (!same) {
        fprintf(stderr, "test %u: direct memory differs from callbacks\n", index);
        exit(1);
    }
}
#endif

static void set_up(void) {
    fill_memory();
#ifdef CLOWN68000_PAGE_WORDS
    fill_maps();
#endif
}

static u32 test_count(const u8 **cursor) {
    *cursor += 8;
    return get32(*cursor - 4);
}

static Result run_test(const u8 **cursor, u32 index, int show) {
    static const char *const names[] = {"d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "a0", "a1",
                                        "a2", "a3", "a4", "a5", "a6", "usp", "ssp", "sr", "pc"};
    static Bus bus;
    State before, want;
    Result result = {0};
    u32 after[PC + 1];
    const u8 *p = *cursor + 8;
    const u32 name_length = get32(p + 8);
    const char *const name = (const char *)p + 12;

    p = read_state(p + 12 + name_length, &before);
    p = read_state(p, &want);
    /* The suite's PC is the next prefetch address, two words past the
       instruction about to run. The core's PC is that instruction's address. */
    const u32 start = before.reg[PC] - 4;
    *cursor = read_bus_use(p, start, &bus);
    /* STOP does not refill the prefetch queue, so there the two agree. */
    const u32 want_pc = want.reg[PC] - (before.reg[PREFETCH] == 0x4e72 && !bus.vector ? 0 : 4);

    load(&before, &want, start);
    got.count = 0;
    bus_hash = 0;
    logging = 1;
    const u32 cycles = Clown68000_DoCycles(&cpu, &callbacks, 1);
    logging = 0;
    drop_program_reads(start, &bus);

    for (int i = 0; i < 8; i++) after[D0 + i] = cpu.data_registers[i];
    for (int i = 0; i < 7; i++) after[A0 + i] = cpu.address_registers[i];
    after[USP] = user_stack();
    after[SSP] = supervisor_stack();
    after[SR] = cpu.status_register;
    after[PC] = cpu.program_counter;

    for (int i = D0; i <= SSP; i++) if (after[i] != want.reg[i]) result.fail |= FAIL_REGS;
    if (after[SR] != want.reg[SR]) result.fail |= FAIL_FLAGS;
    if (after[PC] != want_pc) result.fail |= FAIL_PC;
    if (cycles != bus.cycles) result.fail |= FAIL_CYCLES;
    for (u32 i = 0; i < want.ram_count; i++)
        if (peek(get32(want.ram + i * 6)) != get16(want.ram + i * 6 + 4)) result.fail |= FAIL_RAM;
    for (unsigned i = 0; i < got.count; i++)
        if (got.item[i].kind == 'w' && listed_word(&want, got.item[i].address) == 0x10000) result.fail |= FAIL_RAM;
    result.fail |= compare_accesses(&bus.data, &got);
    result.vector = (u8)bus.vector;
    if (bus.vector) result.frame = compare_frame(&want, bus.vector);

    if (show) {
        printf("test %.*s, fail bits %02x, %u cycles, want %u", (int)name_length, name, result.fail, cycles, bus.cycles);
        if (bus.vector) printf(", vector %u, frame bits %02x", bus.vector, result.frame);
        printf("%s\n", cpu.halted ? ", halted" : "");
        for (int i = 0; i <= PC; i++) show_field(names[i], before.reg[i] - (i == PC ? 4 : 0), i == PC ? want_pc : want.reg[i], after[i]);
        for (u32 i = 0; i < want.ram_count; i++) {
            const u32 at = get32(want.ram + i * 6);
            const u16 value = get16(want.ram + i * 6 + 4);
            if (peek(at) != value) printf("  (%06x) want %04x, got %04x\n", at, value, peek(at));
        }
        show_accesses("want", &bus.data);
        show_accesses("got ", &got);
    }
    result.single = hash_state(mix(bus_hash, cycles));
    restore_memory();

    /* The suite never runs past one instruction. What follows an exception in
       the same call matters to M2, so also hash a longer run: random code after
       the instruction, interrupts at varying levels, and early stops. */
    load(&before, &want, start);
    bus_hash = 0;
    for (u32 round = 0; round < 3; round++) {
        stop_every = round == 1 ? 13 : 0;
        Clown68000_Interrupt(&cpu, (index + round * 3) % 8);
        bus_hash = hash_state(mix(bus_hash, Clown68000_DoCycles(&cpu, &callbacks, 90 + index % 64)));
    }
    stop_every = 0;
    result.run_on = bus_hash;
    restore_memory();
#ifdef CLOWN68000_PAGE_WORDS
    check_direct(&before, &want, start, index);
#endif
    return result;
}
