/* Z80 cases the public suite leaves out: HALT, interrupts, reset. Prints one
   block per case, with the documented outcome judged. The sources are
     UM   Zilog Z80 CPU User Manual (UM0080)
     TUZD Sean Young, The Undocumented Z80 Documented
   Nothing drives the data bus during an interrupt acknowledge, as on a Mega
   Drive, so the CPU reads FF from it. */
#include "harness.h"

#include "libraries/clownz80/source/common.h"
#include "libraries/clownz80/source/interpreter.h"

enum { CODE = 0x0100, STACK = 0x8000, DATA = 0x9000, VECTORS = 0x90, HANDLER = 0x0200 };
enum { NOP = 0x00, HALT = 0x76, DI = 0xf3, EI = 0xfb, RET = 0xc9, INC_A = 0x3c };

static u8 memory[0x10000];
static ClownZ80_State cpu;
static Accesses got;
static unsigned out_of_range; /* accesses outside the 64 KiB, which the console does not expect */

static cc_u16f read_memory(void *user, cc_u16f address) {
    (void)user;
    out_of_range += address > 0xffff;
    add_access(&got, 'r', address, memory[address & 0xffff], 0xff);
    return memory[address & 0xffff];
}

static void write_memory(void *user, cc_u16f address, cc_u16f value) {
    (void)user;
    out_of_range += address > 0xffff;
    add_access(&got, 'w', address, (u16)value, 0xff);
    memory[address & 0xffff] = (u8)value;
}

static cc_u16f read_port(void *user, cc_u16f address) {
    (void)user;
    add_access(&got, 'i', address, 0xff, 0xff);
    return 0xff;
}

static void write_port(void *user, cc_u16f address, cc_u16f value) {
    (void)user;
    add_access(&got, 'o', address, (u16)value, 0xff);
}

static void ignore_log(void *user, const char *format, ...) { (void)user; (void)format; }

static const ClownZ80_ReadAndWriteCallbacks callbacks = {read_memory, write_memory, read_port, write_port, ignore_log, NULL};

/* Program at CODE, NOPs everywhere else, A = 0, interrupts off, line released. */
static void start(unsigned count, const u8 *program) {
    memset(memory, NOP, sizeof memory);
    memcpy(memory + CODE, program, count);
    memset(&cpu, 0, sizeof cpu);
    ClownZ80_State_Initialise(&cpu);
    cpu.program_counter = CODE;
    cpu.stack_pointer = STACK;
    cpu.i = VECTORS;
    memory[VECTORS << 8 | 0xff] = HANDLER & 0xff;
    memory[(VECTORS << 8 | 0xff) + 1] = HANDLER >> 8;
    out_of_range = 0;
}

static void enable(unsigned mode) {
    cpu.interrupt_mode = mode;
    cpu.interrupts_enabled = cpu.interrupts_enabled_backup = cc_true;
}

/* One call of the core: an instruction, a prefix, an accepted interrupt or a cycle of HALT. */
static unsigned step(void) {
    got.count = 0;
    const unsigned cycles = ClownZ80_DoInstruction(&cpu, &callbacks);
    printf("  %2u cycles: pc %04x sp %04x af %02x%02x r %02x iff %u%u%s ", cycles, cpu.program_counter, cpu.stack_pointer,
           cpu.a, cpu.f, cpu.r, cpu.interrupts_enabled, cpu.interrupts_enabled_backup, cpu.halted ? " halted" : "");
    for (unsigned i = 0; i < got.count; i++) printf(" %c%04x=%02x", got.item[i].kind, got.item[i].address, got.item[i].value);
    printf("\n");
    return cycles;
}

static unsigned steps(unsigned count) {
    unsigned cycles = 0;
    while (count--) cycles += step();
    return cycles;
}

#define PROGRAM(...) (unsigned)sizeof((u8[]){__VA_ARGS__}), (u8[]){__VA_ARGS__}

static void title(const char *name) { printf("%s\n", name); }
static void judge(int right) { printf("  manual: %s\n", right && !out_of_range ? "agrees" : "differs"); }
static void line(cc_bool level) { ClownZ80_Interrupt(&cpu, level); }

/* True after an interrupt that has just been accepted. */
static int took(u16 vector, u16 return_address) {
    return cpu.program_counter == vector && cpu.stack_pointer == STACK - 2 && !cpu.interrupts_enabled && !cpu.interrupts_enabled_backup
        && !cpu.halted && (memory[STACK - 1] << 8 | memory[STACK - 2]) == return_address;
}

