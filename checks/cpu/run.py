"""Run the CPU suites on the core and compare each test with the baseline.

    run.py                     gate: exit 1 if a test that passed now fails
    run.py --exact             also exit 1 if any test ends differently at all
    run.py --baseline          measure the core with only the COMPAT patches and rewrite baseline/
    run.py --core DIR          use the core in DIR instead of the shipping one
    run.py --groups            results by instruction group
    run.py --exceptions        results by 68000 exception
    run.py --show ADD.b 7 12   what differs in single tests (Z80: --show 'ed b0' 3)
"""

import argparse
from array import array
from collections import Counter, defaultdict
from contextlib import nullcontext
import difflib
import hashlib
import lzma
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
from build import COMPAT, prepared_core  # noqa: E402

CACHE = ROOT / '.cache/cpu'
BASELINE = HERE / 'baseline'
SOURCES = {'m68000': 'libraries/clown68000/source/interpreter/unity.c',
           'z80': 'libraries/clownz80/unity.c',
           'cases': 'libraries/clown68000/source/interpreter/unity.c',
           'z80-cases': 'libraries/clownz80/unity.c'}
SUITES = ('m68000', 'z80')
CASES = ('cases', 'z80-cases')
# Bits of Result.fail in runner.h.
CATEGORIES = {'regs': 1, 'pc': 2, 'flags': 4, 'ram': 8, 'cycles': 16, 'bus': 32, 'order': 64, 'xy': 128}
STATE = 1 | 2 | 4 | 8
# Bits of Result.frame in m68000.c.
FRAME = {'status word': 1, 'address': 2, 'opcode': 4, 'SR': 8, 'PC': 16, 'no frame at SSP': 32, 'memory elsewhere': 64}
VECTORS = {3: 'address error', 4: 'illegal', 5: 'divide by zero', 6: 'CHK', 7: 'TRAPV',
           8: 'privilege violation', 9: 'trace', 10: 'line A', 11: 'line F'}


def compile_program(name, core, out):
    # Clang, as for the Wasm build: with GCC some undefined opcodes reach
    # __builtin_unreachable() in the core.
    subprocess.run([os.environ.get('CC', 'cc'), '-std=c11', '-O2', '-DNDEBUG', '-Wall', '-Wextra', '-Wno-parentheses', '-Wno-missing-field-initializers',
                    '-include', HERE / 'wasm-types.h', f'-I{core}', HERE / f'{name}.c',
                    core / SOURCES[name], '-o', out], check=True)
    return out


def files(cpu):
    found = sorted((CACHE / cpu).glob('*'))
    if not found:
        raise SystemExit('No test data. Run checks/cpu/fetch.py first.')
    return found


def measure(cpu, core, tmp, only=None):
    """Result columns per file: fail, vector, frame, single, run_on."""
    packs = [path for path in files(cpu) if only is None or path.name in only]
    out = Path(tmp) / f'{cpu}.out'
    subprocess.run([compile_program(cpu, core, Path(tmp) / cpu), 'run', out, *packs], check=True)
    data = memoryview(out.read_bytes())
    results, at = {}, 0
    for path in packs:
        count = int.from_bytes(data[at:at + 4], 'little')
        at += 4
        columns = [bytes(data[at + count * i:at + count * (i + 1)]) for i in range(3)]
        at += count * 3
        for _ in range(2):
            columns.append(array('Q', bytes(data[at:at + count * 8])))
            at += count * 8
        results[path.name] = columns
    assert at == len(data)
    return results


def run_cases(name, core, tmp):
    program = compile_program(name, core, Path(tmp) / name)
    return subprocess.run([program], check=True, capture_output=True, text=True).stdout


def having(fails, mask):
    """How many tests have any of the bits in mask set."""
    return sum(n for value, n in Counter(fails).items() if value & mask)


def counts(fails):
    return [len(fails), len(fails) - having(fails, 255), len(fails) - having(fails, STATE),
            *(having(fails, bit) for bit in CATEGORIES.values())]


def digest(column):
    return hashlib.sha256(column.tobytes()).hexdigest()[:12] if any(column) else '-'


def verdicts(columns):
    """One number per test: category bits, then stack frame bits from bit 8."""
    return [fail | frame << 8 for fail, frame in zip(columns[0], columns[2])]


HEADER = ['file', 'tests', 'all right', 'state right', *CATEGORIES, 'single', 'run on']


def table(results):
    rows = [HEADER]
    for name, (fails, _, _, single, run_on) in results.items():
        rows.append([name, *map(str, counts(fails)), digest(single), digest(run_on)])
    return ''.join('\t'.join(row) + '\n' for row in rows)


