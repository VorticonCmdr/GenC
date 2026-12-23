/* Flat 16 MB bus for clown68000, shared by m68000.c and cases.c. Unlisted
   memory holds pseudo-random words, so a stray read cannot look like a right one. */
#ifndef M68000_BUS_H
#define M68000_BUS_H

#include "libraries/clown68000/source/interpreter/clown68000.h"

typedef struct {
    u32 word;
    u16 value;
} Undo;

static u16 *memory;
static Undo undo[4096];
static unsigned undo_count;
static Accesses got;
static int logging;   /* Keep accesses in `got`. */
static u32 stop_every; /* Nonzero: ask the core to stop at some addresses. */
static u64 bus_hash;
#ifdef CLOWN68000_PAGE_WORDS
/* A choice of pages that the core may reach without callbacks. `callback_hash`
   covers only the accesses that still need one, however the core is run. */
static const Clown68000_DirectMemory *direct;
static u64 callback_hash;
#endif
static Clown68000_State cpu;

static void poke(u32 address, u16 value) {
    const u32 word = address >> 1 & 0x7fffff;
    if (undo_count == sizeof undo / sizeof *undo) { fprintf(stderr, "too many writes\n"); exit(2); }
    undo[undo_count].word = word;
    undo[undo_count++].value = memory[word];
    memory[word] = value;
}

static u16 peek(u32 address) { return memory[address >> 1 & 0x7fffff]; }

static void restore_memory(void) {
    while (undo_count) undo_count--, memory[undo[undo_count].word] = undo[undo_count].value;
}

static void log_access(char kind, u32 word, u16 value, u16 mask, u32 cycle, cc_bool *stop) {
    if (logging) add_access(&got, kind, word * 2, value, mask);
    bus_hash = mix(bus_hash, (u64)kind << 56 | (u64)word << 32 | (u64)mask << 16 | (value & mask));
    bus_hash = mix(bus_hash, cycle);
#ifdef CLOWN68000_PAGE_WORDS
    if (direct && (kind == 'r' ? direct->read[word / CLOWN68000_PAGE_WORDS] : direct->write[word / CLOWN68000_PAGE_WORDS])) return;
    callback_hash = mix(mix(callback_hash, (u64)kind << 56 | (u64)word << 32 | (u64)mask << 16 | (value & mask)), cycle);
#endif
    if (stop_every && word % stop_every == 0) *stop = cc_true;
}

static cc_u16f read_bus(const void *user, cc_u32f word, cc_bool high, cc_bool low, cc_u32f cycle, cc_bool *stop) {
    (void)user;
    log_access('r', word, memory[word], (high ? 0xff00 : 0) | (low ? 0xff : 0), cycle, stop);
    return memory[word];
}

static void write_bus(const void *user, cc_u32f word, cc_bool high, cc_bool low, cc_u32f cycle, cc_bool *stop, cc_u16f value) {
    const u16 mask = (high ? 0xff00 : 0) | (low ? 0xff : 0);
    (void)user;
    log_access('w', word, (u16)value, mask, cycle, stop);
    poke(word * 2, (u16)((memory[word] & ~mask) | (value & mask)));
}

static void acknowledge(const void *user) {
    (void)user;
    bus_hash = mix(bus_hash, 0xac);
    Clown68000_Interrupt(&cpu, 0);
}

static const Clown68000_ReadWriteCallbacks callbacks = {read_bus, write_bus, acknowledge, NULL};

static void fill_memory(void) {
    u64 state = 1;
    memory = malloc(0x1000000);
    if (!memory) exit(2);
    for (u32 i = 0; i < 0x800000; i++) state = mix(state, i), memory[i] = (u16)(state >> 40);
}

static u32 supervisor_stack(void) {
    return cpu.status_register & 0x2000 ? cpu.address_registers[7] : cpu.supervisor_stack_pointer;
}

static u32 user_stack(void) {
    return cpu.status_register & 0x2000 ? cpu.user_stack_pointer : cpu.address_registers[7];
}

static u64 hash_state(u64 hash) {
    for (int i = 0; i < 8; i++) hash = mix(hash, cpu.data_registers[i]);
    for (int i = 0; i < 7; i++) hash = mix(hash, cpu.address_registers[i]);
    hash = mix(mix(hash, supervisor_stack()), user_stack());
    hash = mix(mix(hash, cpu.program_counter), cpu.status_register);
    hash = mix(hash, cpu.instruction_register);
    return mix(hash, (u64)cpu.halted << 16 | (u64)cpu.stopped << 8 | cpu.pending_interrupt);
}

#endif