static void modes(void) {
    /* UM, "Interrupt Response" and "Interrupt Acknowledge Cycle": 13 cycles in modes 0 (for RST) and 1, 19 in mode 2.
       TUZD: the acknowledge cycle increments R. */
    static const struct { const char *name; u16 vector; unsigned cycles; } list[] = {
        {"mode 0 runs the FF on the bus, RST 38h", 0x38, 13},
        {"mode 1", 0x38, 13},
        {"mode 2 reads the vector at I:FF", HANDLER, 19},
    };
    for (unsigned mode = 0; mode < 3; mode++) {
        title(list[mode].name);
        start(PROGRAM(NOP));
        enable(mode);
        line(cc_true);
        const unsigned cycles = step();
        judge(cycles == list[mode].cycles && took(list[mode].vector, CODE) && cpu.r == 1);
    }
    title("IM 2 selects mode 2, IM 0 mode 0");
    start(PROGRAM(0xed, 0x5e, 0xed, 0x46, EI, NOP));
    step();
    const int second = cpu.interrupt_mode == 2;
    step();
    judge(second && cpu.interrupt_mode == 0);
}

static void enabling(void) {
    /* UM, EI: maskable interrupts stay disabled during EI and the instruction after it. */
    title("EI, INC A: accepted after INC A");
    start(PROGRAM(EI, INC_A, INC_A));
    line(cc_true);
    steps(3);
    judge(took(0x38, CODE + 2) && cpu.a == 1);

    title("EI, EI, INC A: accepted after INC A");
    start(PROGRAM(EI, EI, INC_A, INC_A));
    line(cc_true);
    steps(4);
    judge(took(0x38, CODE + 3) && cpu.a == 1);

    title("EI, RET: the return address has left the stack before the next interrupt");
    start(PROGRAM(EI, RET));
    cpu.stack_pointer = STACK - 2;
    memory[STACK - 2] = DATA & 0xff, memory[STACK - 1] = DATA >> 8;
    line(cc_true);
    steps(3);
    judge(took(0x38, DATA));

    title("EI, DI: not accepted");
    start(PROGRAM(EI, DI, INC_A));
    line(cc_true);
    steps(3);
    judge(cpu.a == 1 && cpu.program_counter == CODE + 3 && !cpu.interrupts_enabled && !cpu.interrupts_enabled_backup);

    title("EI, HALT: accepted right after HALT");
    start(PROGRAM(EI, HALT, INC_A));
    line(cc_true);
    steps(3);
    judge(took(0x38, CODE + 2));
}

static void line_level(void) {
    /* UM, "Interrupt Response": the line is sampled at the end of each instruction. It is a level and is not latched. */
    title("line released before EI: no interrupt");
    start(PROGRAM(NOP, EI, INC_A, INC_A));
    line(cc_true);
    step();
    line(cc_false);
    steps(3);
    judge(cpu.a == 2 && cpu.program_counter == CODE + 4);

    title("line held while a short handler ends: a second interrupt");
    start(PROGRAM(INC_A, INC_A));
    enable(1);
    memory[0x38] = EI, memory[0x39] = RET;
    line(cc_true);
    steps(4);
    judge(took(0x38, CODE) && cpu.a == 0);

    title("line released while the handler runs: one interrupt");
    start(PROGRAM(INC_A, INC_A));
    enable(1);
    memory[0x38] = EI, memory[0x39] = RET;
    line(cc_true);
    step();
    line(cc_false);
    steps(4);
    judge(cpu.a == 2 && cpu.stack_pointer == STACK && cpu.program_counter == CODE + 2);

    title("line raised during an instruction: accepted at its end");
    start(PROGRAM(0x34, INC_A)); /* INC (HL) */
    enable(1);
    step();
    line(cc_true);
    step();
    judge(took(0x38, CODE + 1) && cpu.a == 0);
}

