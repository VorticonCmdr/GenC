/* Shared by the CPU test programs: short types, access lists, hashing. */
#ifndef HARNESS_H
#define HARNESS_H

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;

typedef struct {
    u32 address;
    u16 value, mask;
    char kind;
} Access;

typedef struct {
    Access item[128];
    unsigned count;
} Accesses;

static void add_access(Accesses *list, char kind, u32 address, u16 value, u16 mask) {
    if (list->count == sizeof list->item / sizeof *list->item) {
        fprintf(stderr, "too many bus accesses in one test\n");
        exit(2);
    }
    Access access = {address, (u16)(value & mask), mask, kind};
    list->item[list->count++] = access;
}

static u64 mix(u64 hash, u64 value) {
    hash = (hash ^ value) * 0x9e3779b97f4a7c15u;
    return hash ^ hash >> 29;
}

#endif