def write_baseline(core, tmp):
    BASELINE.mkdir(exist_ok=True)
    for cpu in SUITES:
        results = measure(cpu, core, tmp)
        (BASELINE / f'{cpu}.tsv').write_text(table(results))
        # Per file in the order of the table: a byte per test with its CATEGORIES
        # bits, then a byte per test with its FRAME bits.
        failures = b''.join(columns[0] + columns[2] for columns in results.values())
        (BASELINE / f'{cpu}.failures.xz').write_bytes(lzma.compress(failures, preset=9 | lzma.PRESET_EXTREME))
        report(cpu, results)
    for name in CASES:
        (BASELINE / f'{name}.txt').write_text(run_cases(name, core, tmp))
    for path in sorted(BASELINE.iterdir()):
        print(f'{path.relative_to(ROOT)}  {path.stat().st_size / 1024:.0f} KiB')


def read_baseline(cpu):
    rows = [line.split('\t') for line in (BASELINE / f'{cpu}.tsv').read_text().splitlines()[1:]]
    failures = lzma.decompress((BASELINE / f'{cpu}.failures.xz').read_bytes())
    known, at = {}, 0
    for row in rows:
        tests = int(row[1])
        known[row[0]] = [failures[at:at + tests], None, failures[at + tests:at + tests * 2], row[-2], row[-1]]
        at += tests * 2
    assert at == len(failures)
    return known


def report(cpu, results):
    total = [sum(column) for column in zip(*(counts(columns[0]) for columns in results.values()))]
    tests, right, state, *failed = total
    print(f'{cpu}: {tests} tests, {right} right in every respect ({right / tests:.1%}), '
          f'{state} with the right final state ({state / tests:.1%})')
    print('  wrong: ' + ', '.join(f'{name} {n}' for name, n in zip(CATEGORIES, failed) if n))


def show(cpu, name, tests, tmp):
    result = subprocess.run([Path(tmp) / cpu, 'show', CACHE / cpu / name, *map(str, tests)],
                            check=True, capture_output=True, text=True)
    return result.stdout


def describe(cpu, title, found, tmp, limit=12):
    """found: file name to a list of (test, verdict bits)."""
    labels = {**CATEGORIES, **{f'frame {name}': bit << 8 for name, bit in FRAME.items()}}
    total = sum(map(len, found.values()))
    if not total:
        return
    print(f'{title}: {total} tests in {len(found)} {cpu} files')
    for name, tests in sorted(found.items(), key=lambda item: -len(item[1]))[:limit]:
        kinds = Counter(kind for _, bits in tests for kind, bit in labels.items() if bits & bit)
        kinds = ', '.join(f'{kind} {n}' for kind, n in kinds.most_common())
        example = tests[0][0]
        first = show(cpu, name, [example], tmp).splitlines()[0].split(', fail bits')[0]
        print(f'  {name}: {len(tests)} ({kinds}), first #{example}, {first}')
    if len(found) > limit:
        print(f'  and {len(found) - limit} more files')


def compare(cpu, core, tmp, results):
    """Print what changed since the baseline. Returns (regressions, other changes)."""
    known = read_baseline(cpu)
    if known.keys() != results.keys() or any(len(known[n][0]) != len(results[n][0]) for n in known):
        raise SystemExit(f'{cpu}: the baseline covers different tests, regenerate it')
    worse, better = defaultdict(list), defaultdict(list)
    changed = [name for name in results
               if (digest(results[name][3]), digest(results[name][4])) != tuple(known[name][3:])]
    for name in results:
        if known[name][0] == results[name][0] and known[name][2] == results[name][2]:
            continue
        old, new = verdicts(known[name]), verdicts(results[name])
        for i, (a, b) in enumerate(zip(old, new)):
            if b & ~a:
                worse[name].append((i, b & ~a))
            if a & ~b:
                better[name].append((i, a & ~b))
    describe(cpu, 'REGRESSION', worse, tmp)
    describe(cpu, 'improved', better, tmp)
    if changed:
        # The baseline holds one hash per file. Find the tests with the core it was made from.
        with prepared_core(COMPAT) as reference, TemporaryDirectory() as other:
            before = measure(cpu, reference, other, set(changed))
        for column, title in ((3, 'outcome changed'), (4, 'outcome of the longer run changed')):
            different = {name: [i for i, (a, b) in enumerate(zip(before[name][column], results[name][column])) if a != b]
                         for name in changed}
            different = {name: tests for name, tests in different.items() if tests}
            if not different:
                continue
            print(f'{title}: {sum(map(len, different.values()))} tests in {len(different)} {cpu} files: '
                  + ', '.join(f'{name} #{tests[0]}' for name, tests in list(different.items())[:8]))
    return sum(map(len, worse.values())), len(changed)