static void prefixes(void) {
    /* TUZD, "Interrupts": none is accepted between a DD or FD and what follows it. */
    title("DD, DD, FD, LD IY,nn: accepted after the whole instruction");
    start(PROGRAM(0xdd, 0xdd, 0xfd, 0x21, 0x34, 0x12, INC_A));
    enable(1);
    step();
    line(cc_true);
    steps(4);
    judge(took(0x38, CODE + 6) && cpu.iyh == 0x12 && cpu.iyl == 0x34);

    title("EI, then a prefixed instruction: accepted after it");
    start(PROGRAM(EI, 0xdd, 0x23, INC_A)); /* INC IX */
    line(cc_true);
    steps(4);
    judge(took(0x38, CODE + 3) && cpu.ixl == 1);
}

static void halting(void) {
    /* UM, HALT: the CPU executes NOPs until an interrupt or a reset, so 4 cycles at a time with memory refresh.
       The address stacked is that of the next instruction. */
    title("HALT with interrupts on: waits, then resumes behind itself");
    start(PROGRAM(HALT, INC_A));
    enable(1);
    memory[0x38] = 0xed, memory[0x39] = 0x4d; /* RETI */
    step();
    const unsigned waited = steps(5);
    const int asleep = cpu.halted && cpu.program_counter == CODE + 1 && cpu.r == 6 && cpu.a == 0 && waited == 20;
    line(cc_true);
    const unsigned taken = step();
    const int awake = took(0x38, CODE + 1) && taken == 13 && cpu.r == 7;
    line(cc_false);
    steps(2);
    judge(asleep && awake && cpu.a == 1 && cpu.program_counter == CODE + 2 && !cpu.halted);

    title("HALT in mode 2");
    start(PROGRAM(HALT, INC_A));
    enable(2);
    steps(2);
    line(cc_true);
    judge(step() == 19 && took(HANDLER, CODE + 1));

    title("HALT with interrupts off: only a reset ends it");
    start(PROGRAM(HALT, INC_A));
    line(cc_true);
    steps(4);
    const int stuck = cpu.halted && cpu.a == 0 && cpu.stack_pointer == STACK;
    memory[0] = INC_A;
    ClownZ80_Reset(&cpu);
    step();
    judge(stuck && !cpu.halted && cpu.a == 1 && cpu.program_counter == 1);
}

static void blocks(void) {
    /* UM, LDIR: interrupts are recognised after each transfer. The instruction is then fetched again. */
    title("LDIR is interrupted between transfers and continues");
    start(PROGRAM(0xed, 0xb0, INC_A));
    enable(1);
    memory[0x38] = 0xed, memory[0x39] = 0x4d; /* RETI */
    cpu.h = DATA >> 8, cpu.d = (DATA >> 8) + 1, cpu.c = 3;
    memory[DATA] = 1, memory[DATA + 1] = 2, memory[DATA + 2] = 3;
    unsigned cycles = step();
    line(cc_true);
    step();
    const int inside = took(0x38, CODE) && cpu.c == 2;
    line(cc_false);
    step();
    cycles += steps(2);
    judge(inside && cycles == 21 + 21 + 16 && !cpu.b && !cpu.c && cpu.program_counter == CODE + 2
          && memory[DATA + 0x100] == 1 && memory[DATA + 0x101] == 2 && memory[DATA + 0x102] == 3);

    /* UM, OTIR: B is decremented before it appears on the upper half of the address bus. 21 cycles, 16 for the last. */
    title("OTIR");
    start(PROGRAM(0xed, 0xb3));
    cpu.h = DATA >> 8, cpu.b = 2, cpu.c = 0x7f;
    memory[DATA] = 0x55, memory[DATA + 1] = 0xaa;
    cycles = step();
    const int first = got.count == 4 && got.item[3].kind == 'o' && got.item[3].address == 0x017f && got.item[3].value == 0x55;
    cycles += step();
    judge(first && cycles == 21 + 16 && got.item[3].address == 0x007f && got.item[3].value == 0xaa && (cpu.f & 0x40));
}

static void flip_flops(void) {
    /* UM, "Interrupt Enable/Disable": RETN copies IFF2 to IFF1. LD A,I and LD A,R copy IFF2 to P/V. */
    title("RETN restores IFF1 from IFF2");
    start(PROGRAM(0xed, 0x45));
    cpu.interrupts_enabled_backup = cc_true;
    step();
    judge(cpu.interrupts_enabled && cpu.interrupts_enabled_backup);

    title("DI, LD A,I, EI, LD A,I: P/V follows IFF2");
    start(PROGRAM(DI, 0xed, 0x57, EI, 0xed, 0x57));
    steps(2);
    const int off = !(cpu.f & 4);
    steps(2);
    judge(off && (cpu.f & 4));

    /* Zilog, "Z80 Family Questions and Answers", for NMOS parts. Not emulated: it needs one more flag in the state. */
    title("LD A,I interrupted at its end: P/V reads 0 although interrupts were on");
    start(PROGRAM(0xed, 0x57));
    enable(1);
    step();
    line(cc_true);
    step();
    judge(took(0x38, CODE + 2) && !(cpu.f & 4));
}

