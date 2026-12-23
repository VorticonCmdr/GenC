// Forced into the native oracle. The core's 32-bit types are `long`, which
// is 64 bits wide on a 64-bit host and 32 bits in the module that ships.
#include "../checks/cpu/wasm-types.h"
#ifndef CC_PRIXFAST32
#define CC_PRIXFAST32 "X"
#endif
#ifndef CC_PRIXFAST16
#define CC_PRIXFAST16 "X"
#endif
#ifndef CC_PRIXFAST8
#define CC_PRIXFAST8 "X"
#endif
#ifndef CC_PRIXLEAST8
#define CC_PRIXLEAST8 "X"
#endif