def compare_cases(name, text):
    known = (BASELINE / f'{name}.txt').read_text()
    if text == known:
        return 0, 0
    print(f'hand-written cases changed, {name}:')
    print('\n'.join(difflib.unified_diff(known.splitlines(), text.splitlines(), 'baseline', 'now', n=4, lineterm='')))

    judged = [[line for line in output.splitlines() if line.startswith('  manual:')] for output in (known, text)]
    lost = sum(a.endswith('agrees') and b.endswith('differs') for a, b in zip(*judged, strict=True))
    if lost:
        print(f'REGRESSION: {lost} hand-written cases no longer agree with the manual')
    return lost, 1


def z80_group(name):
    parts = name.split()
    prefix = ' '.join(parts[:-1]).replace(' __', '')
    if parts[0] == 'ed':
        op = int(parts[1], 16)
        if op >= 0xa0:
            return 'ED block, port' if op & 7 in (2, 3) else 'ED block, memory'
        return {0: 'ED IN', 1: 'ED OUT', 6: 'ED IM'}.get(op & 7, 'ED other')
    return prefix.upper() + ' prefix' if prefix else f'{int(name, 16) & 0xc0:02x} to {int(name, 16) | 0x3f:02x}'


def print_groups(cpu, results):
    groups = defaultdict(bytes)
    for name, columns in results.items():
        groups[name.split('.')[0] if cpu == 'm68000' else z80_group(name)] += columns[0]
    print(f'\n| {cpu} | tests | all right | state right | ' + ' | '.join(CATEGORIES) + ' |')
    print('|---|' + '---:|' * (len(CATEGORIES) + 3))
    for name, fails in groups.items():
        print(f'| {name} | ' + ' | '.join(map(str, counts(fails))) + ' |')


def print_exceptions(results):
    by_vector, frames = defaultdict(bytes), defaultdict(bytes)
    for name, (fails, vectors, frame, _, _) in results.items():
        for vector in set(vectors):
            chosen = [i for i, v in enumerate(vectors) if v == vector]
            title = 'none' if not vector else VECTORS.get(vector, 'TRAP')
            by_vector[title] += bytes(fails[i] for i in chosen)
            frames[title] += bytes(frame[i] for i in chosen)
    print('\n| exception | tests | all right | state right | ' + ' | '.join(CATEGORIES) + ' | frame fields that differ |')
    print('|---|' + '---:|' * (len(CATEGORIES) + 3) + '---|')
    for title, fails in by_vector.items():
        fields = ', '.join(f'{name} {having(frames[title], bit)}' for name, bit in FRAME.items() if having(frames[title], bit))
        print(f'| {title} | ' + ' | '.join(map(str, counts(fails))) + f' | {fields} |')
    only = sum(not fail & (STATE & ~CATEGORIES['ram']) and frame == FRAME['status word']
               for fail, frame in zip(by_vector['address error'], frames['address error']))
    print(f'\n{only} address errors have the right final state apart from the status word in the frame.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--exact', action='store_true')
    parser.add_argument('--baseline', action='store_true')
    parser.add_argument('--groups', action='store_true')
    parser.add_argument('--exceptions', action='store_true')
    parser.add_argument('--core', type=Path)
    parser.add_argument('--show', nargs='+', metavar=('FILE', 'TEST'))
    args = parser.parse_args()
    began = time.monotonic()
    if args.core:
        source = nullcontext(args.core.resolve())
    else:
        source = prepared_core(COMPAT) if args.baseline else prepared_core()
    with source as core, TemporaryDirectory() as tmp:
        if args.show:
            name, *tests = args.show
            cpu = next((cpu for cpu in SUITES if (CACHE / cpu / name).is_file()), None)
            if not cpu:
                raise SystemExit(f'No test file called {name}')
            compile_program(cpu, core, Path(tmp) / cpu)
            print(show(cpu, name, tests or [0], tmp), end='')
            return 0
        if args.baseline:
            write_baseline(core, tmp)
            return 0
        worse = changed = 0
        for cpu in SUITES:
            results = measure(cpu, core, tmp)
            report(cpu, results)
            if args.groups:
                print_groups(cpu, results)
            if args.exceptions and cpu == 'm68000':
                print_exceptions(results)
            found = compare(cpu, core, tmp, results)
            worse, changed = worse + found[0], changed + found[1]
        for name in CASES:
            found = compare_cases(name, run_cases(name, core, tmp))
            worse, changed = worse + found[0], changed + found[1]
    failed = worse or (args.exact and changed)
    print(f'{"FAILED" if failed else "ok"}: {worse} regressions, '
          f'{"some outcomes differ from" if changed else "every outcome identical to"} the baseline, '
          f'{time.monotonic() - began:.1f} s')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
