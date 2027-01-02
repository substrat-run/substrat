import { describe, expect, it, vi } from 'vitest';
import { facetUploadOptions } from '../src/facet-settings.js';
import { SWITCH_LINE_MAX_BYTES, switchLineRead, switchOf, withSwitch, type SwitchLineEnv } from '../src/switch-line.js';
import { switchesInForce } from '../src/switches-in-force.js';

const LINE = 'BROKER_FACETS=acme/todo,acme/desk';
/** The environment of a worker whose switch is also a setting of its own, which no type declares. */
const own = (SWITCHES: string, BROKER_FACETS: string): SwitchLineEnv => ({ SWITCHES, ...{ BROKER_FACETS } });

describe('the switches kept in one setting', () => {
  it('reaches each reader, and a setting of the same name always wins, `off` and empty included', () => {
    expect(facetUploadOptions({ SWITCHES: LINE }).brokerFacetApps).toEqual(new Set(['acme/todo', 'acme/desk']));
    expect(switchesInForce({ SWITCHES: LINE }).find((s) => s.setting === 'BROKER_FACETS')).toMatchObject({ state: 'selected', apps: 2 });
    for (const off of ['off', '']) expect(facetUploadOptions(own(LINE, off)).brokerFacetApps).toBeUndefined();
  });

  it('reads a name given twice as unset, whichever row came last', () => {
    for (const rows of ['BROKER_FACETS=off\nBROKER_FACETS=on', 'BROKER_FACETS=on\nBROKER_FACETS=off', 'BROKER_FACETS=on\nBROKER_FACETS=on\nBROKER_FACETS=on']) {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(switchOf({ SWITCHES: rows }, 'BROKER_FACETS')).toBeUndefined();
      expect(error.mock.calls).toEqual([['SWITCHES: BROKER_FACETS is given more than once, and is read as unset']]);
      error.mockRestore();
    }
  });

  it('reads the good row beside what does not belong there, says so once, and gives no value of it to a log or to staff', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = { SWITCHES: `pasted-token-1\nPASTEDTOKEN3====\n\n CF_API_TOKEN = pasted-token-2 \r\n${LINE}` };
    try {
      for (let i = 0; i < 2; i++) expect(switchOf(env, 'BROKER_FACETS')).toBe('acme/todo,acme/desk');
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0]![0])).toMatch(/row 1 is not NAME=value.*row 2 is not NAME=value.*CF_API_TOKEN is not a switch/);
      const read = switchLineRead(env);
      expect(read).toMatchObject({ line: LINE, unknown: ['CF_API_TOKEN'], problems: [expect.stringMatching(/^row 1 is not/), expect.stringMatching(/^row 2 is not/)] });
      expect(JSON.stringify([read, error.mock.calls])).not.toMatch(/pasted-?token/i);
    } finally {
      error.mockRestore();
    }
  });

  it('tells staff where each value comes from, and whether deleting the own setting would change it', () => {
    const at = (env: SwitchLineEnv) => switchLineRead(env).switches.find((s) => s.setting === 'BROKER_FACETS');
    expect(at({})).toEqual({ setting: 'BROKER_FACETS', value: null, from: 'unset' });
    expect(at({ SWITCHES: 'BROKER_FACETS=on' })).toEqual({ setting: 'BROKER_FACETS', value: 'on', from: 'line' });
    expect(at(own('BROKER_FACETS=on', 'on'))).toEqual({ setting: 'BROKER_FACETS', value: 'on', from: 'own setting', lineSays: 'the same' });
    expect(at(own('BROKER_FACETS=on', 'off'))).toEqual({ setting: 'BROKER_FACETS', value: 'off', from: 'own setting', lineSays: 'DIFFERENT' });
  });

  it('sets, changes and takes out one switch', () => {
    expect(withSwitch(switchLineRead({}), 'BROKER_FACETS', 'on')).toBe('BROKER_FACETS=on');
    expect(withSwitch(switchLineRead({ SWITCHES: LINE }), 'BROKER_FACETS', ' acme/new ')).toBe('BROKER_FACETS=acme/new');
    expect(withSwitch(switchLineRead({ SWITCHES: LINE }), 'BROKER_FACETS', null)).toBe('');
  });

  it.each([
    ['a name the line may not hold', LINE, 'CF_API_TOKEN', 'x', /not a switch the line may hold/],
    ['a blank value', LINE, 'BROKER_FACETS', ' ', /needs a value on one row/],
    ['a value over two rows', LINE, 'BROKER_FACETS', 'on\nCF_API_TOKEN=x', /needs a value on one row/],
    ['a line with a broken row, which putting it would drop', `${LINE}\npasted`, 'BROKER_FACETS', 'on', /--clean/],
    ['a line with a name nothing reads, which putting it would drop', `${LINE}\nLATER=on`, 'BROKER_FACETS', 'on', /--clean/],
    ['a line too long for Cloudflare', '', 'BROKER_FACETS', 'a'.repeat(SWITCH_LINE_MAX_BYTES), /over the 4500 allowed/],
  ])('refuses %s', (_what, SWITCHES, name, value, why) => {
    expect(() => withSwitch(switchLineRead({ SWITCHES }), name, value)).toThrow(why);
  });
});
