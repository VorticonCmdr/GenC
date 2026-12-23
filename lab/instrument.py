"""Refit lab/instrument.patch after a change to patches/.

    python3 lab/instrument.py open    shipped sources plus every hook that still fits, in build/instrument
    python3 lab/instrument.py save    write the hooks found there back to lab/instrument.patch

Between the two, put the hooks of each .rej file into build/instrument/hooks by hand.
"""

import difflib
from pathlib import Path
import shutil
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import build  # noqa: E402

PATCH = build.ROOT / 'lab/instrument.patch'
WORK = build.ROOT / 'build/instrument'
PLAIN, HOOKS = WORK / 'plain', WORK / 'hooks'


def open_tree():
    if WORK.exists():
        raise SystemExit(f'{WORK} exists. Save or delete it first.')
    with build.prepared_core() as core:
        shutil.copytree(core, PLAIN)
    shutil.copytree(PLAIN, HOOKS)
    subprocess.run(['patch', '-s', '-p1', '-i', PATCH], cwd=HOOKS)
    for path in HOOKS.rglob('*.orig'):
        path.unlink()
    rejects = [str(path) for path in HOOKS.rglob('*.rej')]
    print('\n'.join(rejects) if rejects else f'Every hook fits. Edit {HOOKS}, then save.')


def save():
    with build.prepared_core() as core:
        for path in sorted(core.rglob('*.[ch]')):
            if path.read_bytes() != (PLAIN / path.relative_to(core)).read_bytes():
                raise SystemExit('patches/ changed since build/instrument was made. Open it again.')
    if rejects := [str(path) for path in HOOKS.rglob('*.rej')]:
        raise SystemExit('Delete these once their hooks are back:\n' + '\n'.join(rejects))
    lines = []
    for path in sorted(HOOKS.rglob('*.[ch]')):
        name = path.relative_to(HOOKS).as_posix()
        old, new = ((folder / name).read_text().splitlines(keepends=True) for folder in (PLAIN, HOOKS))
        lines += difflib.unified_diff(old, new, f'a/{name}', f'b/{name}')
    head = PATCH.read_text().split('--- a/', 1)[0]
    PATCH.write_text(head + ''.join(lines))
    shutil.rmtree(WORK)
    print('wrote lab/instrument.patch. Now run npm run m1:lab and node lab/count.js.')


if __name__ == '__main__':
    if sys.argv[1:] not in (['open'], ['save']):
        raise SystemExit(__doc__)
    open_tree() if sys.argv[1] == 'open' else save()
