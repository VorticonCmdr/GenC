// One console per Wasm module.
#include <stdint.h>
#include <string.h>
#include "source/clownmdemu.h"

// The 68000 sees 4 MiB. Sega's bank switching reaches further in steps of 512
// KiB. The largest licensed game has 5 MiB, the rest is room for homebrew.
#define ROM_BYTES 0x1000000
#define STATE_BYTES 0x200000 // more than any state or difference takes
#define STANDARD 320 // columns of the widest picture a console shows
#define MARGIN 56 // columns that widescreen adds on either side, 7 tiles
#define ROWS 480
#define FM_FRAMES 2048
#define PSG_FRAMES 8192
#define RATE 48000
#define BLACK 0xff000000u
// A state of a cartridge without its header, at most.
#define SNAPSHOT (0x10000 * 3 + 0x2000 + 0x1000 + 480 * (1 + 4 * 32) + (STANDARD + MARGIN * 2) * ROWS * 2)

static ClownMDEmu console;
static int loaded, pal; // `loaded` is the region of the running game, or 0.
// The page writes the file here and load_rom() turns it into words in place.
// So it may only be written to if load_rom() follows. Room for a copier
// header and a last odd byte is on top.
static _Alignas(8) cc_u16l rom[(ROM_BYTES + 516) / 2];
static uint8_t *const input = (uint8_t *)rom;
static _Alignas(4) uint8_t exchange[STATE_BYTES]; // states and steps of the rewind history
static uint32_t palette[VDP_TOTAL_COLOURS];
static uint32_t pixels[(STANDARD + MARGIN * 2) * ROWS];
static cc_s16l fm[FM_FRAMES * 2], psg[PSG_FRAMES];
static int16_t pcm[1024 * 2];
static unsigned width = STANDARD, height = 224, pads[2];
static unsigned margin, stride = STANDARD; // of the picture: 0 or MARGIN, and from row to row
static unsigned drawn, covered, torn; // rows ever drawn, pixels this frame
static unsigned fm_count, psg_count, fraction;
static int fm_last[2], psg_last;
static uint32_t snapshots[2][SNAPSHOT / 4]; // see state.h
static unsigned words[2], newest;

uint8_t *rom_buffer(void) { return input; }
unsigned rom_capacity(void) { return sizeof rom; } // files must be smaller
uint8_t *state_buffer(void) { return exchange; }
uint32_t *framebuffer(void) { return pixels; }
unsigned frame_stride(void) { return stride; }
unsigned frame_margin(void) { return margin; }
unsigned frame_width(void) { return width; }
unsigned frame_height(void) { return height; }
int16_t *audio_buffer(void) { return pcm; }
// Work RAM as 32,768 host-order words.
cc_u16l *wram(void) { return loaded ? console.state.m68k.ram : NULL; }
int is_pal(void) { return pal; }

// CRAM entries arrive as 0BGR with four bits a channel. Canvas wants RGBA bytes.
static uint32_t rgba(unsigned colour) {
    return BLACK | (colour >> 8 & 15) * 17 << 16 | (colour >> 4 & 15) * 17 << 8 | (colour & 15) * 17;
}

static void colour_updated(void *user, cc_u16f index, cc_u16f colour) {
    (void)user;
    palette[index] = rgba(colour);
}

static void forget_snapshots(void);
static unsigned region_of(unsigned flags);
#include "disc.h"

// The core may deliver a line in several spans when a game changes the
// display mid-line. Each span is converted with the palette of that moment.
static void scanline_rendered(void *user, cc_u16f line, const cc_u8l *indices, cc_u16f left,
                              cc_u16f right, cc_u16f screen_width, cc_u16f screen_height) {
    (void)user;
    if (missing >= 0) return;
    width = screen_width > stride ? stride : screen_width;
    height = screen_height > ROWS ? ROWS : screen_height;
    if (line >= ROWS) return;
    if (right > stride) right = stride;
    if (line >= drawn) drawn = line + 1;
    covered += right - left;
    uint32_t *row = pixels + line * stride;
    for (unsigned x = left; x < right; ++x) row[x] = palette[indices[x]];
}

