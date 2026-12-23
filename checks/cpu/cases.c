/* 68000 exception cases the public suite leaves out. Prints one block per case.
   Where the 68000 manual settles the outcome the case says so and is judged.
   The rest only record what the core does, so a rewrite can be compared. */
#include "harness.h"
#include "m68000-bus.h"

enum { CODE = 0x1000, STACK = 0x8000, USER_STACK = 0x9000, DATA = 0xa000, HANDLERS = 0x4000 };
enum { NOP = 0x4e71, ILLEGAL = 0x4afc, STOP = 0x4e72, TRAP0 = 0x4e40, TRAPV = 0x4e76, RTE = 0x4e73 };

static u32 handler(u32 vector) { return HANDLERS + vector * 0x20; }

/* Program at CODE, NOPs after it and in every handler, tidy registers. */
static void start(u16 sr, unsigned count, const u16 *program) {
    restore_memory();
    memset(&cpu, 0, sizeof cpu);
    for (u32 i = 0; i < 0x80; i++) poke(CODE + i * 2, i < count ? program[i] : NOP);
    for (u32 v = 0; v < 64; v++) {
        poke(v * 4, 0), poke(v * 4 + 2, (u16)handler(v));
        for (u32 i = 0; i < 16; i++) poke(handler(v) + i * 2, NOP);
    }
    for (int i = 0; i < 8; i++) cpu.data_registers[i] = 0x11111111u * i;
    for (int i = 0; i < 7; i++) cpu.address_registers[i] = DATA + i * 0x100;
    cpu.supervisor_stack_pointer = STACK;
    cpu.user_stack_pointer = USER_STACK;
    cpu.address_registers[7] = sr & 0x2000 ? STACK : USER_STACK;
    cpu.status_register = sr;
    cpu.program_counter = CODE;
    got.count = 0;
}

static void run(u32 budget) {
    const unsigned first = got.count;
    logging = 1;
    const u32 cycles = Clown68000_DoCycles(&cpu, &callbacks, budget);
    logging = 0;
    printf("  ran %u of %u: pc %x sr %04x ssp %x usp %x%s%s\n   ", cycles, budget, cpu.program_counter,
           cpu.status_register, supervisor_stack(), user_stack(), cpu.halted ? " halted" : "",
           cpu.stopped ? " stopped" : "");
    for (unsigned i = first; i < got.count; i++) {
        const Access *a = &got.item[i];
        printf(" %c%x", a->kind, a->address);
        if (a->kind == 'w') printf("=%x", a->value);
    }
    printf("\n");
}

#define PROGRAM(...) (unsigned)(sizeof((u16[]){__VA_ARGS__}) / 2), (u16[]){__VA_ARGS__}

static void title(const char *name) { printf("%s\n", name); }
static void judge(int right) { printf("  manual: %s\n", right ? "agrees" : "differs"); }

/* True after a group 1 or 2 exception that has just been taken. */
static int took(u32 vector, u32 stacked_pc, u16 stacked_sr) {
    return cpu.program_counter == handler(vector) && supervisor_stack() == STACK - 6
        && peek(STACK - 6) == stacked_sr && peek(STACK - 4) == stacked_pc >> 16
        && peek(STACK - 2) == (stacked_pc & 0xffff) && (cpu.status_register & 0xa000) == 0x2000;
}

static void single(const char *name, u16 sr, unsigned count, const u16 *program, u32 vector, u32 stacked_pc) {
    title(name);
    start(sr, count, program);
    run(1);
    judge(took(vector, stacked_pc, sr));
}

