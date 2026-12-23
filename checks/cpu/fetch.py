"""Fetch the SingleStepTests 68000 and Z80 suites into .cache/cpu.

Everything is checked against manifest.tsv, which is written on the first
fetch. Running this again only re-checks the files that are already there.
"""

import hashlib
import json
from multiprocessing import Pool
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / '.cache/cpu'
MANIFEST = Path(__file__).with_name('manifest.tsv')
COMMITS = {
    'm68000': '64b253116a3de04aaac4346c43680960dc9b67e5',
    'z80': 'ebe1875d48f374bcfd4b505d8eb8ee751568b5f7',
}
MEMBER = {
    'm68000': re.compile(r'[^/]+/v1/([A-Za-z.]+(?:_LINE[AF])?)\.json\.bin'),
    'z80': re.compile(r'[^/]+/v1/((?:[0-9a-f]{2}|__)(?: (?:[0-9a-f]{2}|__))*)\.json'),
}
PAIRS = ('pc', 'sp', 'ix', 'iy', 'af_', 'bc_', 'de_', 'hl_', 'wz')
BYTES = ('a', 'f', 'b', 'c', 'd', 'e', 'h', 'l', 'i', 'r', 'im', 'iff1', 'iff2', 'q', 'p', 'ei')
STATE = struct.Struct('<9H16BB')


def pack_state(state):
    ram = state['ram']
    return (STATE.pack(*(state[k] for k in PAIRS), *(state[k] for k in BYTES), len(ram))
            + b''.join(struct.pack('<HB', *cell) for cell in ram))


def pack_z80(source):
    """JSON to the layout z80.c reads: count, then per test both states and bus use.

    Accesses are (kind, address, value) with kind r, w, i (port in) or o (port out).
    A memory read has no value on the bus in the cycle that requests it, so its
    value is stored as 0 and not compared.
    """
    tests = json.loads(source)
    out = [struct.pack('<I', len(tests))]
    for test in tests:
        accesses = []
        for address, value, pins in test['cycles']:
            if pins == 'r-m-':
                accesses.append((b'r', address, 0))
            elif pins == '-wm-':
                accesses.append((b'w', address, value))
            elif pins not in ('----', 'r--i', '-w-i'):
                raise ValueError(f'{test["name"]}: unknown pins {pins}')
        for address, value, way in test.get('ports', ()):
            accesses.append((b'i' if way == 'r' else b'o', address, value))
        out += [pack_state(test['initial']), pack_state(test['final']),
                struct.pack('<BB', len(test['cycles']), len(accesses)),
                *(struct.pack('<cHB', *access) for access in accesses)]
    return b''.join(out)


def convert(job):
    cpu, name, source = job
    packed = source if cpu == 'm68000' else pack_z80(source)
    (CACHE / f'{cpu}.part' / name).write_bytes(packed)
    return [cpu, name, str(len(source)), hashlib.sha256(source).hexdigest(),
            hashlib.sha256(packed).hexdigest()[:16]]


def members(cpu, archive):
    # Members are read, never extracted, so their paths cannot reach the disk.
    with tarfile.open(archive) as tar:
        for member in tar:
            match = MEMBER[cpu].fullmatch(member.name)
            if match and member.isfile():
                yield cpu, match[1], tar.extractfile(member).read()


def intact(cpu, rows):
    return bool(rows) and all(
        (CACHE / cpu / name).is_file()
        and hashlib.sha256((CACHE / cpu / name).read_bytes()).hexdigest()[:16] == packed
        for _, name, _, _, packed in rows)


def fetch(cpu, known):
    commit = COMMITS[cpu]
    archive = CACHE / f'{cpu}.tar.gz'
    part = CACHE / f'{cpu}.part'
    shutil.rmtree(part, ignore_errors=True)
    part.mkdir(parents=True)
    subprocess.run(['curl', '-fSL', '-A', 'curl', '--retry', '3', '-o', archive,
                    f'https://codeload.github.com/SingleStepTests/{cpu}/tar.gz/{commit}'],
                   check=True)
    print(f'{cpu}: {archive.stat().st_size / 1e6:.0f} MB downloaded')
    with Pool() as pool:
        rows = sorted(pool.imap_unordered(convert, members(cpu, archive), 8))
    if known and rows != known:
        changed = sorted({row[1] for row in rows + known if (row in rows) != (row in known)})
        raise SystemExit(f'{cpu}: does not match {MANIFEST.name}: {", ".join(changed[:10])}')
    shutil.rmtree(CACHE / cpu, ignore_errors=True)
    part.rename(CACHE / cpu)
    archive.unlink()
    return rows


def main():
    lines = MANIFEST.read_text().splitlines() if MANIFEST.exists() else []
    rows = [line.split('\t') for line in lines if not line.startswith('#')]
    result = []
    for cpu, commit in COMMITS.items():
        known = [row for row in rows if row[0] == cpu] if f'# {cpu}\t{commit}' in lines else []
        found = known if intact(cpu, known) else fetch(cpu, known)
        result += found
        print(f'{cpu}: {len(found)} files at {commit[:7]}, '
              f'{sum(int(row[2]) for row in found) / 1e6:.0f} MB of tests, verified')
    if result != rows:
        head = [f'# {cpu}\t{commit}' for cpu, commit in COMMITS.items()]
        head.append('# cpu\tfile\tsize\tsha256\tsha256 of the cached form, first 16 digits')
        MANIFEST.write_text('\n'.join(head + ['\t'.join(row) for row in result]) + '\n')
        print(f'wrote {MANIFEST.relative_to(ROOT)}')


if __name__ == '__main__':
    sys.exit(main())
