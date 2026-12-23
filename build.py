"""Build the static site from sources. No ROM or package manager required."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
VENDOR = ROOT / 'vendor/clownmdemu'
SITE = ROOT / 'build/site'
M1 = ROOT / 'build/m1'
TRIAL = ROOT / 'build/trial'
LAB = ROOT / 'build/lab'
WITHOUT = ROOT / 'build/without'
# Applied in order to a temporary copy of the vendored core. First what changes
# behaviour on purpose. Each has a test that fails without it and an entry in
# lab/compat.js that says which cases it changes.
COMPAT = ('c01-split-rom', 'c02-eeprom',
          'c03-z80-instructions', 'c04-z80-interrupts', 'c05-z80-undocumented-flags', 'c06-sega-mouse',
          'c07-vdp-timing', 'c08-cdda-mute')
# Then what must not change it. `npm run m1:check` holds these to an oracle
# with only COMPAT applied.
PATCHES = ('0001-no-setjmp', '0002-direct-68000-memory', '0003-quiet-fm', '0004-direct-z80-ram', '0005-psg-runs',
           '0006-wait-loops', '0007-direct-move', '0020-tile-rows', '0021-sprite-merge')
EXPORTS = ('rom_buffer', 'rom_capacity', 'state_buffer', 'load_rom', 'is_pal', 'reset', 'run_frame',
           'framebuffer', 'frame_stride', 'frame_width', 'frame_height', 'frame_margin', 'set_widescreen', 'audio_buffer', 'wram',
           'battery_kind', 'battery_size', 'battery_buffer', 'cartridge_identity', 'save_state', 'load_state',
           'snapshot', 'step_back', 'recall', 'frame_torn',
           'insert_disc', 'load_disc', 'disc_slot', 'disc_has', 'disc_missing', 'disc_ahead', 'backup_valid')


def wasi_tools():
    sdk = Path(os.environ.get('WASI_SDK_PATH', ROOT / '.tools'))
    compiler = os.environ.get('WASI_CC') or (
        shutil.which('clang-21', path=str(sdk / 'bin')) or sdk / 'bin/clang'
    )
    sdk_sysroot = sdk / 'share/wasi-sysroot'
    sysroot = os.environ.get('WASI_SYSROOT') or (
        sdk_sysroot if sdk_sysroot.exists() else sdk / 'sysroot'
    )
    if not Path(compiler).is_file() or not Path(sysroot).is_dir():
        raise SystemExit('Set WASI_SDK_PATH or both WASI_CC and WASI_SYSROOT as described in README.md')
    return compiler, Path(sysroot)


@contextmanager
def prepared_core(patches=(*COMPAT, *PATCHES)):
    """Yield a temporary copy of the vendored core with `patches` applied.

    A name stands for patches/<name>.patch, a Path for a patch kept elsewhere.
    Pass COMPAT for the oracle's sources, an empty tuple for the pristine core.
    """
    with TemporaryDirectory() as tmp:
        core = Path(tmp) / 'clownmdemu'
        shutil.copytree(VENDOR, core)
        # Most of the core has CRLF line ends. Patches have LF.
        for path in [*core.rglob('*.c'), *core.rglob('*.h')]:
            path.write_bytes(path.read_bytes().replace(b'\r\n', b'\n'))
        for name in patches:
            path = name if isinstance(name, Path) else ROOT / f'patches/{name}.patch'
            subprocess.run(['patch', '-s', '-p1', '-i', path],
                           cwd=core, check=True)
        yield core


# Link-time optimisation and Wasm SIMD, see docs/m5.md. SIMD needs Chrome 91,
# Firefox 89 or Safari 16.4.
SHIPPED = ('-O2', '-flto', '-msimd128')
# The 68000 interpreter without patches/ unwinds with longjmp, which takes Wasm
# exception handling and a sysroot with libsetjmp. patches/0001 removes it.
UNPATCHED = ('-O2', '-mllvm', '-wasm-enable-sjlj')


def compile_wasm(core, source, output, exports=EXPORTS, flags=SHIPPED, units=('unity.c',), strip=True):
    compiler, sysroot = wasi_tools()
    # The C library is named in full. With -flto an SDK that also has a bitcode
    # build of it would link that one for `-lc`, and it leaves an import of
    # random_get in the module.
    subprocess.run([
        compiler, '--target=wasm32-wasi', f'--sysroot={sysroot}', '-DNDEBUG',
        *flags, f'-I{core}', f'-I{ROOT / "core"}', '-nostdlib',
        '-Wl,--no-entry', '-Wl,--strip-all' if strip else '-Wl,--strip-debug',
        *(f'-Wl,--export={name}' for name in exports),
        source, *(core / unit for unit in units), sysroot / 'lib/wasm32-wasi/libc.a',
        *(['-lsetjmp'] if '-wasm-enable-sjlj' in flags else []), '-o', output,
    ], check=True)


def imports(module):
    """What a Wasm module asks its host for, as `module.name`."""
    data, at = Path(module).read_bytes(), 8

    def number():
        nonlocal at
        value = shift = 0
        while True:
            byte = data[at]
            at += 1
            value |= (byte & 0x7f) << shift
            shift += 7
            if byte < 0x80:
                return value

    def name():
        nonlocal at
        length = number()
        at += length
        return data[at - length:at].decode()

    def limits():
        if number() & 1:
            number()
        number()

    found = []
    while at < len(data):
        section, size = data[at], (at := at + 1) and number()
        end = at + size
        if section == 2:
            for _ in range(number()):
                found.append(f'{name()}.{name()}')
                kind = data[at]
                at += 1
                if kind == 0:
                    number()
                elif kind == 1:
                    at += 1
                    limits()
                elif kind == 2:
                    limits()
                elif kind == 3:
                    at += 2
                else:
                    at += 1
                    number()
        at = end
    return found


def pointing_profiles(folder=ROOT / 'profiles'):
    """Read the catalog. Every profile needs a report in verified.json, under
    a hash of the whole profile, so none can change without being tested again."""
    catalog = json.loads((folder / 'catalog.json').read_text())
    reports = json.loads((folder / 'verified.json').read_text())
    for profile in catalog['profiles']:
        record = json.dumps(profile, sort_keys=True, separators=(',', ':'))
        key = hashlib.sha256(record.encode()).hexdigest()
        if not (folder.parent / reports.get(key, '-')).is_file():
            raise SystemExit(f'profiles/verified.json has no report for {profile["name"]}, {key}. See docs/m6.md')
    return catalog


def build(site=SITE):
    wasi_tools()
    # A `<` could end the script element that holds the profiles.
    profiles = json.dumps(pointing_profiles(), separators=(',', ':')).replace('<', '\\u003c')
    with prepared_core() as core:
        if site.exists():
            shutil.rmtree(site)
        shutil.copytree(ROOT / 'web', site)
        compile_wasm(core, ROOT / 'core/player.c', site / 'player.wasm')
        # The page gives the module nothing, so it must not ask for anything.
        if asked := imports(site / 'player.wasm'):
            raise SystemExit('player.wasm imports ' + ', '.join(asked))
    index = site / 'index.html'
    index.write_text(index.read_text().replace(
        '</head>', f'  <script id="profiles" type="application/json">{profiles}</script>\n  </head>', 1))
    notices = [
        'GenC is free software under the GNU Affero General Public License, version 3 or later.',
        os.environ.get('GENC_SOURCE', 'Source: see the repository this build came from.'),
        '', 'It includes ClownMDEmu, clown68000 and clownz80, copyright Clownacy, under the same licence.',
        'Fonts: Space Grotesk and IBM Plex Mono, SIL Open Font License 1.1. See the .license.txt files.',
        '', (ROOT / 'LICENSE').read_text(),
    ]
    (site / 'licenses.txt').write_text('\n'.join(notices))
    size = (site / 'player.wasm').stat().st_size
    print(f'{site.relative_to(ROOT)}/player.wasm  {size / 1024:.0f} KiB')


def compile_oracle(core, output):
    subprocess.run([
        os.environ.get('CC', 'cc'), '-O2', '-DNDEBUG',
        '-include', ROOT / 'lab/host.h', f'-I{core}', f'-I{ROOT / "core"}',
        ROOT / 'lab/probe.c', core / 'unity.c', '-lm', '-o', output,
    ], check=True)


def build_m1():
    """Build the oracles, the pristine core and a probe of what ships."""
    M1.mkdir(parents=True, exist_ok=True)
    probe = ROOT / 'lab/probe.c'
    with prepared_core(()) as core:
        compile_oracle(core, M1 / 'pristine')
    with prepared_core(COMPAT) as core:
        compile_oracle(core, M1 / 'reference')
        compile_wasm(core, probe, M1 / 'reference.wasm', (*EXPORTS, 'trace_frame'), UNPATCHED)
    with prepared_core() as core:
        compile_wasm(core, probe, M1 / 'probe.wasm', (*EXPORTS, 'trace_frame'))
    (M1 / 'compat.json').write_text(json.dumps(COMPAT) + '\n')
    print(f'{M1.relative_to(ROOT)}  pristine, reference, reference.wasm, probe.wasm')


def build_without(names):
    """Build what would ship without some patches, away from the site. Run a
    test on it with GENC_SITE=build/without."""
    WITHOUT.mkdir(parents=True, exist_ok=True)
    kept = tuple(name for name in COMPAT if name not in names)
    with prepared_core(kept) as core:
        compile_oracle(core, WITHOUT / 'reference')
    with prepared_core((*kept, *PATCHES)) as core:
        compile_wasm(core, ROOT / 'core/player.c', WITHOUT / 'player.wasm')
    (WITHOUT / 'compat.json').write_text(json.dumps(kept) + '\n')
    print(f'{WITHOUT.relative_to(ROOT)}  player.wasm, reference, both without {", ".join(names)}')


def build_trial(extra):
    """Build the shipped sources plus `extra` patch files, away from the site."""
    TRIAL.mkdir(parents=True, exist_ok=True)
    with prepared_core((*COMPAT, *PATCHES, *extra)) as core:
        compile_wasm(core, ROOT / 'core/player.c', TRIAL / 'player.wasm')
        compile_wasm(core, ROOT / 'lab/probe.c', TRIAL / 'probe.wasm', (*EXPORTS, 'trace_frame'))
    print(f'{TRIAL.relative_to(ROOT)}  player.wasm, probe.wasm')


# Measured by lab/bench.js and lab/profile.js, never shipped. Each entry is
# flags, LAB_ defines and whether the module keeps its function names.
SIMD = '-msimd128'
LTO = ('-flto',)
PARTS = {
    'no-fm': ('SKIP_FM',),
    'no-psg': ('SKIP_PSG',),
    'no-filter': ('SKIP_FILTER',),
    'no-mix': ('SKIP_MIX',),
    'no-video': ('SKIP_VIDEO',),
    'no-convert': ('SKIP_CONVERT',),
    'cpu-only': ('SKIP_FM', 'SKIP_PSG', 'SKIP_FILTER', 'SKIP_MIX', 'SKIP_VIDEO'),
}
# Other flags for the shipped sources. These get a probe for lab/check_lab.js.
FLAGS = {
    'o2': ('-O2',),
    'lto': ('-O2', *LTO),
    'simd': ('-O2', SIMD),
    'o3-lto-simd': ('-O3', *LTO, SIMD),
}
# Made from what ships, with lab/instrument.patch on top.
VARIANTS = {
    'named': (SHIPPED, (), True),
    'split': (('-O2', SIMD), (), True),  # one object a source file and no LTO, so no inlining across files
    'count': (SHIPPED, ('COUNT',), False),
    **{name: (flags, (), False) for name, flags in FLAGS.items()},
    **{name: (SHIPPED, defines, False) for name, defines in PARTS.items()},
}
# The oracle's sources, pristine plus COMPAT, with lab/instrument-m1.patch. The
# distance from `sjlj` to the site is what all of PATCHES and the flags gain.
SHIM = ('-O2', f'-I{ROOT / "lab/shim"}')  # setjmp returns 0, longjmp traps
SJLJ_LTO = ('-flto', '-Wl,-mllvm,-wasm-enable-sjlj,-mllvm,-exception-model=wasm')  # the linker does codegen
M1_VARIANTS = {
    'sjlj': (UNPATCHED, (), False),
    'sjlj-named': (UNPATCHED, (), True),
    'sjlj-split': (UNPATCHED, (), True),
    'sjlj-count': (UNPATCHED, ('COUNT',), False),
    'sjlj-o3': (('-O3', *UNPATCHED[1:]), (), False),
    'sjlj-lto': ((*UNPATCHED, *SJLJ_LTO), (), False),
    'sjlj-simd': ((*UNPATCHED, SIMD), (), False),
    **{f'sjlj-{name}': (UNPATCHED, defines, False) for name, defines in PARTS.items()},
    'shim': (SHIM, (), False),
    'shim-named': (SHIM, (), True),
    'shim-o3': (('-O3', *SHIM[1:]), (), False),
    'shim-lto': ((*SHIM, *LTO), (), False),
    'shim-simd': ((*SHIM, SIMD), (), False),
}
# The same with lab/outline.patch: setjmp stays, the instruction loop gets a function of its own.
OUTLINE_VARIANTS = {
    'outline': (UNPATCHED, (), False),
    'outline-named': (UNPATCHED, (), True),
    'outline-split': (UNPATCHED, (), True),
    'outline-lto': ((*UNPATCHED, *SJLJ_LTO), (), False),
}


def unity_units(core):
    return [line.split('"')[1] for line in (core / 'unity.c').read_text().splitlines() if line]


def apply_lab_patch(core, name):
    if subprocess.run(['patch', '-s', '-p1', '-i', ROOT / f'lab/{name}.patch'], cwd=core).returncode:
        raise SystemExit(f'lab/{name}.patch does not fit the sources any more. Its first lines say what to do.')


def compile_variants(core, variants):
    """Compile instrumented sources. Without a LAB_ define the hooks vanish."""
    units = unity_units(core)
    header = ('-include', ROOT / 'lab/instrument.h')
    for name, (flags, defines, names) in variants.items():
        compile_wasm(core, ROOT / 'lab/instrument.c', LAB / f'{name}.wasm',
                     (*EXPORTS, 'counters', 'opcodes') if 'COUNT' in defines else EXPORTS,
                     (*flags, *header, *(f'-DLAB_{define}=1' for define in defines)),
                     units if name.endswith('split') else ('unity.c',), not names)
        if variants is VARIANTS and name in FLAGS:
            compile_wasm(core, ROOT / 'lab/probe.c', LAB / f'{name}-probe.wasm', (*EXPORTS, 'trace_frame'), (*flags, *header))


def compile_native(core, output):
    """The oracle's program for macOS `sample`. The core has no inlining across
    files, the wrapper and its hashing none at all, so names stay apart."""
    native = [os.environ.get('CC', 'cc'), '-O2', '-DNDEBUG', '-include', ROOT / 'lab/instrument.h',
              '-include', ROOT / 'lab/host.h', f'-I{core}', f'-I{ROOT / "core"}']
    probe = core / 'probe.o'
    subprocess.run([*native, '-fno-inline', '-c', ROOT / 'lab/probe.c', '-o', probe], check=True)
    subprocess.run([*native, probe, *(core / unit for unit in unity_units(core)), '-lm', '-o', output], check=True)


def add_origins(core, flags=()):
    """Map every function to the source file it is written in, for lab/profile.js."""
    compiler, sysroot = wasi_tools()
    found = [tool for name in ('llvm-nm-21', 'llvm-nm') if (tool := Path(compiler).parent / name).exists()]
    if not found:
        raise SystemExit(f'No llvm-nm beside {compiler}')
    file_name = LAB / 'origins.json'
    origins = json.loads(file_name.read_text()) if file_name.exists() else {}
    with TemporaryDirectory() as tmp:
        for path in (ROOT / 'core/player.c', *(core / unit for unit in unity_units(core))):
            # Unoptimised, so that every static function is still there.
            subprocess.run([compiler, '--target=wasm32-wasi', f'--sysroot={sysroot}', *flags, '-O0', '-DNDEBUG',
                            '-include', ROOT / 'lab/instrument.h', f'-I{core}', f'-I{ROOT / "core"}',
                            '-c', path, '-o', f'{tmp}/unit.o'], check=True)
            symbols = subprocess.run([found[0], '--defined-only', f'{tmp}/unit.o'],
                                     check=True, capture_output=True, text=True).stdout
            file = path.relative_to(ROOT if path.is_relative_to(ROOT) else core).as_posix()
            for line in symbols.splitlines():
                _, kind, name = line.split()
                if kind in 'tT' and file not in origins.setdefault(name, []):
                    origins[name].append(file)
    file_name.write_text(json.dumps(origins, indent=1, sort_keys=True) + '\n')


def build_lab():
    """Build the variants that benchmarks and profiles compare with the site."""
    LAB.mkdir(parents=True, exist_ok=True)
    (LAB / 'origins.json').unlink(missing_ok=True)
    with prepared_core() as core:
        apply_lab_patch(core, 'instrument')
        compile_variants(core, VARIANTS)
        compile_native(core, LAB / 'native')
        add_origins(core)
    shipped = SITE / 'player.wasm'
    if not shipped.exists() or not (LAB / 'named.wasm').read_bytes().startswith(shipped.read_bytes()):
        raise SystemExit('build/lab/named.wasm is not build/site/player.wasm plus names. Run npm run m1:build. '
                         'If that does not help, a hook in lab/instrument.patch leaves code behind.')
    with prepared_core(COMPAT) as core:
        apply_lab_patch(core, 'instrument-m1')
        compile_variants(core, M1_VARIANTS)
        compile_native(core, LAB / 'sjlj-native')
        add_origins(core, UNPATCHED)
        apply_lab_patch(core, 'outline')
        compile_variants(core, OUTLINE_VARIANTS)
    if not (LAB / 'sjlj-named.wasm').read_bytes().startswith((LAB / 'sjlj.wasm').read_bytes()):
        raise SystemExit('build/lab/sjlj-named.wasm is not sjlj.wasm plus names')
    count = len(VARIANTS) + len(M1_VARIANTS) + len(OUTLINE_VARIANTS)
    print(f'{LAB.relative_to(ROOT)}  {count} modules, {len(FLAGS)} probes, native, sjlj-native, origins.json')


def compile_for_lab(name, patches, flags=SHIPPED):
    LAB.mkdir(parents=True, exist_ok=True)
    with prepared_core(patches) as core:
        for file, source, exports, strip in ((name, 'core/player.c', EXPORTS, True),
                                             (f'{name}-named', 'core/player.c', EXPORTS, False),
                                             (f'{name}-probe', 'lab/probe.c', (*EXPORTS, 'trace_frame'), True)):
            compile_wasm(core, ROOT / source, LAB / f'{file}.wasm', exports, flags, strip=strip)
        add_origins(core)
    print(f'{LAB.relative_to(ROOT)}  {name}.wasm, {name}-named.wasm, {name}-probe.wasm')


def build_lab_trials(paths):
    """Build one module a patch, each from the shipped sources plus that patch
    alone, so that lab/bench.js can take them in turn with the site."""
    for path in paths:
        if path.stem in (*VARIANTS, *M1_VARIANTS, *OUTLINE_VARIANTS, 'site', 'trial'):
            raise SystemExit(f'{path.stem} is the name of another lab build')
        compile_for_lab(path.stem, (*COMPAT, *PATCHES, path))


def build_lab_steps():
    """Build the way to what ships, one neutral patch at a time: `m4` is what
    shipped before M5, `to-0001` the same with today's flags, `to-0002` has one
    patch more, and the last is the site."""
    compile_for_lab('m4', (*COMPAT, PATCHES[0]), ('-O2',))
    for i, name in enumerate(PATCHES):
        compile_for_lab(f'to-{name[:4]}', (*COMPAT, *PATCHES[:i + 1]))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--m1', action='store_true', help='also build the oracle and the probe')
    parser.add_argument('--trial', type=Path, action='append', metavar='PATCH',
                        help='build into build/trial with a patch that is not enabled yet, '
                             'with --lab one module a patch into build/lab')
    parser.add_argument('--without', action='append', metavar='NAME', choices=COMPAT,
                        help='build into build/without what would ship without this COMPAT patch')
    parser.add_argument('--lab', action='store_true',
                        help='build the variants for lab/bench.js and lab/profile.js into build/lab')
    parser.add_argument('--steps', action='store_true',
                        help='with --lab, build one module for every step of PATCHES into build/lab')
    options = parser.parse_args()
    if options.lab and options.steps:
        build_lab_steps()
    elif options.lab and options.trial:
        build_lab_trials([path.resolve(strict=True) for path in options.trial])
    elif options.lab:
        build_lab()
    elif options.without:
        build_without(options.without)
    elif options.trial:
        build_trial([path.resolve(strict=True) for path in options.trial])
    else:
        build()
        if options.m1:
            build_m1()
