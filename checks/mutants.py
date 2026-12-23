"""Break the shortcuts of patches/ on purpose, one at a time, and show which checks notice.

    mutants.py [words]     only those with one of these words in their name

A shortcut that no check would miss is not proven to be exact. Each mutant is
one edit to the shipped sources. It runs through the 68000 suite (its direct
run against its callback run and the baseline), the fuzz of both CPUs, and
lab/stress.js. Exits with 1 if all of them let one pass.
"""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from build import EXPORTS, SHIPPED, compile_wasm, prepared_core  # noqa: E402

M68K = 'libraries/clown68000/source/interpreter/clown68000.c'
Z80 = 'libraries/clownz80/source/interpreter.c'
BUS, OPERATOR, CHANNEL, PSG = 'source/bus-main-m68k.c', 'source/fm-operator.c', 'source/fm-channel.c', 'source/psg.c'

# name, file, text, replacement
MUTANTS = [
    ('68000 page: wrong offset', M68K, '&page[word_address % CLOWN68000_PAGE_WORDS]', '&page[word_address % (CLOWN68000_PAGE_WORDS / 2)]'),
    ('68000 page: byte from the wrong half', M68K, 'return (*direct >> (odd ? 0 : 8)) & 0xFF;', 'return (*direct >> (odd ? 8 : 0)) & 0xFF;'),
    ('68000 page: byte write to both halves', M68K, '*direct = odd ? (*direct & 0xFF00) | byte :', '*direct = odd ? byte << 8 | byte :'),
    ('68000 page: odd word reads allowed', M68K, """	if ((address & 1) != 0)
	{
		Group0Exception(stuff, 3, address, cc_true);""", """	if ((address & 1) != 0 && DirectRead(stuff, (address / 2) & 0x7FFFFF) == NULL)
	{
		Group0Exception(stuff, 3, address, cc_true);"""),
    ('68000 page: ROM can be written', M68K, 'cc_u16l* const page = stuff->memory->write[', 'cc_u16l* const page = (cc_u16l*)stuff->memory->read['),
    ('cartridge: bank register moves no pages', BUS, 'UpdateDirectMemory(clownmdemu);\n', '\n'),
    ('cartridge: battery RAM ignored', BUS, 'return !clownmdemu->state.external_ram.mapped_in;', 'return cc_true;'),
    ('cartridge: EEPROM ignored', BUS, 'if (clownmdemu->eeprom.size != 0)\n		return cc_false;', ''),
    ('cartridge: page beyond the end', BUS, 'end / 2 <= clownmdemu->cartridge_buffer_length', 'start / 2 < clownmdemu->cartridge_buffer_length'),
    ('cartridge: banks ignored', BUS, 'read = &clownmdemu->cartridge_buffer[start / 2];', 'read = &clownmdemu->cartridge_buffer[address / 2];'),
    ('work RAM: no second half', BUS, 'ram[address / 2 % CC_COUNT_OF(clownmdemu->state.m68k.ram)]', 'ram[0]'),
    ('FM: idle operator stands still', OPERATOR, 'void FM_Operator_ProcessIdle(FM_Operator* const state)\n{\n	FM_Phase_Increment(&state->phase);', 'void FM_Operator_ProcessIdle(FM_Operator* const state)\n{'),
    ('FM: idle envelope does not count', OPERATOR, '		(void)GetEnvelopeDelta(state);', '		state->countdown = 3;'),
    ('FM: idle in spite of SSG-EG', 'source/fm-operator.h', ' && !(state)->ssgeg.enabled)', ')'),
    ('FM: idle in the attack', 'source/fm-operator.h', '(state)->envelope_mode == FM_OPERATOR_ENVELOPE_MODE_RELEASE', '1'),
    ('FM: silent too soon', OPERATOR, 'if (attenuation >= 0x340)', 'if (attenuation >= 0x320)'),
    ('FM: idle channel keeps its feedback', CHANNEL, 'channel->operator_1_previous_samples[1] = channel->operator_1_previous_samples[0];\n		channel->operator_1_previous_samples[0] = 0;\n\n		return 0;', 'return 0;'),
    ('Z80 RAM: no mirror', Z80, 'callbacks->ram[address % 0x2000]', 'callbacks->ram[address % 0x1000]'),
    ('Z80 RAM: takes the YM2612 with it', Z80, 'address < 0x4000 &&', 'address < 0x4004 &&'),
    ('PSG: silence does not count', PSG, '	*countdown -= samples;', '	if (total_samples > 40) *countdown -= samples;'),
    ('PSG: edge a sample late', PSG, '*countdown == 0 ? 0 : *countdown - 1u;', '*countdown;'),
    ('PSG: period 0 flips', PSG, 'if (tone->countdown_master == 0)', 'if (tone->countdown_master == 0 && tone->countdown != 0)'),
    ('loop: writes do not matter', M68K, '	stuff->side_effects = cc_true;\n\n	direct = DirectWrite(', '	direct = DirectWrite('),
    ('loop: callbacks do not matter', M68K, '		return *direct;\n\n	stuff->side_effects = cc_true;', '		return *direct;'),
    ('loop: byte callbacks do not matter', M68K, '		return (*direct >> (odd ? 0 : 8)) & 0xFF;\n\n	stuff->side_effects = cc_true;', '		return (*direct >> (odd ? 0 : 8)) & 0xFF;'),
    ('loop: registers do not matter', M68K, 'memcmp(&loop->state, stuff->state, sizeof(loop->state)) == 0', 'loop->state.program_counter == stuff->state->program_counter'),
    ('loop: one round too many', M68K, '(stuff->cycles_to_do - 1 - cycles_done) / cycles_per_round', '(stuff->cycles_to_do - 1 - cycles_done + cycles_per_round) / cycles_per_round'),
    ('loop: part of a round', M68K, '(stuff->cycles_to_do - 1 - cycles_done) / cycles_per_round * cycles_per_round', '(stuff->cycles_to_do - 1 - cycles_done) / 2 * 2'),
    ('MOVE: predecrement charged', M68K, '			stuff->cycles_left_in_instruction -= 2;\n\n		if (stuff->instruction_aborted)', '			(void)0;\n\n		if (stuff->instruction_aborted)'),
    ('MOVE: odd stack pointer', M68K, 'const cc_u8f step = number == 7 && size == 1 ? 2 : size;', 'const cc_u8f step = size;'),
    ('MOVE: flags in spite of an address error', M68K, '''			stuff->cycles_left_in_instruction -= 2;

		if (stuff->instruction_aborted)
			return;''', '			stuff->cycles_left_in_instruction -= 2;'),
]


