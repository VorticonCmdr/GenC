/* Differential fuzz of the renderer: vdp.c of the oracle against the one that ships. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "source/vdp.h"

#define API(P) void P##_VDP_Constant_Initialise(void); \
 void P##_VDP_Initialise(VDP *); \
 void P##_VDP_BeginScanline(VDP *); \
 void P##_VDP_EndScanline(VDP *, cc_u16f, VDP_ScanlineRenderedCallback, const void *); \
 cc_u16f P##_VDP_ReadData(VDP *); \
 cc_u16f P##_VDP_ReadControl(VDP *); \
 void P##_VDP_WriteData(VDP *, cc_u16f, VDP_ColourUpdatedCallback, const void *); \
 void P##_VDP_WriteControl(VDP *, cc_u16f, VDP_ColourUpdatedCallback, const void *, VDP_DMATransferBeginCallback, VDP_ReadCallback, const void *, VDP_KDebugCallback, const void *, cc_u32f); \
 void P##_VDP_WriteDebugData(VDP *, cc_u16f); \
 void P##_VDP_WriteDebugControl(VDP *, cc_u16f);
API(Old) API(New)

void LogMessage(const char *format, ...) { (void)format; }

static uint64_t rng;
static uint64_t rnd(void) { rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17; return rng * 0x2545F4914F6CDD1DULL; }
static unsigned below(unsigned n) { return (unsigned)((rnd() >> 32) * n >> 32); }
static int chance(unsigned percent) { return below(100) < percent; }

/* What a scanline delivered: every span with its bounds and its pixels. */
typedef struct {
  unsigned spans;
  struct { unsigned line, left, right, width, height; } span[4];
  unsigned char pixels[4][VDP_MAX_SCANLINE_WIDTH];
  uint64_t colours;
} Output;
static Output out[2];
static VDP vdp[2];

static void drawn(void *user, cc_u16f line, const cc_u8l *pixels, cc_u16f left, cc_u16f right, cc_u16f width, cc_u16f height) {
  Output *o = user;
  unsigned n = o->spans++;
  if (n >= 4 || right > VDP_MAX_SCANLINE_WIDTH) { puts("FAIL a callback with impossible arguments"); exit(1); }
  o->span[n].line = line; o->span[n].left = left; o->span[n].right = right;
  o->span[n].width = width; o->span[n].height = height;
  if (right > left) memcpy(o->pixels[n] + left, pixels + left, right - left);
}
static void coloured(void *user, cc_u16f index, cc_u16f colour) {
  Output *o = user;
  o->colours = (o->colours ^ index << 16 ^ colour) * 0x9E3779B97F4A7C15ULL;
}
static void dma_begins(void *user, cc_u32f cycle) { (void)user; (void)cycle; }
static cc_u16f dma_read(void *user, cc_u32f address, cc_u32f cycle) { (void)user; (void)cycle; return (address * 0x9E3779B1u) >> 13 & 0xFFFF; }
static void kdebug(void *user, const char *text) { (void)user; (void)text; }

static void control(unsigned value) {
  Old_VDP_WriteControl(&vdp[0], value, coloured, &out[0], dma_begins, dma_read, NULL, kdebug, NULL, 0);
  New_VDP_WriteControl(&vdp[1], value, coloured, &out[1], dma_begins, dma_read, NULL, kdebug, NULL, 0);
}
static void data(unsigned value) {
  Old_VDP_WriteData(&vdp[0], value, coloured, &out[0]);
  New_VDP_WriteData(&vdp[1], value, coloured, &out[1]);
}
static void reg(unsigned number, unsigned value) { control(0x8000 | number << 8 | (value & 0xFF)); }
static void point(unsigned code, unsigned address) {
  control((code & 3) << 14 | (address & 0x3FFF));
  control((code & 0x3C) << 2 | (address >> 14 & 7));
}
enum { VRAM = 1, CRAM = 3, VSRAM = 5 };

