// Save states and the rewind history. Part of player.c.
//
// A state holds every value that later frames depend on, one by one, so the
// format does not follow the structs of the core or the compiler. All
// numbers are little-endian. docs/m3.md has the layout.
//
// State files come from outside. They are first read in CHECK mode, which
// writes nothing. Every read is bounded, and a value that the core uses as an
// index, a shift, a case or a number of cycles to run has an upper limit.

// Version 4 added what a disc needs, the margin of the picture and the timing
// of the VDP. The last changed what a cartridge's state holds, so older ones
// are refused. If a later version leaves that part alone, keep this at 4.
enum { STATE_HEADER = 36, STATE_VERSION = 4, OLDEST_CARTRIDGE_STATE = 4 };
static uint8_t cartridge_id[20];

typedef struct {
    uint8_t *at, *end;
    enum { SAVE, CHECK, LOAD } mode;
    int ok;
} Stream;

static uint8_t *take(Stream *s, unsigned bytes) {
    if ((unsigned)(s->end - s->at) < bytes) {
        s->ok = 0;
        return NULL;
    }
    s->at += bytes;
    return s->at - bytes;
}

// Writes `value`, or returns the stored one. A bad one reads as 0. Inlining
// this at some 200 places costs 20 KiB and saves nothing.
__attribute__((noinline)) static uint32_t number(Stream *s, uint32_t value, unsigned bytes, uint32_t max) {
    uint8_t *p = take(s, bytes);
    if (!p) return 0;
    if (s->mode == SAVE) {
        for (unsigned i = 0; i < bytes; ++i) p[i] = value >> i * 8;
        return value;
    }
    value = 0;
    for (unsigned i = 0; i < bytes; ++i) value |= (uint32_t)p[i] << i * 8;
    if (value <= max) return value;
    s->ok = 0;
    return 0;
}

static void bulk(Stream *s, void *data, unsigned bytes) {
    uint8_t *p = take(s, bytes);
    if (!p) return;
    if (s->mode == SAVE) memcpy(p, data, bytes);
    if (s->mode == LOAD) memcpy(data, p, bytes);
}

#define FIELD(value, bytes, max) do { \
    uint32_t stored = number(s, value, bytes, max); \
    if (s->mode == LOAD) (value) = stored; \
} while (0)
#define FLAG(value) FIELD(value, 1, 1)
#define BYTE(value, max) FIELD(value, 1, max)
#define WORD(value, max) FIELD(value, 2, max)
#define LONG(value, max) FIELD(value, 4, max)
#define EACH(i, array) for (unsigned i = 0; i < sizeof(array) / sizeof *(array); ++i)

static void m68k_state(Stream *s, Clown68000_State *m) {
    EACH(i, m->data_registers) LONG(m->data_registers[i], ~0u);
    EACH(i, m->address_registers) LONG(m->address_registers[i], ~0u);
    LONG(m->supervisor_stack_pointer, ~0u);
    LONG(m->user_stack_pointer, ~0u);
    LONG(m->program_counter, ~0u);
    WORD(m->status_register, 0xffff);
    WORD(m->instruction_register, 0xffff);
    FLAG(m->halted);
    FLAG(m->stopped);
    BYTE(m->pending_interrupt, 7);
}

static void cpu_state(Stream *s) {
    ClownZ80_State *z = &console.z80;
    m68k_state(s, &console.m68k);
    BYTE(z->register_mode, 2);
    WORD(z->cycles, 0xffff);
    WORD(z->program_counter, 0xffff);
    WORD(z->stack_pointer, 0xffff);
    cc_u8l *registers[] = {
        &z->a,  &z->f,  &z->b,  &z->c,  &z->d,  &z->e,  &z->h,   &z->l,   &z->a_,  &z->f_,  &z->b_,
        &z->c_, &z->d_, &z->e_, &z->h_, &z->l_, &z->ixh, &z->ixl, &z->iyh, &z->iyl, &z->r,   &z->i,
    };
    EACH(i, registers) BYTE(*registers[i], 255);
    FLAG(z->interrupts_enabled);
    FLAG(z->interrupt_pending);
    // The pristine core, built for comparison, lacks what the Z80 patches add.
    uint8_t none = 0;
#ifdef CLOWNZ80_INTERRUPT_MODES
    BYTE(z->interrupt_mode, 2);
    FLAG(z->interrupts_enabled_backup);
#else
    BYTE(none, 2);
    FLAG(none);
#endif
#ifdef CLOWNZ80_HALT
    FLAG(z->interrupt_delayed);
    FLAG(z->halted);
#else
    FLAG(none);
    FLAG(none);
#endif
}