def notices(core, tmp):
    probe = Path(tmp) / 'probe.wasm'
    compile_wasm(core, ROOT / 'lab/probe.c', probe, (*EXPORTS, 'trace_frame'), SHIPPED)
    checks = {'suite': [sys.executable, ROOT / 'checks/cpu/run.py', '--exact', '--core', core],
              'fuzz': [sys.executable, ROOT / 'checks/cpu/fuzz.py', '--core', core],
              'stress': ['node', ROOT / 'lab/stress.js', '--probe', probe]}
    # A mutant may also hang or crash.
    for name, command in checks.items():
        try:
            if subprocess.run(command, capture_output=True, timeout=300).returncode:
                yield name
        except subprocess.TimeoutExpired:
            yield name


def main():
    words = sys.argv[1:]
    missed = 0
    for name, file, text, replacement in [('none', '', '', ''), *MUTANTS]:
        if words and not any(word in name for word in words):
            continue
        with prepared_core() as core, TemporaryDirectory() as tmp:
            if file:
                source = (core / file).read_text()
                if text not in source:
                    raise SystemExit(f'{name}: {file} has changed, mend the mutant')
                (core / file).write_text(source.replace(text, replacement))
            seen = list(notices(core, tmp))
        wrong = bool(seen) == (name == 'none')
        missed += wrong
        print(f'{"FAIL" if wrong else "ok  "} {name:<42} {", ".join(seen) or "nobody noticed"}', flush=True)
    sys.exit(bool(missed))


if __name__ == '__main__':
    main()
