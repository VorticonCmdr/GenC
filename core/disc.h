// A Mega CD disc: sectors, the drive, CD audio, backup RAM. Part of player.c.
//
// The core asks for sectors in the middle of a frame, but the page can only
// read a file between frames. So the page puts sectors into a cache here. If
// the core asks for one that is not there, both 68000s stop at once, the frame
// is undone and run_frame() returns 0. It runs again from the same start when
// the sector has come. Nothing in the console can tell that it had to wait.
// docs/m7-megacd.md has the details.
//
// All of this lies in the buffer for cartridges. The two never run together.
#define SECTOR 2352
#define SLOTS 4096      // 9 MiB, 54 s of CD audio. Slot 0 stands for "none".
#define BOOT_SLOTS 512  // at most, that the page may ask to keep for good
#define TRACKS 99
#define LAST_SECTOR 500000 // a disc has 450,000 at most
#define KEEP 0xffffffffu
#define BACKUP 0x4000
// Everything that a cartridge cannot reach, see mega_cd_state() in state.h.
#define DISC_STATE (0x80000 + 0x40000 + 0x10000 + 5 * 2052 + BACKUP + 1024)

typedef struct { uint32_t start, end, audio; } Track; // `end` is where the pause before the next one starts

typedef struct {
    ClownMDEmu before; // the console at the start of this frame
    uint8_t sectors[SLOTS][SECTOR];
    uint32_t snapshots[2][(SNAPSHOT + DISC_STATE) / 4];
    uint32_t number[SLOTS], used[SLOTS];
    uint16_t next[SLOTS], first[SLOTS]; // chains of slots by the low bits of the sector's number
} __attribute__((may_alias)) Disc;
_Static_assert(sizeof(Disc) <= sizeof rom, "a disc fits into the cartridge buffer");
_Static_assert(SNAPSHOT + DISC_STATE + 4096 < STATE_BYTES, "a state fits into state_buffer");
static Disc *const disc = (Disc *)rom;

static struct { uint32_t total, lead_out; Track tracks[TRACKS]; } toc; // `total` is 0 without a disc
// What the drive is doing. `track` is 0 when no audio plays.
static struct { uint32_t data, audio; uint16_t frame; uint8_t track, mode; } drive;
static int missing = -1; // the sector that a frame could not go on without
static unsigned now, kept_slots, clock_fraction; // `now` counts finished frames
static cc_s16l chip[1024 * 2], music[1024 * 2]; // this frame's sound of the PCM chip and of the CD
static unsigned chip_count, music_count;
static int chip_last[2], music_last[2], disc_sound[1024 * 2];

static unsigned slot_of(unsigned sector) {
    unsigned i = disc->first[sector % SLOTS];
    while (i && disc->number[i] != sector) i = disc->next[i];
    return i;
}

int disc_has(unsigned sector) { return toc.total && slot_of(sector); }
// The sector that the last frame waits for, or -1.
int disc_missing(void) { return missing; }

// Where the page writes a sector: 2,048 bytes of data, or 588 stereo frames of
// audio, little-endian. It takes the place of the one unused for longest.
// Returns NULL if one frame alone fills the cache, or for too many to `keep`.
uint8_t *disc_slot(unsigned sector, unsigned keep) {
    if (!toc.total || sector >= toc.lead_out) return NULL;
    unsigned i = slot_of(sector);
    if (!i) {
        i = 1;
        for (unsigned j = 2; j < SLOTS; ++j)
            if (disc->used[j] < disc->used[i]) i = j;
        if (disc->used[i] >= now) return NULL;
        if (disc->used[i]) {
            uint16_t *link = &disc->first[disc->number[i] % SLOTS];
            while (*link != i) link = &disc->next[*link];
            *link = disc->next[i];
        }
        disc->number[i] = sector;
        disc->next[i] = disc->first[sector % SLOTS];
        disc->first[sector % SLOTS] = i;
        disc->used[i] = now;
    }
    if (keep && disc->used[i] != KEEP) {
        if (kept_slots == BOOT_SLOTS) return NULL;
        ++kept_slots;
        disc->used[i] = KEEP;
    }
    return disc->sectors[i];
}

// Notes a miss, and stops both 68000s where they are: `stopped` ends the
// batch of instructions that is running, `halted` keeps later ones from
// starting. The VDP goes on, but nothing is drawn any more.
static const uint8_t *sector_at(unsigned sector) {
    unsigned i = slot_of(sector);
    if (i) {
        if (disc->used[i] != KEEP) disc->used[i] = now;
        return disc->sectors[i];
    }
    if (missing < 0) missing = (int)sector;
    Clown68000_State *both[] = {&console.m68k, &console.mega_cd.m68k};
    for (unsigned n = 0; n < 2; ++n) {
        both[n]->stopped = both[n]->halted = cc_true;
        both[n]->pending_interrupt = 0;
    }
    return NULL;
}