static cc_bool input_requested(void *user, cc_u8f player, ClownMDEmu_Button button) {
    (void)user;
    return player < 2 && (pads[player] >> button & 1);
}

// The chips add into the buffer, at their native rates. Collect one video
// frame of each and resample in mix().
static void fm_requested(void *user, ClownMDEmu *emu, size_t frames,
                         void (*generate)(ClownMDEmu *, cc_s16l *, size_t)) {
    (void)user;
    if (frames > FM_FRAMES - fm_count) frames = FM_FRAMES - fm_count;
    generate(emu, fm + fm_count * 2, frames);
    fm_count += frames;
}

static void psg_requested(void *user, ClownMDEmu *emu, size_t frames,
                          void (*generate)(ClownMDEmu *, cc_s16l *, size_t)) {
    (void)user;
    if (frames > PSG_FRAMES - psg_count) frames = PSG_FRAMES - psg_count;
    generate(emu, psg + psg_count, frames);
    psg_count += frames;
}

static const ClownMDEmu_Callbacks callbacks = {
    NULL,          colour_updated, scanline_rendered, input_requested, fm_requested,
    psg_requested, chip_requested, music_requested,   cd_seeked,       cd_sector_read,
    cd_track_seeked, cd_audio_read, file_opened,      file_read,       file_created,
    file_written,  file_closed,    file_removed,      file_measured,   NULL,
};

static void clear_output(void) {
    fraction = fm_count = psg_count = drawn = 0;
    torn = 1;
    fm_last[0] = fm_last[1] = psg_last = 0;
    for (unsigned i = 0; i < VDP_TOTAL_COLOURS; ++i) palette[i] = BLACK;
    for (unsigned i = 0; i < stride * ROWS; ++i) pixels[i] = BLACK;
    memset(pcm, 0, sizeof pcm);
}

// Moves the picture into a layout with another margin. What was beside or
// below it goes, and new margins stay black until the next frame.
static void widen(unsigned to) {
    if (to == margin) return;
    unsigned columns = width - margin * 2, after = STANDARD + to * 2;
    for (unsigned i = 0; i < ROWS; ++i) {
        unsigned y = to > margin ? ROWS - 1 - i : i; // no row lands on one that is still to be moved
        uint32_t *row = pixels + y * after;
        memmove(row + to, pixels + y * stride + margin, columns * 4);
        for (unsigned x = 0; x < after; ++x)
            if (y >= height || x < to || x >= to + columns) row[x] = BLACK;
    }
    width = columns + to * 2;
    margin = to;
    stride = after;
    torn = 1;
    // How many sprites the core looks at depends on the width.
    console.vdp.configuration.widescreen_tiles = to / 8;
    console.vdp.state.sprite_row_cache.needs_updating = cc_true;
}

// Widescreen draws what lies beside the picture of a console. The game does
// not notice. It stays as it is until the next call, whatever is loaded.
void set_widescreen(int on) { widen(on ? MARGIN : 0); }

// Header bytes $1F0-$1F2 hold either letters or one hex digit of flags.
// Bit 0 is Japan, bit 2 the Americas, bit 3 Europe.
static unsigned regions_in(const uint8_t *field) {
    unsigned flags = 0;
    for (unsigned i = 0; i < 3; ++i) {
        unsigned c = field[i];
        if (c == 'J') flags |= 1;
        else if (c == 'U') flags |= 4;
        else if (c == 'E') flags |= 8;
        else if (c >= '0' && c <= '9') flags |= c - '0';
        else if (c >= 'A' && c <= 'F') flags |= c - 'A' + 10;
    }
    return flags;
}

static unsigned region_of(unsigned flags) { return flags & 4 ? 1 : flags & 1 ? 2 : flags & 8 ? 3 : 1; }

