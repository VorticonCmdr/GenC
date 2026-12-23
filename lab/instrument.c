// The shipped wrapper for lab builds, with parts of its own work switched off
// by a define. Without one it is the shipped wrapper.
#include "source/clownmdemu.h"

#ifdef LAB_SKIP_CONVERT
static unsigned width, height;
static ClownMDEmu_Callbacks lab_callbacks;
static void size_only(void *user, cc_u16f line, const cc_u8l *indices, cc_u16f left, cc_u16f right,
                      cc_u16f screen_width, cc_u16f screen_height) {
    (void)user, (void)line, (void)indices, (void)left, (void)right;
    width = screen_width;
    height = screen_height;
}
#define ClownMDEmu_Initialise(emulator, config, table)                               \
    (lab_callbacks = *(table), lab_callbacks.scanline_rendered = size_only, \
     ClownMDEmu_Initialise(emulator, config, &lab_callbacks))
#endif

#ifdef LAB_SKIP_MIX
#define run_frame shipped_run_frame
#include "player.c"
#undef run_frame
// run_frame of core/player.c without the call to mix().
unsigned run_frame(unsigned pad1, unsigned pad2) {
    pads[0] = pad1 & 0xfff;
    pads[1] = pad2 & 0xfff;
    fm_count = psg_count = 0;
    memset(fm, 0, sizeof fm);
    memset(psg, 0, sizeof psg);
    ClownMDEmu_Iterate(&console);
    if (pal) return RATE / 50;
    fraction += RATE * 1001;
    unsigned count = fraction / 60000;
    fraction %= 60000;
    return count;
}
#else
#include "player.c"
#endif

#ifdef LAB_COUNT
unsigned lab_counts[LAB_COUNTERS], lab_opcodes[0x10000];
unsigned *counters(void) { return lab_counts; }
unsigned *opcodes(void) { return lab_opcodes; }
#endif
