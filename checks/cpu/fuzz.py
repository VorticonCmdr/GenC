"""Differential fuzz of the CPU interpreters: the sources of the oracle against those that ship.

Random programs with odd stacks, odd vectors, interrupts and resets run on
both. Any difference in registers, memory, cycle counts or the order of bus
accesses fails. The shipping 68000 has a random part of its memory without
callbacks, the shipping Z80 its RAM.

    fuzz.py [runs] [seed]      both CPUs, the Z80 with a tenth of the runs
    --cpu z80                  only that one
    --core DIR                 the core in DIR instead of the shipping one
"""

import argparse
from contextlib import nullcontext
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from build import COMPAT, prepared_core  # noqa: E402

# Both interpreters are linked into one program, so their globals need two names.
CPUS = {
    'm68000': ('libraries/clown68000/source/interpreter/unity.c', 'fuzz.c',
               {'Clown68000_Reset': 'Reset', 'Clown68000_DoCycles': 'DoCycles',
                'Clown68000_DoCyclesDirect': 'DoCyclesDirect',
                'Clown68000_Interrupt': 'Interrupt', 'Clown68000_SetErrorCallback': 'SEC',
                'DecodeOpcode': 'DecodeOpcode'}),
    'z80': ('libraries/clownz80/unity.c', 'fuzz-z80.c',
            {**{f'ClownZ80_{name}': name for name in ('Constant_Initialise', 'State_Initialise', 'Reset', 'Interrupt',
                                                      'DoInstruction', 'DecodeInstructionMetadata')}}),
}


def fuzz(cpu, old, new, tmp, runs, seed):
    unity, program, names = CPUS[cpu]
    # The widths the core has on wasm32, as the other CPU runners use.
    flags = ['cc', '-O2', '-DNDEBUG', '-w', '-include', ROOT / 'checks/cpu/wasm-types.h']
    for core, prefix in ((old, 'Old'), (new, 'New')):
        renames = [f'-D{name}={prefix}_{short}' for name, short in names.items()]
        subprocess.run([*flags, *renames, f'-I{core}', '-c', core / unity, '-o', f'{tmp}/{prefix}.o'], check=True)
    subprocess.run([*flags, f'-I{new}', ROOT / 'checks/cpu' / program, f'{tmp}/Old.o', f'{tmp}/New.o',
                    '-o', f'{tmp}/fuzz'], check=True)
    print(cpu, end=' ', flush=True)
    return subprocess.run([f'{tmp}/fuzz', str(runs), str(seed)]).returncode == 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('runs', nargs='?', type=int, default=200000)
    parser.add_argument('seed', nargs='?', type=int, default=1)
    parser.add_argument('--cpu', choices=CPUS)
    parser.add_argument('--core', type=Path)
    options = parser.parse_args()
    with TemporaryDirectory() as tmp, prepared_core(COMPAT) as old, \
            (nullcontext(options.core.resolve()) if options.core else prepared_core()) as new:
        results = [fuzz(cpu, old, new, tmp, options.runs if cpu == 'm68000' else options.runs // 10, options.seed)
                   for cpu in CPUS if options.cpu in (None, cpu)]
    sys.exit(not all(results))


if __name__ == '__main__':
    main()
