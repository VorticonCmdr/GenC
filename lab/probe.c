// Diagnostic builds only. This is the shipped wrapper plus one hash per
// stream after every frame, so a hidden change shows before it is visible.
// The same file is the native oracle, which reads a run from stdin.
#include "player.c"
#include <stdio.h>

// Keep in step with STREAMS in lab/trace.js.
enum { VIDEO, AUDIO, RAM, VRAM, COLOUR, Z80_RAM, CPU, STREAMS };
static uint32_t trace[STREAMS];

// MurmurHash3 x86_32 over whole words. lab/trace.js has the same function.
static uint32_t mix_words(uint32_t h, const void *data, unsigned bytes) {
    const uint8_t *p = data;
    for (unsigned i = 0; i < bytes; i += 4) {
        uint32_t k;
        memcpy(&k, p + i, 4);
        k *= 0xcc9e2d51u;
        k = k << 15 | k >> 17;
        h ^= k * 0x1b873593u;
        h = (h << 13 | h >> 19) * 5 + 0xe6546b64u;
    }
    return h;
}

static uint32_t finish(uint32_t h) {
    h = (h ^ h >> 16) * 0x85ebca6bu;
    h = (h ^ h >> 13) * 0xc2b2ae35u;
    return h ^ h >> 16;
}

static uint32_t hash(const void *data, unsigned bytes) { return finish(mix_words(bytes, data, bytes)); }

// lab/host.h sees to this on a 64-bit host. With the core's own types there,
// word MOVEM leaves bits above 31 in registers, and this hash would drop them.
_Static_assert(sizeof(cc_u32l) == 4 && sizeof(cc_u32f) == 4, "wasm32 integer widths");

// Registers only. The rest of the CPU structs may change under a patch.
static uint32_t hash_cpus(void) {
    const Clown68000_State *m = &console.m68k;
    const ClownZ80_State *z = &console.z80;
    uint32_t r[32] = {0};
    for (unsigned i = 0; i < 8; ++i) {
        r[i] = m->data_registers[i];
        r[8 + i] = m->address_registers[i];
    }
    r[16] = m->supervisor_stack_pointer;
    r[17] = m->user_stack_pointer;
    r[18] = m->program_counter;
    r[19] = m->status_register;
    r[20] = m->halted | m->stopped << 8 | m->pending_interrupt << 16;
    r[21] = z->program_counter | (uint32_t)z->stack_pointer << 16;
    r[22] = z->a | z->f << 8 | z->b << 16 | (uint32_t)z->c << 24;
    r[23] = z->d | z->e << 8 | z->h << 16 | (uint32_t)z->l << 24;
    r[24] = z->a_ | z->f_ << 8 | z->b_ << 16 | (uint32_t)z->c_ << 24;
    r[25] = z->d_ | z->e_ << 8 | z->h_ << 16 | (uint32_t)z->l_ << 24;
    r[26] = z->ixh | z->ixl << 8 | z->iyh << 16 | (uint32_t)z->iyl << 24;
    r[27] = z->r | z->i << 8 | z->interrupts_enabled << 16 | (uint32_t)z->interrupt_pending << 24;
    return hash(r, sizeof r);
}

// All else that a disc's programs can change: what a save state has of it.
static uint32_t hash_mega_cd(uint32_t cpus) {
    static uint32_t bytes[DISC_STATE / 4];
    Stream s = {(uint8_t *)bytes, (uint8_t *)bytes + sizeof bytes, SAVE, 1};
    mega_cd_state(&s);
    return finish(mix_words(cpus, bytes, s.at - (uint8_t *)bytes));
}

uint32_t *trace_frame(unsigned pad1, unsigned pad2) {
    unsigned count = run_frame(pad1, pad2);
    const VDP_State *vdp = &console.vdp.state;
    uint32_t h = width << 16 | height;
    for (unsigned y = 0; y < height; ++y) h = mix_words(h, pixels + y * stride, width * 4);
    trace[VIDEO] = finish(h);
    trace[AUDIO] = hash(pcm, count * 4);
    trace[RAM] = hash(console.state.m68k.ram, sizeof console.state.m68k.ram);
    trace[VRAM] = hash(vdp->vram, sizeof vdp->vram);
    h = mix_words(sizeof vdp->cram, vdp->cram, sizeof vdp->cram);
    trace[COLOUR] = finish(mix_words(h, vdp->vsram, sizeof vdp->vsram));
    trace[Z80_RAM] = hash(console.state.z80.ram, sizeof console.state.z80.ram);
    trace[CPU] = toc.total ? hash_mega_cd(hash_cpus()) : hash_cpus();
    return trace;
}

#ifndef __wasm__
// A disc on stdin: its table for insert_disc(), then all sectors, 2,352 bytes each.
static uint32_t read_disc(uint32_t region) {
    uint32_t *table = (uint32_t *)exchange;
    if (fread(table, 8, 1, stdin) != 1 || table[0] > TRACKS || fread(table + 2, 12, table[0], stdin) != table[0]) return 0;
    if (!insert_disc()) return 0;
    for (unsigned i = 0; i < toc.lead_out; ++i) {
        uint8_t *slot = disc_slot(i, 0);
        if (!slot || fread(slot, SECTOR, 1, stdin) != 1) return 0;
    }
    return load_disc(region);
}

// Input: length, region, ROM bytes, then two pad words a frame. With the
// topmost bit of the length set, a disc instead of a ROM.
// Output: the region chosen, then one row of hashes a frame.
int main(void) {
    uint32_t head[2], pad[2], region;
    if (fread(head, sizeof head, 1, stdin) != 1) return 1;
    if (head[0] >> 31) region = read_disc(head[1]);
    else {
        if (head[0] > rom_capacity() || fread(input, 1, head[0], stdin) != head[0]) return 1;
        region = load_rom(head[0], head[1]);
    }
    if (!region || fwrite(&region, 4, 1, stdout) != 1) return 1;
    while (fread(pad, sizeof pad, 1, stdin) == 1)
        if (fwrite(trace_frame(pad[0], pad[1]), sizeof trace, 1, stdout) != 1) return 2;
    return ferror(stdin) || fflush(stdout);
}
#endif