static void bus_state(Stream *s) {
    ClownMDEmu_State *g = &console.state;
    FLAG(g->m68k.h_int_pending);
    FLAG(g->m68k.v_int_pending);
    FLAG(g->m68k.frozen_by_dma_transfer);
    LONG(g->z80.cycle_countdown, 0xffff);
    WORD(g->z80.bank, 0x1ff);
    FLAG(g->z80.bus_requested);
    FLAG(g->z80.reset_held);
    FLAG(g->z80.frozen_by_dma_transfer);
    EACH(i, g->io_ports) {
        BYTE(g->io_ports[i].mask, 255);
        BYTE(g->io_ports[i].cached_write, 255);
    }
    // The cartridge header sets the rest of external_ram when it is loaded.
    FLAG(g->external_ram.mapped_in);
    EACH(i, g->cartridge_bankswitch) BYTE(g->cartridge_bankswitch[i], 255);
    // How far the 68000 ran past the end of the frame.
    LONG(g->sync.m68k.cycles_available, 0xffff);
    // ClownMDEmu_SaveState leaves the pads' six-button counters out.
    for (unsigned i = 0; i < 2; ++i) {
        Controller *pad = &console.controller_manager.state.ea_multitap.controllers[i];
        WORD(pad->countdown, 0xffff);
        BYTE(pad->strobes, 3);
        FLAG(pad->th_bit);
    }
}

