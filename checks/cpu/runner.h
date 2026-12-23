/* Shared by the two suite runners: comparing, showing, result columns, main. */
#ifndef RUNNER_H
#define RUNNER_H

#include "harness.h"

/* One bit per kind of mismatch. run.py has the same list. */
enum {
    FAIL_REGS = 1,
    FAIL_PC = 2,
    FAIL_FLAGS = 4,
    FAIL_RAM = 8,
    FAIL_CYCLES = 16,
    FAIL_BUS = 32,   /* not the same set of accesses */
    FAIL_ORDER = 64, /* not the same sequence; always set with FAIL_BUS */
    FAIL_XY = 128    /* Z80 flag bits 3 and 5 only */
};

typedef struct {
    u8 fail;    /* FAIL_ bits */
    u8 vector;  /* 68000: exception the suite expects, 0 for none */
    u8 frame;   /* 68000: stack frame fields that differ, FRAME_ bits */
    u64 single; /* hash of everything the core did in the one instruction */
    u64 run_on; /* 68000: the same for a longer run with interrupts */
} Result;

static int same_access(const Access *a, const Access *b) {
    return a->kind == b->kind && a->address == b->address && a->mask == b->mask && a->value == b->value;
}

static u8 compare_accesses(const Accesses *want, const Accesses *got) {
    u8 used[128] = {0};
    int ordered = want->count == got->count;
    for (unsigned i = 0; ordered && i < want->count; i++)
        ordered = same_access(&want->item[i], &got->item[i]);
    if (ordered) return 0;
    if (want->count != got->count) return FAIL_BUS | FAIL_ORDER;
    for (unsigned i = 0; i < want->count; i++) {
        unsigned j = 0;
        while (j < got->count && (used[j] || !same_access(&want->item[i], &got->item[j]))) j++;
        if (j == got->count) return FAIL_BUS | FAIL_ORDER;
        used[j] = 1;
    }
    return FAIL_ORDER;
}

static void show_accesses(const char *label, const Accesses *list) {
    printf("  %s", label);
    for (unsigned i = 0; i < list->count; i++) {
        const Access *a = &list->item[i];
        printf(" %c%06x%s", a->kind, a->address, a->mask == 0xff00 ? ".u" : a->mask == 0x00ff ? ".l" : "");
        if (a->kind != 'r') printf("=%x", a->value);
    }
    printf("\n");
}

static void show_field(const char *name, u32 before, u32 want, u32 got) {
    if (want != got) printf("  %-6s %08x, want %08x, got %08x\n", name, before, want, got);
}

static u8 *read_file(const char *path, size_t *size) {
    FILE *file = fopen(path, "rb");
    if (!file) { perror(path); exit(2); }
    fseek(file, 0, SEEK_END);
    *size = (size_t)ftell(file);
    rewind(file);
    u8 *data = malloc(*size);
    if (!data || fread(data, 1, *size, file) != *size) { fprintf(stderr, "%s: short read\n", path); exit(2); }
    fclose(file);
    return data;
}

static u16 get16(const u8 *p) { return (u16)(p[0] | p[1] << 8); }
static u32 get32(const u8 *p) { return get16(p) | (u32)get16(p + 2) << 16; }

/* Supplied by each runner. test_count leaves the cursor on the first test,
   run_test advances it past one. show prints the mismatches. */
static u32 test_count(const u8 **cursor);
static Result run_test(const u8 **cursor, u32 index, int show);
static void set_up(void);

/* runner run OUT PACK...    result columns for every test, file after file
   runner show PACK INDEX... the name of each test and what differs */
int main(int argc, char **argv) {
    if (argc < 4) return 2;
    set_up();
    if (!strcmp(argv[1], "show")) {
        size_t size;
        const u8 *data = read_file(argv[2], &size);
        for (int arg = 3; arg < argc; arg++) {
            const u8 *cursor = data;
            const u32 count = test_count(&cursor), wanted = (u32)strtoul(argv[arg], NULL, 10);
            for (u32 i = 0; i < count && i <= wanted; i++) run_test(&cursor, i, i == wanted);
        }
        return 0;
    }
    FILE *out = fopen(argv[2], "wb");
    if (!out) { perror(argv[2]); return 2; }
    for (int arg = 3; arg < argc; arg++) {
        size_t size;
        u8 *data = read_file(argv[arg], &size);
        const u8 *cursor = data;
        const u32 count = test_count(&cursor);
        u8 *bytes = malloc(count * 3u);
        u64 *hashes = malloc(count * 16u);
        for (u32 i = 0; i < count; i++) {
            const Result result = run_test(&cursor, i, 0);
            bytes[i] = result.fail;
            bytes[count + i] = result.vector;
            bytes[count * 2u + i] = result.frame;
            hashes[i] = result.single;
            hashes[count + i] = result.run_on;
        }
        if (cursor != data + size) { fprintf(stderr, "%s: malformed\n", argv[arg]); return 2; }
        fwrite(&count, 4, 1, out);
        fwrite(bytes, 1, count * 3u, out);
        fwrite(hashes, 1, count * 16u, out);
        free(bytes);
        free(hashes);
        free(data);
    }
    return fclose(out) ? 2 : 0;
}

#endif