static const Track *track_at(unsigned sector) {
    for (unsigned t = 0; t < toc.total; ++t)
        if (sector < toc.tracks[t].end) return &toc.tracks[t];
    return NULL;
}

// Sectors count from INDEX 01 of track 1.
static void cd_seeked(void *user, cc_u32f sector) {
    (void)user;
    drive.data = sector;
}

// Outside the data tracks there are only zeros to read.
static void cd_sector_read(void *user, cc_u16l *buffer) {
    (void)user;
    unsigned sector = drive.data++;
    const Track *track = track_at(sector);
    const uint8_t *p = track && !track->audio && sector >= track->start ? sector_at(sector) : NULL;
    for (unsigned i = 0; i < CDC_SECTOR_SIZE / 2; ++i) buffer[i] = p ? p[i * 2] << 8 | p[i * 2 + 1] : 0;
}

static cc_bool cd_track_seeked(void *user, cc_u16f number, ClownMDEmu_CDDAMode mode) {
    (void)user;
    drive.track = 0;
    if (number < 1 || number > toc.total || !toc.tracks[number - 1].audio) return cc_false;
    drive.track = number;
    drive.mode = mode;
    drive.audio = toc.tracks[number - 1].start;
    drive.frame = 0;
    return cc_true;
}

// The audio sector after `sector`, moving on to another track if need be.
// Returns 0 where the music ends. Sector 0 is always data.
static unsigned audio_after(unsigned sector, unsigned *track) {
    const Track *t = &toc.tracks[*track - 1];
    if (++sector < t->end) return sector;
    if (drive.mode == CLOWNMDEMU_CDDA_PLAY_REPEAT) return t->start;
    if (drive.mode == CLOWNMDEMU_CDDA_PLAY_ONCE || *track == toc.total || !t[1].audio) return 0;
    // The pause between two tracks is played too.
    if (sector >= t[1].start) ++*track;
    return sector;
}

static size_t cd_audio_read(void *user, cc_s16l *buffer, size_t frames) {
    (void)user;
    size_t done = 0;
    while (done < frames && drive.track) {
        if (drive.audio >= toc.lead_out) drive.track = 0; // from a state that somebody made up
        const uint8_t *p = drive.track ? sector_at(drive.audio) : NULL;
        if (!p) break;
        for (; drive.frame < SECTOR / 4 && done < frames; ++drive.frame, ++done)
            for (unsigned side = 0; side < 2; ++side) {
                const uint8_t *sample = p + drive.frame * 4 + side * 2;
                buffer[done * 2 + side] = (cc_s16l)(sample[0] | sample[1] << 8);
            }
        if (drive.frame < SECTOR / 4) break;
        unsigned track = drive.track;
        drive.frame = 0;
        drive.audio = audio_after(drive.audio, &track);
        drive.track = drive.audio ? track : 0;
    }
    return done;
}

// What the drive will want next: `ahead` sectors on from where it reads data,
// or with `audio`, from where it plays. Returns -1 where nothing follows.
int disc_ahead(unsigned audio, unsigned ahead) {
    if (!toc.total) return -1;
    if (!audio) {
        unsigned sector = drive.data + ahead;
        const Track *track = track_at(sector);
        return track && !track->audio && sector >= track->start ? (int)sector : -1;
    }
    unsigned track = drive.track, sector = drive.audio;
    if (!track || !console.mega_cd.cdda.state.playing) return -1;
    while (ahead-- && sector) sector = audio_after(sector, &track);
    return sector ? (int)sector : -1;
}

static void chip_requested(void *user, ClownMDEmu *emu, size_t frames,
                           void (*generate)(ClownMDEmu *, cc_s16l *, size_t)) {
    (void)user;
    if (!toc.total) return;
    if (frames > 1024 - chip_count) frames = 1024 - chip_count;
    generate(emu, chip + chip_count * 2, frames);
    chip_count += frames;
}

// Called once, at the end of a frame. The core asks for 735 stereo frames in
// NTSC and drops the rest of 735.735, which would play a CD 0.1% too slowly.
static void music_requested(void *user, ClownMDEmu *emu, size_t frames,
                            void (*generate)(ClownMDEmu *, cc_s16l *, size_t)) {
    (void)user;
    if (!toc.total) return;
    if (!pal) {
        clock_fraction += 44100 * 1001;
        frames = clock_fraction / 60000;
        clock_fraction %= 60000;
    }
    music_count = frames;
    generate(emu, music, frames);
}