static void sound_state(Stream *s) {
    FM_State *f = &console.fm.state;
    PSG_State *p = &console.psg.state;
    EACH(c, f->channels) {
        FM_Channel *channel = &f->channels[c].state;
        EACH(o, channel->operators) {
            FM_Operator *op = &channel->operators[o];
            LONG(op->phase.position, ~0u);
            LONG(op->phase.step, ~0u);
            WORD(op->phase.f_number_and_block, 0xffff);
            WORD(op->phase.key_code, 0xffff);
            WORD(op->phase.detune, 0xffff);
            WORD(op->phase.multiplier, 0xffff);
            WORD(op->countdown, 0xffff);
            WORD(op->cycle_counter, 0xffff);
            WORD(op->delta_index, 0xffff);
            WORD(op->attenuation, 0xffff);
            WORD(op->total_level, 0xffff);
            WORD(op->sustain_level, 0xffff);
            BYTE(op->key_scale, 3);
            EACH(r, op->rates) BYTE(op->rates[r], 31);
            BYTE(op->envelope_mode, FM_OPERATOR_ENVELOPE_MODE_RELEASE);
            FLAG(op->key_on);
            FLAG(op->amplitude_modulation_on);
            FLAG(op->ssgeg.enabled);
            FLAG(op->ssgeg.attack);
            FLAG(op->ssgeg.alternate);
            FLAG(op->ssgeg.hold);
            FLAG(op->ssgeg.invert);
        }
        BYTE(channel->feedback_divisor, 9);
        BYTE(channel->algorithm, 7);
        WORD(channel->operator_1_previous_samples[0], 0xffff);
        WORD(channel->operator_1_previous_samples[1], 0xffff);
        BYTE(channel->amplitude_modulation_shift, 7);
        BYTE(channel->phase_modulation_sensitivity, 7);
        FLAG(f->channels[c].pan_left);
        FLAG(f->channels[c].pan_right);
    }
    EACH(i, f->channel_3_metadata.frequencies) WORD(f->channel_3_metadata.frequencies[i], 0xffff);
    FLAG(f->channel_3_metadata.per_operator_frequencies_enabled);
    FLAG(f->channel_3_metadata.csm_mode_enabled);
    BYTE(f->port, 3);
    BYTE(f->address, 255);
    WORD(f->dac_sample, 0x1ff);
    FLAG(f->dac_enabled);
    FLAG(f->dac_test);
    WORD(f->raw_timer_a_value, 0xffff);
    EACH(i, f->timers) {
        LONG(f->timers[i].value, ~0u);
        LONG(f->timers[i].counter, ~0u);
        FLAG(f->timers[i].enabled);
    }
    BYTE(f->cached_address_27, 255);
    BYTE(f->cached_upper_frequency_bits, 255);
    BYTE(f->cached_upper_frequency_bits_fm3_multi_frequency, 255);
    BYTE(f->leftover_cycles, FM_SAMPLE_RATE_DIVIDER - 1);
    BYTE(f->status, 255);
    BYTE(f->busy_flag_counter, 255);
    BYTE(f->lfo.frequency, 7);
    BYTE(f->lfo.amplitude_modulation, 255);
    BYTE(f->lfo.phase_modulation, 255);
    BYTE(f->lfo.sub_counter, 255);
    BYTE(f->lfo.counter, 255);
    FLAG(f->lfo.enabled);

    EACH(i, p->tones) {
        WORD(p->tones[i].countdown, 0xffff);
        WORD(p->tones[i].countdown_master, 0xffff);
        BYTE(p->tones[i].attenuation, 15);
        FLAG(p->tones[i].output_bit);
    }
    WORD(p->noise.countdown, 0xffff);
    BYTE(p->noise.attenuation, 15);
    FLAG(p->noise.fake_output_bit);
    FLAG(p->noise.real_output_bit);
    BYTE(p->noise.frequency_mode, 3);
    BYTE(p->noise.type, PSG_NOISE_TYPE_WHITE);
    WORD(p->noise.shift_register, 0xffff);
    BYTE(p->latched_command.channel, 3);
    FLAG(p->latched_command.is_volume_command);

    LowPassFilter_FirstOrder_State *filters[] = {
        &console.state.low_pass_filters.fm[0], &console.state.low_pass_filters.fm[1],
        &console.state.low_pass_filters.psg[0],
    };
    EACH(i, filters) {
        WORD(filters[i]->previous_sample, 0xffff);
        WORD(filters[i]->previous_output, 0xffff);
    }
    // What the resampler in player.c carries into the next frame.
    LONG(fraction, 59999);
    int *last[] = {&fm_last[0], &fm_last[1], &psg_last};
    EACH(i, last) {
        int16_t sample = *last[i];
        WORD(sample, 0xffff);
        *last[i] = sample;
    }
}