/* Registers in the way games set them, with the rare settings made frequent. */
static unsigned mode4, hscroll, sprites, wide;
static void random_register(void) {
  switch (below(16)) {
    case 0: reg(1, 0x14 | (chance(90) ? 0x40 : 0) | (chance(25) ? 8 : 0) | (chance(6) ? 0x80 : 0)); break;
    case 1: reg(2, below(256)); break;
    case 2: reg(3, below(256)); break;
    case 3: reg(4, below(256)); break;
    case 4: sprites = below(256); reg(5, sprites); break;
    case 5: reg(6, chance(20) ? 0x20 : 0); break;
    case 6: reg(7, below(256)); break;
    case 7: case 8: reg(11, below(8)); break;
    case 9: case 10:
      mode4 = (chance(75) ? 0x81 : 0) | (chance(50) ? 8 : 0) | (chance(25) ? 6 : below(3) * 2);
      reg(12, mode4);
      break;
    case 11: hscroll = below(64); reg(13, hscroll); break;
    case 12: reg(14, chance(80) ? 0 : 0x11 & below(256)); break;
    case 13: reg(16, below(256)); break;
    /* A window that ends beyond the line buffer, 32 pairs of tiles, makes the
       original write past the end of its own. That needs widescreen. */
    case 14: reg(17, (chance(50) ? 0x80 : 0) | (chance(40) ? 0 : below(33 - (wide + 1) / 2))); break;
    case 15: reg(18, chance(50) ? 0 : (chance(50) ? 0x80 : 0) | below(32)); break;
  }
}

/* A quarter of the tiles is empty and a fifth has some empty rows. Colours 14
   and 15 are frequent, as sprites shade with them. */
static void random_vram(void) {
  unsigned tile, i;
  for (tile = 0; tile < 0x10000; tile += 32) {
    unsigned kind = below(100);
    for (i = 0; i < 32; i += 4) {
      unsigned row = (unsigned)rnd(), k;
      if (kind < 25 || (kind < 45 && chance(60))) row = 0;
      else if (kind < 60) row &= (unsigned)rnd() & (unsigned)rnd();
      else if (kind < 80) for (k = 0; k < 32; k += 4) if (chance(50)) row |= 0xEu << k;
      vdp[0].state.vram[tile + i] = (cc_u8l)(row >> 24);
      vdp[0].state.vram[tile + i + 1] = (cc_u8l)(row >> 16);
      vdp[0].state.vram[tile + i + 2] = (cc_u8l)(row >> 8);
      vdp[0].state.vram[tile + i + 3] = (cc_u8l)row;
    }
  }
  memcpy(vdp[1].state.vram, vdp[0].state.vram, sizeof vdp[0].state.vram);
}

static unsigned sprite_x(void) {
  unsigned width = mode4 & 0x81 ? 320 : 256;
  if (chance(8)) return 0;                     /* masks what follows */
  if (chance(20)) return 0x80 - 40 + below(48);     /* around the left edge */
  if (chance(20)) return 0x80 + width - 40 + below(48);
  if (chance(5)) return below(512);
  return 0x80 + below(width);
}
static void random_sprite(unsigned index, unsigned middle, unsigned spread, unsigned x) {
  reg(15, 2);
  point(VRAM, (sprites & (mode4 & 0x81 ? 0xFE : 0xFF)) * 0x200 + index * 8);
  data(middle + below(spread) + (chance(3) ? below(1024) : 0));
  data(below(16) << 8 | (chance(97) ? (index + 1) & 127 : below(128)));
  data((unsigned)(rnd() >> 40) | (chance(25) ? 0x6000 : 0));
  data(x);
}
static void random_sprites(void) {
  unsigned total = chance(15) ? below(4) : 20 + below(108), i;
  unsigned double_height = (mode4 & 6) == 6;
  unsigned crowd = chance(40), spread = crowd ? 1 + below(24) : 240, middle = (crowd ? 128 + below(224) : 120) << double_height;
  unsigned together = chance(30), x = sprite_x();
  for (i = 0; i < total; ++i) random_sprite(i, middle, spread << double_height, together ? x + below(24) : sprite_x());
  if (total < 128) { /* end of the list */
    point(VRAM, (sprites & (mode4 & 0x81 ? 0xFE : 0xFF)) * 0x200 + (total ? total - 1 : 0) * 8 + 2);
    data(below(16) << 8);
  }
}
static void random_scrolling(void) {
  unsigned i;
  reg(15, 2);
  point(VSRAM, 0);
  for (i = 0; i < 40; ++i) data((unsigned)(rnd() >> 40));
  if (chance(70)) {
    point(VRAM, hscroll << 10);
    for (i = 0; i < 480; ++i) data((unsigned)(rnd() >> 40) & 0x3FF);
  }
}
static void random_colours(void) {
  unsigned i;
  reg(15, 2);
  point(CRAM, below(64) * 2);
  for (i = below(8); i; --i) data((unsigned)(rnd() >> 40));
}

