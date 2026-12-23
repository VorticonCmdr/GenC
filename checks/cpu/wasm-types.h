/* The core's integer types with the widths they have on wasm32, where long is
   32 bits. A 64-bit host would otherwise test wider arithmetic than ships. */
#ifndef WASM_TYPES_H
#define WASM_TYPES_H

#define CC_INTEGERS_DEFINED

typedef signed char cc_s8l;
typedef signed short cc_s16l;
typedef signed int cc_s32l;
typedef unsigned char cc_u8l;
typedef unsigned short cc_u16l;
typedef unsigned int cc_u32l;
typedef signed int cc_s8f, cc_s16f, cc_s32f;
typedef unsigned int cc_u8f, cc_u16f, cc_u32f;

#define CC_PRIXLEAST16 "X"
#define CC_PRIXLEAST32 "X"

#endif