// The debug registers' text buffer is left out. Nothing reads it back.
static void video_state(Stream *s) {
    VDP_State *v = &console.vdp.state;
    FLAG(v->access.write_pending);
    LONG(v->access.address_register, 0x1ffff);
    WORD(v->access.code_register, 0x3f);
    BYTE(v->access.increment, 255);
    BYTE(v->access.selected_buffer, VDP_ACCESS_INVALID);
    FLAG(v->dma.enabled);
    BYTE(v->dma.mode, VDP_DMA_MODE_COPY);
    BYTE(v->dma.source_address_high, 0x7f);
    WORD(v->dma.source_address_low, 0xffff);
    WORD(v->dma.length, 0xffff);
    LONG(v->plane_a_address, 0x1ffff);
    LONG(v->plane_b_address, 0x1ffff);
    LONG(v->window_address, 0x1ffff);
    LONG(v->sprite_table_address, 0x1ffff);
    LONG(v->hscroll_address, 0x1ffff);
    FLAG(v->window.aligned_right);
    FLAG(v->window.aligned_bottom);
    WORD(v->window.horizontal_boundary, 31);
    WORD(v->window.vertical_boundary, 0xffff);
    BYTE(v->plane_width_shift, 7);
    BYTE(v->plane_height_bitmask, 0x7f);
    cc_bool *flags[] = {
        &v->extended_vram_enabled,    &v->display_enabled,           &v->v_int_enabled,
        &v->h_int_enabled,            &v->h40_enabled,               &v->v30_enabled,
        &v->mega_drive_mode_enabled,  &v->shadow_highlight_enabled,  &v->double_resolution_enabled,
        &v->sprite_tile_index_rebase, &v->plane_a_tile_index_rebase, &v->plane_b_tile_index_rebase,
        &v->currently_in_vblank,      &v->allow_sprite_masking,      &v->debug.hide_layers,
        &v->sprite_row_cache.needs_updating,
    };
    EACH(i, flags) FLAG(*flags[i]);
    BYTE(v->background_colour, 0x3f);
    BYTE(v->h_int_interval, 255);
    BYTE(v->hscroll_mask, 255);
    BYTE(v->vscroll_mode, VDP_VSCROLL_MODE_2CELL);
    BYTE(v->debug.selected_register, 15);
    BYTE(v->debug.forced_layer, 3);
    EACH(i, v->cram) WORD(v->cram[i], 0xeee);
    EACH(i, v->vsram) WORD(v->vsram[i], 0xffff);
    EACH(i, v->vsram_cache) WORD(v->vsram_cache[i], 0xffff);
    EACH(i, v->previous_data_writes) WORD(v->previous_data_writes[i], 0xffff);
    bulk(s, v->sprite_table_cache, sizeof v->sprite_table_cache);
    // What the VDP still has to do: writes in its FIFO, then a DMA.
#ifdef VDP_TIMING
    BYTE(v->timing.writes, VDP_FIFO_MAX_WRITES);
    BYTE(v->timing.double_writes, 255);
    LONG(v->timing.write_progress, 0xffff);
    BYTE(v->timing.dma_mode, VDP_DMA_MODE_COPY);
    LONG(v->timing.dma_slots, VDP_MAX_DMA_SLOTS);
    LONG(v->timing.dma_progress, ~0u);
#else
    uint8_t none[11] = {0};
    bulk(s, none, sizeof none);
    LONG(console.state.vdp_dma_transfer_countdown, ~0u);
#endif

    // The palette follows from colour RAM, except that a colour stays black
    // until the game first writes it. A written highlight is never black.
    uint32_t written[2] = {0, 0};
    for (unsigned i = 0; i < 64; ++i)
        written[i / 32] |= (uint32_t)(palette[128 + i] != BLACK) << i % 32;
    LONG(written[0], ~0u);
    LONG(written[1], ~0u);
    if (s->mode == LOAD)
        for (unsigned i = 0; i < 64; ++i) {
            unsigned colour = v->cram[i];
            if (!(written[i / 32] >> i % 32 & 1)) palette[i] = palette[64 + i] = palette[128 + i] = BLACK;
            else {
                colour_updated(NULL, i, colour | (colour & 0x888) >> 3);
                colour_updated(NULL, 64 + i, colour >> 1);
                colour_updated(NULL, 128 + i, 0x888 + (colour >> 1));
            }
        }
}

// Which sprites are on each row. The core renews this only when a game
// writes to the sprite table, so it cannot be worked out again.
static void sprite_state(Stream *s) {
    VDP_State *v = &console.vdp.state;
    EACH(y, v->sprite_row_cache.rows) {
        VDP_SpriteRowCacheRow *row = &v->sprite_row_cache.rows[y];
        unsigned total = number(s, row->total, 1, VDP_MAX_SCANLINE_WIDTH_IN_TILE_PAIRS);
        if (s->mode == LOAD) row->total = total;
        for (unsigned i = 0; i < total; ++i) {
            BYTE(row->sprites[i].table_index, 127);
            BYTE(row->sprites[i].y_in_sprite, 63);
            BYTE(row->sprites[i].width, 4);
            BYTE(row->sprites[i].height, 4);
        }
    }
}