static void group_1_and_2(void) {
    single("ILLEGAL, supervisor", 0x2704, PROGRAM(ILLEGAL), 4, CODE);
    single("ILLEGAL, user", 0x0004, PROGRAM(ILLEGAL), 4, CODE);
    single("ILLEGAL, trace bit set", 0xa000, PROGRAM(ILLEGAL), 4, CODE);
    single("undefined opcode 4e7b (MOVEC on later parts)", 0x2700, PROGRAM(0x4e7b, 0x0000), 4, CODE);
    single("undefined opcode 4e74 (RTD on later parts)", 0x2700, PROGRAM(0x4e74, 0x0000), 4, CODE);
    single("undefined opcode 7100", 0x2700, PROGRAM(0x7100), 4, CODE);
    single("undefined opcode 1008 (MOVE.B A0,D0)", 0x2700, PROGRAM(0x1008), 4, CODE);
    single("DIVU D0,D1 by zero", 0x2700, PROGRAM(0x82c0), 5, CODE + 2);
    single("DIVS D0,D1 by zero", 0x2700, PROGRAM(0x83c0), 5, CODE + 2);
    single("DIVU #0,D1, user", 0x0000, PROGRAM(0x82fc, 0), 5, CODE + 4);
    title("DIVU (A0)+,D1 by zero keeps the increment and D1");
    start(0x2700, PROGRAM(0x82d8));
    poke(DATA, 0);
    run(1);
    judge(took(5, CODE + 2, 0x2700) && cpu.address_registers[0] == DATA + 2 && cpu.data_registers[1] == 0x11111111);
    title("privileged RESET in user mode, then the handler returns past it");
    start(0x0000, PROGRAM(0x4e70));
    poke(handler(8), 0x54af), poke(handler(8) + 2, 2), poke(handler(8) + 4, RTE); /* ADDQ.L #2,2(A7) */
    run(1), run(1), run(1);
    judge(cpu.program_counter == CODE + 2 && cpu.status_register == 0 && user_stack() == USER_STACK);
}

static void address_errors(void) {
    title("fetch from an odd program counter");
    start(0x2700, PROGRAM(NOP));
    cpu.program_counter = CODE + 1;
    run(1);
    judge(cpu.program_counter == handler(3) && supervisor_stack() == STACK - 14);
    title("TRAP through an odd vector, then one more instruction");
    start(0x2700, PROGRAM(TRAP0));
    poke(32 * 4 + 2, (u16)(handler(32) + 1));
    run(1), run(1);
    judge(cpu.program_counter == handler(3) && supervisor_stack() == STACK - 20);
    title("odd address error vector, 200 cycles");
    start(0x2700, PROGRAM(0x3011)); /* MOVE.W (A1),D0 */
    cpu.address_registers[1]++;
    poke(3 * 4 + 2, (u16)(handler(3) + 1));
    run(200);
}

static void odd_stacks(void) {
    static const struct { const char *name; u16 sr; u16 program[2]; } list[] = {
        {"MOVE.W (A1),D0 at an odd address", 0x2700, {0x3011, NOP}},
        {"ILLEGAL", 0x2700, {ILLEGAL, NOP}},
        {"ILLEGAL from user mode", 0x0000, {ILLEGAL, NOP}},
        {"RESET from user mode", 0x0000, {0x4e70, NOP}},
        {"TRAP", 0x2700, {TRAP0, NOP}},
        {"TRAPV", 0x2702, {TRAPV, NOP}},
        {"DIVU by zero", 0x2700, {0x82c0, NOP}},
        {"CHK out of bounds", 0x2700, {0x4181, NOP}}, /* CHK D1,D0 */
    };
    for (unsigned i = 0; i < sizeof list / sizeof *list; i++) {
        printf("odd supervisor stack: %s\n", list[i].name);
        start(list[i].sr, 2, list[i].program);
        cpu.supervisor_stack_pointer = STACK + 1;
        if (list[i].sr & 0x2000) cpu.address_registers[7] = STACK + 1;
        cpu.address_registers[1]++;
        cpu.data_registers[0] = i == 6 ? 0 : 0x7fff;
        run(1);
        judge(cpu.halted);
        run(20);
    }
    title("double fault inside a longer run: nothing may execute after the halt");
    start(0x2700, PROGRAM(ILLEGAL));
    cpu.address_registers[7] = STACK + 1;
    run(60);
    judge(cpu.halted && got.count == 1);
}