// Backup RAM. The core stands in for the calls of Sega's BIOS and wants files,
// so that is what is kept here: after 16 bytes of heading come the files, each
// with 11 bytes of name, one that is not 0 if it is protected, a length of two
// bytes, little-endian, and its contents. A name that starts with 0 ends the
// list. It is not the format of the real chip. That has 8 KiB, and the core
// always reports 100 free blocks of 64 bytes, so there is room for both.
// It lies where cartridges have their RAM, and all calls end within a frame.
static const char backup_heading[16] = "GenC BACKUP RAM";
static unsigned file_at, file_size, file_start;
enum { FILE_HEAD = 14, FILE_ROOM = 100 * 64 };

static uint8_t *backup(void) { return console.state.external_ram.buffer; }
static unsigned file_bytes(unsigned at) { return backup()[at + 12] | backup()[at + 13] << 8; }

// Walks the list. Returns the end of it, or 0 if it does not hold together.
static unsigned files_end(const char *name, unsigned *found) {
    unsigned at = sizeof backup_heading;
    if (memcmp(backup(), backup_heading, sizeof backup_heading)) return 0;
    while (at + FILE_HEAD <= BACKUP && backup()[at]) {
        // The core puts ".wp" behind the name of a protected file.
        if (name && !memcmp(name, backup() + at, 11) && (name[12] == 'w') == !!backup()[at + 11]) *found = at;
        at += FILE_HEAD + file_bytes(at);
    }
    return at <= BACKUP ? at : 0;
}

static void format_backup(void) {
    memset(backup(), 0, BACKUP);
    memcpy(backup(), backup_heading, sizeof backup_heading);
}

// Whether battery_buffer holds a backup RAM that can be used. The page asks
// after it has put a stored one there. If not, it is blank afterwards.
int backup_valid(void) {
    if (files_end(NULL, NULL)) return 1;
    format_backup();
    return 0;
}

static cc_bool file_found(const char *name) {
    unsigned found = 0;
    if (!files_end(name, &found) || !found) return cc_false;
    file_start = file_at = found + FILE_HEAD;
    file_size = file_bytes(found);
    return cc_true;
}
static cc_bool file_opened(void *user, const char *name) {
    (void)user;
    return file_found(name);
}
static cc_s16f file_read(void *user) {
    (void)user;
    return file_at < file_start + file_size ? backup()[file_at++] : -1;
}
static cc_bool file_measured(void *user, const char *name, size_t *size) {
    (void)user;
    if (!file_found(name)) return cc_false;
    *size = file_size;
    return cc_true;
}
static cc_bool file_removed(void *user, const char *name) {
    (void)user;
    unsigned found = 0, end = files_end(name, &found);
    if (!end || !found) return cc_false;
    unsigned next = found + FILE_HEAD + file_bytes(found);
    memmove(backup() + found, backup() + next, end - next);
    memset(backup() + end - (next - found), 0, next - found);
    return cc_true;
}

// The core does not say how much will come, and cannot tell the game later
// that it was too much. So it is refused here unless there is room for as
// much as the game was told. What goes beyond that is lost.
static cc_bool file_created(void *user, const char *name) {
    unsigned found = 0, end = files_end(name, &found);
    unsigned old = found ? FILE_HEAD + file_bytes(found) : 0;
    if (!end || end - old + FILE_HEAD + FILE_ROOM > BACKUP) return cc_false;
    if (found) file_removed(user, name);
    end -= old;
    memcpy(backup() + end, name, 11);
    backup()[end + 11] = name[12] == 'w';
    file_start = file_at = end + FILE_HEAD;
    file_size = 0;
    return cc_true;
}
static void file_written(void *user, cc_u8f byte) {
    (void)user;
    if (file_at >= BACKUP) return;
    backup()[file_at++] = byte;
    file_size = file_at - file_start;
    backup()[file_start - 2] = file_size;
    backup()[file_start - 1] = file_size >> 8;
}
static void file_closed(void *user) { (void)user; }

// Without a disc in the drive nothing below runs in a frame.
static struct {
    uint32_t palette[VDP_TOTAL_COLOURS];
    unsigned width, height, drawn, torn, clock_fraction;
    uint32_t drive[sizeof drive / 4];
} before;

// Returns 0 if the sector that the last try stopped at is still not there.
static int frame_begins(void) {
    if (missing >= 0 && !slot_of(missing)) return 0;
    missing = -1;
    disc->before = console;
    memcpy(before.palette, palette, sizeof palette);
    memcpy(before.drive, &drive, sizeof drive);
    before.width = width, before.height = height, before.drawn = drawn, before.torn = torn;
    before.clock_fraction = clock_fraction;
    chip_count = music_count = 0;
    memset(chip, 0, sizeof chip);
    return 1;
}