// Pixels as 0BGR words. A game that changes the display size leaves old
// pixels beside the new ones, and a later change can show them again.
// Without `whole`, only pixels outside the current display are kept. A picture
// with other margins than the page wants is loaded as it was, then moved.
static void picture_state(Stream *s, unsigned whole) {
    whole = number(s, whole, 2, 1);
    unsigned m = number(s, margin, 2, MARGIN), columns = STANDARD + m * 2;
    unsigned w = number(s, width, 2, columns), h = number(s, height, 2, ROWS);
    unsigned rows = number(s, drawn, 2, ROWS);
    unsigned wanted = margin;
    if ((m && m != MARGIN) || w < 256 + m * 2 || (w - m * 2) % 64 || h < 224 || h % 16 ||
        (s->mode == CHECK && !whole)) s->ok = 0;
    if (s->mode == LOAD) {
        width = w, height = h, drawn = rows, margin = m, stride = columns;
        for (unsigned i = rows * stride; i < stride * ROWS; ++i) pixels[i] = BLACK;
    }
    for (unsigned y = 0; y < rows; ++y) {
        unsigned from = whole || y >= h ? 0 : w;
        uint8_t *p = take(s, (columns - from) * 2);
        if (!p) break;
        for (unsigned x = from; x < columns; ++x, p += 2) {
            uint32_t *pixel = &pixels[y * columns + x];
            if (s->mode == SAVE) {
                p[0] = (*pixel & 15) | (*pixel >> 4 & 0xf0);
                p[1] = *pixel >> 16 & 15;
            } else if (p[1] > 15) s->ok = 0;
            else if (s->mode == LOAD) *pixel = rgba(p[1] << 8 | p[0]);
        }
    }
    widen(wanted);
}

// Where the chip is in its conversation with the console. What it stores is
// in cartridge RAM.
static void eeprom_state(Stream *s) {
#ifdef CLOWNMDEMU_EEPROM
    EEPROM_State *e = &console.state.eeprom;
    FLAG(e->scl);
    FLAG(e->sda);
    FLAG(e->output);
    BYTE(e->phase, EEPROM_PHASE_READ);
    BYTE(e->clocks, 9);
    BYTE(e->shift, 255);
    WORD(e->address, 2047);
    WORD(e->page_filled, 0xffff);
    bulk(s, e->page, sizeof e->page);
#else
    (void)s;
#endif
}

// A mouse may be half-way through a report. Whether it is there at all is
// decided anew by run_frame().
static void mouse_state(Stream *s) {
    for (unsigned i = 0; i < 2; ++i) {
#ifdef CLOWNMDEMU_MOUSE
        Mouse *mouse = &console.controller_manager.state.mice[i];
        FLAG(mouse->connected);
        Mouse_Movement *both[] = {&mouse->current, &mouse->report};
        EACH(n, both) {
            WORD(both[n]->x, 0xffff);
            WORD(both[n]->y, 0xffff);
            BYTE(both[n]->buttons, 15);
        }
        BYTE(mouse->nybble, 10);
        BYTE(mouse->countdown, 255);
        FLAG(mouse->th_bit);
        FLAG(mouse->tr_bit);
        FLAG(mouse->tl_bit);
#else
        uint8_t none[16] = {0};
        bulk(s, none, sizeof none);
#endif
    }
}

