"""Differential fuzz of the renderer: vdp.c of the oracle against the one that ships.

Random frames with crowded lines, masking sprites, shadow and highlight, window
splits, every scroll mode, double resolution, 128 KiB VRAM, the debug register
and registers that change between and within lines run on both, with and
without widescreen. Any difference in a pixel index, a callback's arguments or
the VDP's state fails.

    fuzz.py [frames] [seed]
    fuzz.py --trial A.patch [--trial B.patch]    with patches that are not enabled yet
    fuzz.py --self-test    other hosts have to pass, deliberate mistakes have to fail
"""

import argparse
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from build import COMPAT, PATCHES, prepared_core  # noqa: E402

# Both renderers are linked into one program, so what they define needs two names.
GLOBALS = ('Constant_Initialise', 'Initialise', 'BeginScanline', 'EndScanline', 'ReadData', 'ReadControl', 'WriteData',
           'WriteControl', 'WriteDebugData', 'WriteDebugControl', 'ReadVRAMWord', 'DecomposeTileMetadata',
           'GetCachedSprite', 'Is68kWaiting', 'GetCyclesOf68kWait', 'DoCycles')
# The integer widths of wasm32, as the native oracle has them.
FLAGS = ('cc', '-O2', '-DNDEBUG', '-w', '-include', ROOT / 'lab/host.h')

# What a host with other integers does. The second is how memcpy fills an
# integer where the highest byte comes first.
HOSTS = {
    'groups of four pixels': [('typedef VDP_PIXEL_GROUP PixelGroup;', 'typedef unsigned int PixelGroup;')],
    'big-endian': [
        ('memcpy(&group, pixels, sizeof(group));',
         'cc_u8f i; for (group = 0, i = 0; i < sizeof(group); ++i) group = (group << 8) | pixels[i];'),
        ('memcpy(pixels, &group, sizeof(group));',
         'cc_u8f i; for (i = 0; i < sizeof(group); ++i) pixels[i] = (cc_u8l)(group >> ((sizeof(group) - 1 - i) * 8));'),
        ('memcpy(&lowest_byte_is_first, &one, 1);', 'lowest_byte_is_first = 0;'),
    ],
}
HOSTS['big-endian, groups of four'] = HOSTS['groups of four pixels'] + HOSTS['big-endian']
# Each breaks one thing that patches of the renderer have to keep.
MISTAKES = {
    'an empty tile with priority leaves the shadow': [('else if ((metapixel_high_bits & 0x40) != 0)', 'else if (0)')],
    'priority of what is below is ignored': [(' & ~((old_pixels & ~new_pixels) >> 2)', '')],
    'planes ignore the forced layer': [('if (layer_forced)', 'if (0)')],
    'the merge ignores the forced layer': [('if (state->debug.forced_layer == 0)\n				Merge', 'if (1)\n				Merge')],
    '128 KiB of VRAM read like 64': [('if (state->extended_vram_enabled)\n	{\n		cc_u8f i;', 'if (0)\n	{\n		cc_u8f i;')],
    'no shadow where there is no sprite': [(' | ((~planes & ALL_PIXELS(0x80)) >> 1)', '')],
    'a sprite pixel more than the limit': [('pixel_limit = sprite_limit * 16;', 'pixel_limit = sprite_limit * 16 + 1;')],
    'later sprites are on top': [('if ((*metapixels_pointer & 0xF) == 0)', 'if (1)')],
    'a forced sprite layer lacks transparent pixels': [('*metapixels_pointer = metapixel_high_bits | palette_line_index;',
                                                        'if (palette_line_index != 0) *metapixels_pointer = metapixel_high_bits | palette_line_index;')],
    'sprites of the line before stay': [('memset(sprite_metapixels_buffer, 0, sizeof(sprite_metapixels_buffer));', '')],
    'masking is not reset on an empty line': [('if (!vdp->configuration.sprites_disabled)', 'if (!vdp->configuration.sprites_disabled && state->sprite_row_cache.rows[scanline].total != 0)')],
}


def run(old, new, frames, seed, quiet=False):
    with TemporaryDirectory() as tmp:
        for core, prefix in ((old, 'Old'), (new, 'New')):
            names = [f'-DVDP_{name}={prefix}_VDP_{name}' for name in GLOBALS]
            subprocess.run([*FLAGS, *names, f'-I{core}', '-c', core / 'source/vdp.c', '-o', f'{tmp}/{prefix}.o'], check=True)
        subprocess.run([*FLAGS, f'-I{old}', ROOT / 'checks/vdp/fuzz.c', f'{tmp}/Old.o', f'{tmp}/New.o', '-o', f'{tmp}/fuzz'], check=True)
        result = subprocess.run([f'{tmp}/fuzz', str(frames), str(seed)], capture_output=quiet, text=True)
    return result.returncode, result.stdout


def self_test(old, new, frames, seed):
    source = new / 'source/vdp.c'
    text = source.read_text()
    failed = 0
    for changes, expected in ((HOSTS, 0), (MISTAKES, 1)):
        for name, edits in changes.items():
            changed = text
            for before, after in edits:
                if changed.count(before) != 1:
                    raise SystemExit(f'{name}: vdp.c no longer has this once, so mend checks/vdp/fuzz.py:\n{before}')
                changed = changed.replace(before, after)
            source.write_text(changed)
            status, said = run(old, new, frames, seed, quiet=True)
            # A mistake has to be found as a difference, not as a crash.
            good = status == expected and said.startswith('DIFFER' if expected else 'ok')
            failed += not good
            print(f'{"ok  " if good else "FAIL"} {name}: {said.splitlines()[0] if said else f"exit {status}"}')
    source.write_text(text)
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('frames', nargs='?', type=int, default=4000)
    parser.add_argument('seed', nargs='?', type=int, default=1)
    parser.add_argument('--trial', type=Path, action='append', default=[], metavar='PATCH')
    parser.add_argument('--self-test', action='store_true')
    options = parser.parse_args()
    trials = [path.resolve(strict=True) for path in options.trial]
    with prepared_core(COMPAT) as old, prepared_core((*COMPAT, *PATCHES, *trials)) as new:
        if (old / 'source/vdp.h').read_bytes() != (new / 'source/vdp.h').read_bytes():
            raise SystemExit('A patch in PATCHES changes vdp.h, so the two states may not be laid out alike. '
                             'Teach checks/vdp/fuzz.c to compare them field by field.')
        if options.self_test:
            sys.exit(1 if self_test(old, new, options.frames, options.seed) else 0)
        sys.exit(run(old, new, options.frames, options.seed)[0])


if __name__ == '__main__':
    main()