// Returns 0 if a sector was missing. Then all is as before the frame. Pixels
// need no copy: until the miss the frame drew what it will draw again.
static int frame_ends(void) {
    if (missing < 0) {
        ++now;
        return 1;
    }
    console = disc->before;
    memcpy(palette, before.palette, sizeof palette);
    memcpy(&drive, before.drive, sizeof drive);
    width = before.width, height = before.height, drawn = before.drawn, torn = before.torn;
    clock_fraction = before.clock_fraction;
    return 0;
}

// Stretches `frames` stereo frames onto `count` as mix() does with FM, and
// adds them to disc_sound.
static void stretch(const cc_s16l *from, unsigned frames, int last[2], unsigned count, int divisor) {
    if (!frames) return;
    for (unsigned i = 0; i < count; ++i) {
        uint32_t at = (uint64_t)(i + 1) * frames * 65536 / count;
        unsigned k = at >> 16;
        int f = at & 0xffff;
        for (unsigned side = 0; side < 2; ++side) {
            int a = k ? from[k * 2 - 2 + side] : last[side];
            disc_sound[i * 2 + side] += (a + (f ? (from[k * 2 + side] - a) * f / 65536 : 0)) / divisor;
        }
    }
    last[0] = from[frames * 2 - 2];
    last[1] = from[frames * 2 - 1];
}

static void mix_disc(unsigned count) {
    memset(disc_sound, 0, sizeof disc_sound);
    stretch(chip, chip_count, chip_last, count, CLOWNMDEMU_PCM_VOLUME_DIVISOR);
    stretch(music, music_count, music_last, count, CLOWNMDEMU_CDDA_VOLUME_DIVISOR);
}

static void quiet_drive(void) {
    memset(&drive, 0, sizeof drive);
    memset(chip_last, 0, sizeof chip_last);
    memset(music_last, 0, sizeof music_last);
    memset(disc_sound, 0, sizeof disc_sound);
    clock_fraction = 0;
    missing = -1;
}

static unsigned bcd(unsigned n) { return n / 10 << 4 | n % 10; }
static int power_on(unsigned region, unsigned words);
static unsigned regions_in(const uint8_t *field);

// Puts in the disc whose table of contents the page wrote to state_buffer:
// the number of tracks and of sectors, then three words a track as in Track.
// Ends the game that ran before. Returns 0, with no change, for a bad table.
int insert_disc(void) {
    const uint32_t *words = (const uint32_t *)exchange;
    unsigned total = words[0], end = 0;
    if (!total || total > TRACKS || words[1] > LAST_SECTOR || words[4]) return 0;
    for (unsigned t = 0; t < total; ++t) {
        const uint32_t *track = words + 2 + t * 3;
        if (track[0] < end || track[1] <= track[0] || track[1] > words[1] || track[2] > 1 || (!t && track[0])) return 0;
        end = track[1];
    }
    memcpy(&toc, words, 8 + total * sizeof *toc.tracks);
    memset(disc->snapshots, 0, sizeof disc->snapshots);
    memset(disc->used, 0, sizeof disc->used);
    memset(disc->first, 0, sizeof disc->first);
    forget_snapshots();
    now = 1;
    kept_slots = 0;
    loaded = 0;
    return 1;
}

// Takes the disc out if there is one. Called before a cartridge goes in.
static void eject(void) {
    if (!toc.total) return;
    toc.total = 0;
    forget_snapshots();
    quiet_drive();
}

// Switches the console on with the disc in it, and blank backup RAM. The page
// has put the sectors that the core reads for this into the cache, see
// bootSectors() in web/disc.js. Regions as in load_rom(). Returns the region,
// or 0 if a sector is missing.
int load_disc(unsigned region) {
    if (!disc_has(0) || region > 3) return 0;
    if (!region) region = region_of(regions_in(disc->sectors[slot_of(0)] + 0x1f0));
    quiet_drive();
    power_on(region, 0);
    format_backup();
    if (missing >= 0) return loaded = 0;
    // The core never fills these in. As on a CD they are in BCD, and time
    // counts from two seconds before the first sector.
    unsigned time = toc.lead_out + 150;
    console.mega_cd.cdd.last_track = bcd(toc.total);
    console.mega_cd.cdd.lead_out_m = bcd(time / 4500);
    console.mega_cd.cdd.lead_out_s = bcd(time / 75 % 60);
    console.mega_cd.cdd.lead_out_f = bcd(time % 75);
    return loaded;
}

// The reset button. The core would let CD audio play on.
static void reset_disc(void) {
    quiet_drive();
    CDC_Initialise(&console.mega_cd.cdc);
    CDDA_Initialise(&console.mega_cd.cdda);
    ClownMDEmu_SoftReset(&console, cc_false, cc_true);
}