// All that only a disc can reach. It comes before everything of varying
// length, so that the rewind history can compare it word by word.
static void mega_cd_state(Stream *s) {
    ClownMDEmu_State *g = &console.state;
    CDC_State *c = &console.mega_cd.cdc;
    CDDA_State *a = &console.mega_cd.cdda.state;
    PCM_State *p = &console.mega_cd.pcm.state;
    unsigned from = (unsigned)(s->end - s->at);
    // What a disc saves is in the place of cartridge RAM.
    bulk(s, g->external_ram.buffer, BACKUP);
    bulk(s, g->mega_cd.prg_ram.buffer, sizeof g->mega_cd.prg_ram.buffer);
    bulk(s, g->mega_cd.word_ram.buffer, sizeof g->mega_cd.word_ram.buffer);
    bulk(s, p->wave_ram, sizeof p->wave_ram);
    bulk(s, c->buffered_sectors, sizeof c->buffered_sectors);
    m68k_state(s, &console.mega_cd.m68k);

    FLAG(g->mega_cd.m68k.bus_requested);
    FLAG(g->mega_cd.m68k.reset_held);
    BYTE(g->mega_cd.prg_ram.bank, 3);
    BYTE(g->mega_cd.prg_ram.write_protect, 255);
    FLAG(g->mega_cd.word_ram.in_1m_mode);
    FLAG(g->mega_cd.word_ram.dmna);
    FLAG(g->mega_cd.word_ram.ret);
    WORD(g->mega_cd.communication.flag, 0xffff);
    EACH(i, g->mega_cd.communication.command) WORD(g->mega_cd.communication.command[i], 0xffff);
    EACH(i, g->mega_cd.communication.status) WORD(g->mega_cd.communication.status[i], 0xffff);
    EACH(i, g->mega_cd.irq.enabled) FLAG(g->mega_cd.irq.enabled[i]);
    FLAG(g->mega_cd.irq.irq1_pending);
    // It counts to a number of samples of the PCM chip, and never further.
    uint32_t goal = number(s, g->mega_cd.irq.irq3_countdown_master, 4, 0xfffff);
    if (goal % (CLOWNMDEMU_MCD_M68K_CLOCK_DIVIDER * CLOWNMDEMU_PCM_SAMPLE_RATE_DIVIDER)) s->ok = 0;
    LONG(g->mega_cd.irq.irq3_countdown, goal);
    if (s->mode == LOAD) g->mega_cd.irq.irq3_countdown_master = goal;
    FLAG(g->mega_cd.rotation.large_stamp_map);
    FLAG(g->mega_cd.rotation.large_stamp);
    FLAG(g->mega_cd.rotation.repeating_stamp_map);
    WORD(g->mega_cd.rotation.stamp_map_address, 0xffff);
    WORD(g->mega_cd.rotation.image_buffer_address, 0xffff);
    WORD(g->mega_cd.rotation.image_buffer_width, 0xffff);
    BYTE(g->mega_cd.rotation.image_buffer_height, 255);
    BYTE(g->mega_cd.rotation.image_buffer_height_in_tiles, 255);
    BYTE(g->mega_cd.rotation.image_buffer_x_offset, 7);
    BYTE(g->mega_cd.rotation.image_buffer_y_offset, 7);
    WORD(g->mega_cd.hblank_address, 0xffff);
    WORD(g->mega_cd.stop_watch, 0xffff);
    WORD(g->mega_cd.delayed_dma_word, 0xffff);
    LONG(g->sync.mcd_m68k.cycles_available, 0xffff);

    LONG(c->current_sector, ~0u);
    LONG(c->sectors_remaining, ~0u);
    WORD(c->host_data_word_index, CC_COUNT_OF(c->buffered_sectors[0]));
    WORD(c->dma_address, 0xffff);
    BYTE(c->host_data_buffered_sector_index, CC_COUNT_OF(c->buffered_sectors) - 1);
    BYTE(c->buffered_sectors_read_index, CC_COUNT_OF(c->buffered_sectors) - 1);
    BYTE(c->buffered_sectors_write_index, CC_COUNT_OF(c->buffered_sectors) - 1);
    BYTE(c->buffered_sectors_total, CC_COUNT_OF(c->buffered_sectors));
    BYTE(c->device_destination, 7);
    BYTE(c->hack_counter, 5);
    FLAG(c->host_data_target_sub_cpu);
    FLAG(c->cdc_reading);
    FLAG(c->host_data_bound);

    WORD(a->volume, 0xffff);
    WORD(a->master_volume, 0xffff);
    WORD(a->target_volume, 0xffff);
    WORD(a->fade_step, 0xffff);
    WORD(a->fade_remaining, 0xffff);
    FLAG(a->subtract_fade_step);
    FLAG(a->playing);
    FLAG(a->paused);

    EACH(i, p->channels) {
        PCM_ChannelState *channel = &p->channels[i];
        FLAG(channel->disabled);
        BYTE(channel->volume, 255);
        BYTE(channel->panning[0], 15);
        BYTE(channel->panning[1], 15);
        WORD(channel->frequency, 0xffff);
        WORD(channel->loop_address, 0xffff);
        BYTE(channel->start_address, 255);
        LONG(channel->address, 0x7ffffff);
    }
    FLAG(p->sounding);
    BYTE(p->current_wave_bank, 15);
    BYTE(p->current_channel, 7);
    EACH(i, g->low_pass_filters.pcm) {
        LowPassFilter_SecondOrder_State *filter = &g->low_pass_filters.pcm[i];
        for (unsigned n = 0; n < 2; ++n) {
            WORD(filter->previous_samples[n], 0xffff);
            WORD(filter->previous_outputs[n], 0xffff);
        }
    }

    // ClownMDEmu_SaveState leaves the state of the drive out. The rest of it
    // comes from the table of contents.
    BYTE(console.mega_cd.cdd.status, 255);
    FLAG(console.mega_cd.cdd.loaded);
    LONG(drive.data, ~0u);
    LONG(drive.audio, LAST_SECTOR);
    WORD(drive.frame, SECTOR / 4 - 1);
    BYTE(drive.track, toc.total);
    BYTE(drive.mode, CLOWNMDEMU_CDDA_PLAY_REPEAT);
    LONG(clock_fraction, 59999);
    int *last[] = {&chip_last[0], &chip_last[1], &music_last[0], &music_last[1]};
    EACH(i, last) {
        int16_t sample = *last[i];
        WORD(sample, 0xffff);
        *last[i] = sample;
    }
    while ((from - (unsigned)(s->end - s->at)) & 3) number(s, 0, 1, 0);
    if (s->mode == LOAD) missing = -1;
}