// Accepts raw big-endian images, byte-swapped images and 16 KiB interleaved
// SMD dumps, each with or without a 512-byte copier header. No word is
// written before its bytes and all before them were read. Returns words.
static unsigned decode(unsigned length) {
    if (length % 0x4000 == 512 && input[8] == 0xaa && input[9] == 0xbb) {
        unsigned blocks = (length - 512) / 0x4000;
        for (unsigned b = 0; b < blocks; ++b) {
            uint8_t block[0x4000];
            memcpy(block, input + 512 + b * 0x4000, sizeof block);
            for (unsigned i = 0; i < 0x2000; ++i)
                rom[b * 0x2000 + i] = block[0x2000 + i] << 8 | block[i];
        }
        return blocks * 0x2000;
    }
    const uint8_t *body = input + (length % 0x400 == 512 ? 512 : 0);
    unsigned bytes = length - (unsigned)(body - input);
    int swapped = !memcmp(body + 0x100, "ESAG", 4) || !memcmp(body + 0x100, "S GE", 4);
    if (bytes & 1) input[length] = 0;
    unsigned words = (bytes + 1) / 2;
    for (unsigned i = 0; i < words; ++i)
        rom[i] = swapped ? body[i * 2 + 1] << 8 | body[i * 2] : body[i * 2] << 8 | body[i * 2 + 1];
    return words;
}

#include "boards.h"

// Starts a console with what is in the cartridge buffer: a ROM of so many
// words, or a disc if there are none.
static int power_on(unsigned region, unsigned rom_words) {
    ClownMDEmu_InitialConfiguration config;
    memset(&config, 0, sizeof config);
    config.general.region = region == 2 ? CLOWNMDEMU_REGION_DOMESTIC : CLOWNMDEMU_REGION_OVERSEAS;
    config.general.tv_standard = region == 3 ? CLOWNMDEMU_TV_STANDARD_PAL : CLOWNMDEMU_TV_STANDARD_NTSC;
    config.vdp.widescreen_tiles = margin / 8;
    pal = region == 3;
    static int tables;
    if (!tables) ClownMDEmu_Constant_Initialise();
    tables = 1;
    // The core leaves the CPUs and the time they owe as the last game left them.
    memset(&console, 0, sizeof console);
    ClownMDEmu_Initialise(&console, &config, &callbacks);
    if (rom_words) {
        ClownMDEmu_SetCartridge(&console, rom, rom_words);
        set_board();
    }
    // The core keeps cartridge RAM across games. An unused EEPROM is all ones.
    memset(console.state.external_ram.buffer, has_eeprom() ? 255 : 0, sizeof console.state.external_ram.buffer);
    clear_output();
    pads[0] = pads[1] = 0;
    ClownMDEmu_HardReset(&console, rom_words != 0, !rom_words);
    loaded = (int)region;
    return loaded;
}

// Region 0 follows the header. 1 is the Americas, 2 Japan, 3 Europe.
// Returns 0 for a rejected file. That depends on `length` and `region` alone.
int load_rom(unsigned length, unsigned region) {
    if (length < 0x200 || length >= sizeof rom || region > 3) return 0;
    eject();
    unsigned rom_words = decode(length);
    if (!region) {
        const uint8_t field[] = {rom[0x1f0 / 2] >> 8, rom[0x1f0 / 2] & 255, rom[0x1f2 / 2] >> 8};
        region = region_of(regions_in(field));
    }
    return power_on(region, rom_words);
}

// The console's reset button. Cartridge RAM survives.
void reset(void) {
    if (!loaded) return;
    if (toc.total) reset_disc();
    else ClownMDEmu_SoftReset(&console, cc_true, cc_false);
}

// What can be written to on the board: 0 nothing, 1 battery RAM or an EEPROM
// from boards.h, 2 RAM that forgets, 3 an EEPROM on an unknown board. All but
// the known EEPROMs come from the cartridge header.
int battery_kind(void) {
    if (loaded && toc.total) return 1;
    if (loaded && has_eeprom()) return 1;
    if (!loaded || !console.state.external_ram.size) return 0;
    if (console.state.external_ram.data_size == 1 || console.state.external_ram.device_type == 2) return 3;
    return console.state.external_ram.non_volatile ? 1 : 2;
}

// The save: an EEPROM's bytes, or the board's address space from $200000 on,
// unused bytes included.
unsigned battery_size(void) {
    return battery_kind() != 1 ? 0 : toc.total ? BACKUP : console.state.external_ram.size;
}
uint8_t *battery_buffer(void) { return console.state.external_ram.buffer; }