/* What a program does to a picture while it is drawn. */
static unsigned long events;
static void event(void) {
  unsigned i;
  ++events;
  switch (below(12)) {
    default: random_register(); break;
    case 0: reg(15, 2); point(VSRAM, below(40) * 2); data((unsigned)(rnd() >> 40)); break;
    case 1: reg(15, 2); point(VRAM, (hscroll << 10) + below(480) * 2); data((unsigned)(rnd() >> 40)); break;
    case 2: random_sprite(below(128), 128 + below(224), 32, sprite_x()); break;
    case 3: reg(15, 2); point(VRAM, below(0x8000) * 2); for (i = below(16); i; --i) data((unsigned)(rnd() >> 40)); break;
    case 4: random_colours(); break;
    case 5: /* fill */
      reg(15, 1); reg(19, 1 + below(255)); reg(20, 0); reg(23, 0x80);
      point(0x20 | VRAM, below(0x10000)); data((unsigned)(rnd() >> 40) & (chance(50) ? 0 : 0xFFFF));
      break;
    case 6: /* copy */
      reg(15, 1); reg(19, 1 + below(255)); reg(20, 0); reg(21, below(256)); reg(22, below(256)); reg(23, 0xC0);
      point(0x30, below(0x10000));
      break;
    case 7: /* a transfer from the 68000's bus, at times into the sprite table */
      reg(15, 2); reg(19, 1 + below(64)); reg(20, 0); reg(21, below(256)); reg(22, below(256)); reg(23, below(128));
      point(0x20 | VRAM, chance(50) ? sprites << 9 : below(0x8000) * 2);
      break;
  }
}
static void debug_register(unsigned value) {
  Old_VDP_WriteDebugControl(&vdp[0], 0); New_VDP_WriteDebugControl(&vdp[1], 0);
  Old_VDP_WriteDebugData(&vdp[0], value); New_VDP_WriteDebugData(&vdp[1], value);
}
static void configure(void) {
  VDP_Configuration *c = &vdp[0].configuration;
  memset(c, 0, sizeof *c);
  if (chance(4)) c->sprites_disabled = cc_true;
  if (chance(4)) c->window_disabled = cc_true;
  if (chance(4)) c->planes_disabled[below(2)] = cc_true;
  wide = chance(50) ? 0 : chance(90) ? 7 : below(VDP_MAX_WIDESCREEN_TILES + 1);
  c->widescreen_tiles = (cc_u8l)wide;
  vdp[1].configuration = *c;
  if (vdp[0].state.window.horizontal_boundary + (wide + 1) / 2 > 32) reg(17, 0); /* see random_register() */
  /* The limits depend on the width. The player does this too. */
  vdp[0].state.sprite_row_cache.needs_updating = vdp[1].state.sprite_row_cache.needs_updating = cc_true;
}