static void console_state(Stream *s, unsigned whole) {
    ClownMDEmu_State *g = &console.state;
    bulk(s, g->m68k.ram, sizeof g->m68k.ram);
    bulk(s, console.vdp.state.vram, sizeof console.vdp.state.vram);
    bulk(s, g->z80.ram, sizeof g->z80.ram);
    bulk(s, g->external_ram.buffer, g->external_ram.size);
    if (toc.total) mega_cd_state(s);
    cpu_state(s);
    bus_state(s);
    eeprom_state(s);
    mouse_state(s);
    sound_state(s);
    video_state(s);
    sprite_state(s);
    picture_state(s, whole);
    // Padding up to a whole number of words.
    while ((s->end - s->at) & 3) number(s, 0, 1, 0);
}

// MurmurHash3 x86_32, seeded with the length.
static uint32_t checksum(const uint8_t *p, unsigned bytes) {
    uint32_t h = bytes;
    for (unsigned i = 0; i < bytes; i += 4) {
        uint32_t k;
        memcpy(&k, p + i, 4);
        k *= 0xcc9e2d51u;
        h ^= (k << 15 | k >> 17) * 0x1b873593u;
        h = (h << 13 | h >> 19) * 5 + 0xe6546b64u;
    }
    h = (h ^ h >> 16) * 0x85ebca6bu;
    h = (h ^ h >> 13) * 0xc2b2ae35u;
    return h ^ h >> 16;
}

// Twenty bytes that name the cartridge, written by the page after load_rom.
uint8_t *cartridge_identity(void) { return cartridge_id; }

// States pass through state_buffer. Returns the length.
unsigned save_state(void) {
    if (!loaded) return 0;
    Stream stream = {exchange + STATE_HEADER, exchange + STATE_HEADER + (sizeof exchange - STATE_HEADER) / 4 * 4, SAVE, 1};
    console_state(&stream, 1);
    unsigned length = stream.at - exchange;
    Stream header = {exchange, exchange + 16, SAVE, 1}, *s = &header;
    memcpy(exchange + 16, cartridge_id, sizeof cartridge_id);
    memcpy(exchange, "GENC", 4);
    s->at += 4;
    number(s, STATE_VERSION, 2, 0);
    number(s, loaded, 2, 0);
    number(s, length, 4, 0);
    number(s, checksum(exchange + 16, length - 16), 4, 0);
    return length;
}