static void longer_runs(void) {
    static const struct { const char *name; u16 program[2]; } list[] = {
        {"MOVE.W (A1),D0 at an odd address", {0x3011, NOP}},
        {"ILLEGAL", {ILLEGAL, NOP}},
        {"line A", {0xa000, NOP}},
        {"line F", {0xf000, NOP}},
        {"JMP to an odd address", {0x4ed1, NOP}}, /* JMP (A1) */
        {"TRAP", {TRAP0, NOP}},
        {"DIVU by zero", {0x82c0, NOP}},
        {"NOP", {NOP, NOP}},
    };
    for (unsigned i = 0; i < sizeof list / sizeof *list; i++) {
        printf("80 cycles with handler code: %s\n", list[i].name);
        start(0x2000, 2, list[i].program);
        cpu.address_registers[1]++, cpu.data_registers[0] = 0;
        run(80);
        printf("the same with a level 4 interrupt pending\n");
        start(0x2000, 2, list[i].program);
        cpu.address_registers[1]++, cpu.data_registers[0] = 0;
        Clown68000_Interrupt(&cpu, 4);
        run(80);
        printf("the same with the bus asking to stop at every access\n");
        start(0x2000, 2, list[i].program);
        cpu.address_registers[1]++, cpu.data_registers[0] = 0;
        stop_every = 1;
        run(80), run(80);
        stop_every = 0;
    }
}

static void interrupts(void) {
    for (unsigned level = 3; level <= 7; level += level == 5 ? 2 : 1) {
        const u16 mask = level == 7 ? 7 : 4;
        printf("NOP with level %u pending, mask %u\n", level, mask);
        start(0x2000 | mask << 8, PROGRAM(NOP));
        Clown68000_Interrupt(&cpu, level);
        run(1);
        judge(level <= 4 ? cpu.program_counter == CODE + 2
                         : took(24 + level, CODE + 2, 0x2000 | mask << 8) && (cpu.status_register >> 8 & 7) == level);
    }
    title("STOP #$2300, then level 3, then level 4");
    start(0x2700, PROGRAM(STOP, 0x2300));
    run(1);
    Clown68000_Interrupt(&cpu, 3);
    run(8);
    const int asleep = cpu.stopped && cpu.program_counter == CODE + 4;
    Clown68000_Interrupt(&cpu, 4);
    run(1);
    judge(asleep && !cpu.stopped && took(28, CODE + 4, 0x2300));
    title("interrupt with an odd supervisor stack");
    start(0x0000, PROGRAM(NOP));
    cpu.supervisor_stack_pointer = STACK + 1;
    Clown68000_Interrupt(&cpu, 6);
    run(1);
    judge(cpu.halted);
    run(20);
    title("NOP with the trace bit set");
    start(0xa000, PROGRAM(NOP));
    run(1);
    judge(took(9, CODE + 2, 0xa000));
}

static void resets(void) {
    title("reset, then one instruction");
    start(0x0000, PROGRAM(NOP));
    poke(0, 0), poke(2, STACK), poke(4, 0), poke(6, CODE);
    cpu.halted = cpu.stopped = cc_true;
    bus_hash = 0;
    Clown68000_Reset(&cpu, &callbacks);
    run(1);
    judge(cpu.program_counter == CODE + 2 && supervisor_stack() == STACK && (cpu.status_register & 0xa700) == 0x2700);
    title("reset to an odd program counter");
    start(0x0000, PROGRAM(NOP));
    poke(0, 0), poke(2, STACK), poke(4, 0), poke(6, CODE + 1);
    Clown68000_Reset(&cpu, &callbacks);
    run(1);
}

/* All 65,536 opcodes, counted by the vector each one takes. */
static void opcode_sweep(u16 sr) {
    printf("every opcode from sr %04x: count by vector, and a hash of all outcomes per line\n", sr);
    for (u32 line = 0; line < 16; line++) {
        unsigned count[64] = {0};
        u64 hash = 0;
        for (u32 opcode = line << 12; opcode < (line + 1) << 12; opcode++) {
            start(sr, 1, (u16[]){(u16)opcode});
            bus_hash = 0;
            const u32 cycles = Clown68000_DoCycles(&cpu, &callbacks, 1);
            hash = hash_state(mix(mix(hash, bus_hash), cycles));
            u32 vector = 0;
            while (vector < 64 && cpu.program_counter != handler(vector)) vector++;
            if (vector < 64) count[vector]++;
        }
        printf("  %x: %016llx", line, (unsigned long long)hash);
        for (unsigned v = 0; v < 64; v++) if (count[v]) printf(" %u:%u", v, count[v]);
        printf("\n");
    }
}

int main(void) {
    fill_memory();
    group_1_and_2();
    address_errors();
    odd_stacks();
    longer_runs();
    interrupts();
    resets();
    opcode_sweep(0x2700);
    opcode_sweep(0x0000);
    return 0;
}