enum { LINES, WIDE, OFF, SPLIT, WINDOW, CELL, HLINE, HCELL, HFULL, SHADE, DOUBLE, H32, V30, KIB128, FORCED, HIDDEN, SPRITES, CROWDED, MASKS, UNMASKED, KINDS };
static const char *const kind[] = { "lines", "widescreen", "display off", "two spans", "window on all", "2-cell vscroll", "line hscroll", "cell hscroll", "full hscroll",
  "shadow/highlight", "double resolution", "256 wide", "240 high", "128 KiB", "forced layer", "layers hidden", "with sprites", "sprite limit", "mask sprite", "masking allowed" };
static unsigned long seen[KINDS];
static uint64_t picture = 1;

static void count_line(const VDP *v, unsigned line) {
  const VDP_State *s = &v->state;
  const VDP_SpriteRowCacheRow *row = &s->sprite_row_cache.rows[line];
  unsigned i, mask = 0;
  ++seen[LINES]; seen[WIDE] += v->configuration.widescreen_tiles != 0;
  if (!s->display_enabled) { ++seen[OFF]; return; }
  if ((line < s->window.vertical_boundary) != s->window.aligned_bottom) ++seen[WINDOW];
  else seen[SPLIT] += s->window.horizontal_boundary != 0;
  seen[CELL] += s->vscroll_mode == VDP_VSCROLL_MODE_2CELL;
  seen[HLINE] += s->hscroll_mask == 0xFF; seen[HCELL] += s->hscroll_mask == 0xF8; seen[HFULL] += s->hscroll_mask == 0;
  seen[SHADE] += s->shadow_highlight_enabled; seen[DOUBLE] += s->double_resolution_enabled;
  seen[H32] += !s->h40_enabled; seen[V30] += s->v30_enabled; seen[KIB128] += s->extended_vram_enabled;
  seen[FORCED] += s->debug.forced_layer != 0; seen[HIDDEN] += s->debug.hide_layers;
  seen[SPRITES] += row->total != 0; seen[CROWDED] += row->total >= (s->h40_enabled ? 20 : 16);
  for (i = 0; i < row->total; ++i) {
    unsigned at = ((s->sprite_table_address & (~0x1FFu << s->h40_enabled)) + row->sprites[i].table_index * 8 + 6) & 0xFFFF;
    mask |= !((s->vram[at] << 8 | s->vram[at + 1]) & 0x1FF);
  }
  seen[MASKS] += mask;
}

static int differ(long run, unsigned line, const char *what) {
  const VDP_State *s = &vdp[0].state;
  printf("DIFFER run %ld line %u: %s\n", run, line, what);
  printf("  wide %u, h40 %u, v30 %u, display %u, shadow %u, double %u, 128 KiB %u, hscroll mask %02x, vscroll mode %u, forced layer %u, hidden %u\n", vdp[0].configuration.widescreen_tiles, s->h40_enabled,
    s->v30_enabled, s->display_enabled, s->shadow_highlight_enabled, s->double_resolution_enabled, s->extended_vram_enabled, s->hscroll_mask, (unsigned)s->vscroll_mode, s->debug.forced_layer, s->debug.hide_layers);
  printf("  window right %u bottom %u at %u, %u, planes %05x %05x %05x, %u sprites, background %02x\n", s->window.aligned_right, s->window.aligned_bottom, s->window.horizontal_boundary, s->window.vertical_boundary,
    s->plane_a_address, s->plane_b_address, s->window_address, s->sprite_row_cache.rows[line].total, s->background_colour);
  return 1;
}

static int compare(long run, unsigned line) {
  unsigned n, x;
  char text[160];
  if (out[0].spans != out[1].spans) return differ(run, line, "number of callbacks");
  if (memcmp(out[0].span, out[1].span, out[0].spans * sizeof *out[0].span)) return differ(run, line, "arguments of the callback");
  if (out[0].colours != out[1].colours) return differ(run, line, "colours reported");
  for (n = 0; n < out[0].spans; ++n)
    for (x = out[0].span[n].left; x < out[0].span[n].right; ++x) {
      picture = (picture ^ out[0].pixels[n][x]) * 0x9E3779B97F4A7C15ULL;
      if (out[0].pixels[n][x] == out[1].pixels[n][x]) continue;
      snprintf(text, sizeof text, "span %u, %u to %u, pixel %u is %02x and was %02x", n, out[0].span[n].left, out[0].span[n].right, x, out[1].pixels[n][x], out[0].pixels[n][x]);
      return differ(run, line, text);
    }
  /* All that a program or a save state can see, and what the next line starts from. */
  if (vdp[0].state.allow_sprite_masking != vdp[1].state.allow_sprite_masking) return differ(run, line, "allow_sprite_masking");
  if (line % 32 == 31 && memcmp(&vdp[0], &vdp[1], sizeof vdp[0])) return differ(run, line, "the state");
  return 0;
}