static int16_t clamp(int v) { return v > 32767 ? 32767 : v < -32768 ? -32768 : v; }

// Stretch this frame's FM and PSG onto `count` output frames. FM is
// interpolated between neighbours, carrying the last sample across frames.
// PSG runs at about 4.7 times the output rate, so each output frame takes
// the mean of the PSG samples it covers.
static void mix(unsigned count) {
    for (unsigned i = 0; i < count; ++i) {
        int left = fm_last[0], right = fm_last[1], tone = psg_last;
        if (fm_count) {
            uint32_t at = (uint64_t)(i + 1) * fm_count * 65536 / count;
            unsigned k = at >> 16;
            int f = at & 0xffff;
            const cc_s16l *b = fm + k * 2;
            int l0 = k ? b[-2] : fm_last[0], r0 = k ? b[-1] : fm_last[1];
            left = l0, right = r0;
            if (f) {
                left += (b[0] - l0) * f / 65536;
                right += (b[1] - r0) * f / 65536;
            }
        }
        if (psg_count) {
            unsigned from = (uint64_t)i * psg_count / count;
            unsigned to = (uint64_t)(i + 1) * psg_count / count;
            if (to > from) {
                int sum = 0;
                for (unsigned j = from; j < to; ++j) sum += psg[j];
                tone = sum / (int)(to - from);
            } else tone = psg[from];
        }
        int shared = tone / CLOWNMDEMU_PSG_VOLUME_DIVISOR;
        pcm[i * 2] = clamp(left / CLOWNMDEMU_FM_VOLUME_DIVISOR + shared + disc_sound[i * 2]);
        pcm[i * 2 + 1] = clamp(right / CLOWNMDEMU_FM_VOLUME_DIVISOR + shared + disc_sound[i * 2 + 1]);
    }
    if (fm_count) {
        fm_last[0] = fm[fm_count * 2 - 2];
        fm_last[1] = fm[fm_count * 2 - 1];
    }
    if (psg_count) psg_last = psg[psg_count - 1];
}

#ifdef CLOWNMDEMU_MOUSE
static int distance(unsigned bits) { return (int)((bits & 0x1fff) ^ 0x1000) - 0x1000; }
#endif

// What is in a port and what it does in this frame. Without bit 31 it is a
// pad, whose bits follow ClownMDEmu_Button: Up, Down, Left, Right, A, B, C,
// X, Y, Z, Start, Mode. With it, a Sega Mouse. Bits 0 to 3 are its left,
// right, middle and start button, then come 13 bits each, signed, for how far
// it moved to the right and down.
static void plug_in(unsigned port, uint32_t word) {
    int mouse = word >> 31;
    pads[port] = mouse ? 0 : word & 0xfff;
#ifdef CLOWNMDEMU_MOUSE
    ControllerManager *ports = &console.controller_manager;
    ControllerManager_ConnectMouse(ports, port, mouse);
    if (mouse) Mouse_Move(&ports->state.mice[port], distance(word >> 4), -distance(word >> 17), word & 15);
#endif
}

// Takes a word for each port. Returns the number of stereo frames at 48 kHz,
// or 0 if the frame has to wait for a sector, see disc_missing().
unsigned run_frame(unsigned port1, unsigned port2) {
    if (!loaded || (toc.total && !frame_begins())) return 0;
    plug_in(0, port1);
    plug_in(1, port2);
    fm_count = psg_count = covered = 0;
    memset(fm, 0, sizeof fm);
    memset(psg, 0, sizeof psg);
    ClownMDEmu_Iterate(&console);
    if (toc.total && !frame_ends()) return 0;
    torn = covered != width * height;
    // The core times NTSC at 60000/1001 frames a second and PAL at 50.
    unsigned count;
    if (pal) count = RATE / 50;
    else {
        fraction += RATE * 1001;
        count = fraction / 60000;
        fraction %= 60000;
    }
    if (toc.total) mix_disc(count);
    mix(count);
    return count;
}

#include "state.h"