static void reset(void) {
    /* UM, RESET: clears the interrupt enable flip-flop, PC, I and R and sets mode 0. */
    title("reset");
    start(PROGRAM(EI));
    enable(2);
    cpu.r = 0x55;
    line(cc_true);
    step();
    ClownZ80_Reset(&cpu);
    judge(!cpu.program_counter && !cpu.i && !cpu.r && !cpu.interrupt_mode && !cpu.interrupts_enabled && !cpu.interrupts_enabled_backup);

    title("reset leaves the interrupt line alone: EI, NOP, then the interrupt");
    memory[0] = EI;
    steps(3);
    judge(cpu.program_counter == 0x38);
}

static void wrapping(void) {
    title("LD HL,(FFFF) and EX (SP),HL at FFFF wrap to 0000");
    start(PROGRAM(0x2a, 0xff, 0xff, 0xe3));
    memory[0xffff] = 0x34, memory[0] = 0x12;
    cpu.stack_pointer = 0xffff;
    step();
    const int loaded = cpu.h == 0x12 && cpu.l == 0x34;
    step();
    judge(loaded && cpu.h == 0x12 && cpu.l == 0x34);
}

/* Random code under a random interrupt line. Not judged beyond its addresses: the hash shows a rewrite that
   differs in anything, also between instructions. */
static void random_runs(void) {
    unsigned interrupts = 0, halts = 0, resets = 0;
    u64 hash = 0;
    title("256 random programs of 4,000 steps");
    start(0, memory);
    for (u32 run = 0; run < 256; run++) {
        u64 random = mix(1, run);
        for (u32 i = 0; i < sizeof memory; i++) random = mix(random, i), memory[i] = (u8)(random >> 32);
        for (u32 i = 0; i < 4000; i++) {
            random = mix(random, i);
            if (!(random & 0xf000)) line((random & 0x10000) != 0);
            if (cpu.halted && !cpu.interrupts_enabled) {
                ClownZ80_Reset(&cpu), resets++;
                cpu.program_counter = (random >> 20) & 0xffff;
                cpu.interrupts_enabled = cpu.interrupts_enabled_backup = cc_true;
                cpu.interrupt_mode = (random >> 40) % 3;
            }
            const int halted = cpu.halted, enabled = cpu.interrupts_enabled;
            got.count = 0;
            hash = mix(hash, ClownZ80_DoInstruction(&cpu, &callbacks));
            halts += cpu.halted && !halted;
            /* An interrupt pushes and turns itself off without fetching anything. */
            interrupts += enabled && !cpu.interrupts_enabled && got.item[0].kind == 'w';
            for (unsigned k = 0; k < got.count; k++)
                hash = mix(hash, (u64)got.item[k].kind << 32 | got.item[k].address << 8 | got.item[k].value);
            hash = mix(hash, (u64)cpu.program_counter << 32 | cpu.stack_pointer << 16 | cpu.a << 8 | cpu.f);
            hash = mix(hash, (u64)cpu.b << 40 | (u64)cpu.c << 32 | (u32)cpu.d << 24 | cpu.e << 16 | cpu.h << 8 | cpu.l);
            hash = mix(hash, (u64)cpu.i << 40 | (u64)cpu.r << 32 | (u32)cpu.ixh << 24 | cpu.ixl << 16 | cpu.iyh << 8 | cpu.iyl);
            hash = mix(hash, cpu.interrupt_mode << 8 | cpu.interrupts_enabled << 1 | cpu.interrupts_enabled_backup);
        }
    }
    printf("  %u interrupts, %u HALTs, %u resets, hash %016llx\n", interrupts, halts, resets, (unsigned long long)hash);
    judge(interrupts && halts);
}

int main(void) {
    ClownZ80_Constant_Initialise();
    modes();
    enabling();
    line_level();
    prefixes();
    halting();
    blocks();
    flip_flops();
    reset();
    wrapping();
    random_runs();
    return 0;
}