/* Two renderers in a row have their buffers at the same place, so what one
   forgets to clear would hold what the other left there: the right pixels. */
__attribute__((noinline)) static void spoil_the_stack(unsigned value) {
  volatile unsigned char bytes[0x2000];
  unsigned i;
  for (i = 0; i < sizeof bytes; ++i) bytes[i] = (unsigned char)(value + i * 7) & 0x7F;
}

int main(int count, char **arguments) {
  long runs = atol(arguments[1]), run;
  unsigned long spans = 0;
  unsigned i;
  (void)count;
  rng = strtoull(arguments[2], 0, 0) * 0x9E3779B97F4A7C15ULL | 1;
  Old_VDP_Constant_Initialise(); New_VDP_Constant_Initialise();
  for (run = 0; run < runs; ++run) {
    unsigned line, lines, busy = chance(50) ? 0 : 1 + below(chance(80) ? 6 : 60);
    if (run % 64 == 0) {
      memset(vdp, 0, sizeof vdp);
      Old_VDP_Initialise(&vdp[0]); New_VDP_Initialise(&vdp[1]);
      reg(1, 0x54); mode4 = 0x81; reg(12, mode4); sprites = 0; hscroll = 0;
      debug_register(0);
    }
    configure();
    if (run % 4 == 0) random_vram();
    for (i = chance(50) ? 40 : 4; i; --i) random_register();
    random_scrolling(); random_sprites(); random_colours();
    debug_register(chance(90) ? 0 : below(4) << 7 | (chance(15) ? 0x40 : 0));
    lines = (vdp[0].state.v30_enabled ? 30 : 28) * (vdp[0].state.double_resolution_enabled ? 16 : 8);
    for (line = 0; line < lines; ++line) {
      if (busy && chance(busy)) event();
      Old_VDP_BeginScanline(&vdp[0]); New_VDP_BeginScanline(&vdp[1]);
      while (busy && chance(busy)) event();
      out[0].spans = out[1].spans = 0;
      spoil_the_stack(line);
      Old_VDP_EndScanline(&vdp[0], line, drawn, &out[0]);
      spoil_the_stack(line + 1);
      New_VDP_EndScanline(&vdp[1], line, drawn, &out[1]);
      count_line(&vdp[0], line);
      spans += out[0].spans;
      if (compare(run, line)) return 1;
      seen[UNMASKED] += vdp[0].state.allow_sprite_masking;
    }
    if (memcmp(&vdp[0], &vdp[1], sizeof vdp[0])) return differ(run, 0, "the state after the frame");
    point(0, below(0x8000) * 2);
    if (Old_VDP_ReadData(&vdp[0]) != New_VDP_ReadData(&vdp[1]) || Old_VDP_ReadControl(&vdp[0]) != New_VDP_ReadControl(&vdp[1])) return differ(run, 0, "a port");
  }
  printf("ok: %ld frames, %lu spans, %lu changes while drawing, picture hash %016llx\nlines:", runs, spans, events, (unsigned long long)picture);
  for (i = 0; i < KINDS; ++i) printf("%s %s %lu", i ? "," : "", kind[i], seen[i]);
  puts("");
  for (i = 0; i < KINDS; ++i) if (!seen[i] && runs >= 500) { printf("FAIL nothing drawn with: %s\n", kind[i]); return 1; }
  return 0;
}