// Returns 1, or why nothing was changed: 0 no game is loaded, -1 not a state
// or damaged, -2 another version, -3 another cartridge, -4 another region.
int load_state(unsigned length) {
    if (!loaded) return 0;
    if (length < STATE_HEADER || length > sizeof exchange || length % 4 || memcmp(exchange, "GENC", 4)) return -1;
    Stream header = {exchange + 4, exchange + 16, CHECK, 1};
    unsigned version = number(&header, 0, 2, ~0u), region = number(&header, 0, 2, ~0u);
    if (version != STATE_VERSION && (toc.total || version != OLDEST_CARTRIDGE_STATE)) return -2;
    if (number(&header, 0, 4, ~0u) != length ||
        number(&header, 0, 4, ~0u) != checksum(exchange + 16, length - 16)) return -1;
    if (memcmp(exchange + 16, cartridge_id, sizeof cartridge_id)) return -3;
    if (region != (unsigned)loaded) return -4;
    for (int mode = CHECK; mode <= LOAD; ++mode) {
        Stream s = {exchange + STATE_HEADER, exchange + length, mode, 1};
        console_state(&s, 1);
        if (!s.ok || s.at != s.end) return -1;
    }
    torn = 1; // Nothing has been drawn since, so a snapshot needs all of it.
    return 1;
}

// Rewind history. The newest snapshot stays here in full. The page keeps the
// older ones, each as its difference from the next. Snapshots never leave
// the module whole, so they need neither a header nor checking.
static uint32_t *snapshot_at(unsigned i) { return toc.total ? disc->snapshots[i] : snapshots[i]; }
static unsigned snapshot_words(void) { return (SNAPSHOT + (toc.total ? DISC_STATE : 0)) / 4; }

// A disc has room of its own for them, so they cannot be compared with those
// of a cartridge.
static void forget_snapshots(void) {
    words[0] = words[1] = 0;
    memset(snapshots, 0, sizeof snapshots);
}

// Whether the last frame left pixels of an earlier one on the display.
int frame_torn(void) { return torn; }

// Takes a snapshot. Leaves in state_buffer what turns it into the one before:
// that one's size, then runs of changed words, each after a word that holds
// the number of equal words to skip (18 bits) and of changed ones (14 bits).
// Returns the length in bytes.
unsigned snapshot(void) {
    if (!loaded) return 0;
    const uint32_t *old = snapshot_at(newest);
    unsigned old_words = words[newest];
    newest ^= 1;
    uint32_t *now = snapshot_at(newest), *out = (uint32_t *)exchange;
    Stream s = {(uint8_t *)now, (uint8_t *)(now + snapshot_words()), SAVE, 1};
    console_state(&s, torn);
    unsigned size = (s.at - (uint8_t *)now) / 4;
    // Words past the end are always 0.
    for (unsigned i = size; i < words[newest]; ++i) now[i] = 0;
    words[newest] = size;
    unsigned end = size > old_words ? size : old_words, n = 0, i = 0;
    out[n++] = old_words;
    while (i < end) {
        unsigned from = i;
        while (i + 1 < end && !((now[i] ^ old[i]) | (now[i + 1] ^ old[i + 1]))) i += 2;
        if (i < end && now[i] == old[i]) ++i;
        if (i == end) break;
        // Only a disc has so much that stays the same.
        for (; i - from > 0x3ffff; from += 0x3ffff) out[n++] = 0x3ffff;
        unsigned start = i, head = n++;
        while (i < end && i - start < 0x3fff && now[i] != old[i]) {
            out[n++] = now[i] ^ old[i];
            ++i;
        }
        out[head] = (start - from) | (i - start) << 18;
    }
    return n * 4;
}

// Takes such a difference from state_buffer. Returns 0 if it is malformed.
int step_back(unsigned length) {
    const uint32_t *in = (const uint32_t *)exchange;
    uint32_t *now = snapshot_at(newest);
    unsigned n = length / 4, at = 0;
    if (!n || length > sizeof exchange || in[0] > snapshot_words()) return 0;
    for (unsigned i = 1; i < n;) {
        unsigned count = in[i] >> 18;
        at += in[i++] & 0x3ffff;
        if (count > n - i || at + count > snapshot_words()) return 0;
        while (count--) now[at++] ^= in[i++];
    }
    words[newest] = in[0];
    return 1;
}

// Puts the console where the newest snapshot was taken. The display itself
// is only right after the next frame.
int recall(void) {
    if (!loaded || !words[newest]) return 0;
    uint8_t *from = (uint8_t *)snapshot_at(newest);
    Stream s = {from, from + words[newest] * 4, LOAD, 1};
    console_state(&s, 0);
    return s.ok;
}
