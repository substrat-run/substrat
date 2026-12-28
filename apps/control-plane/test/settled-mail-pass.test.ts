import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettledMailTally, storedMailModeOf } from '../src/settled-mail-pass.js';

afterEach(() => vi.restoreAllMocks());

describe('CLEAR_STORED_MAIL', () => {
  it.each([[undefined], [''], [' '], ['off']])('%j only counts, and says nothing', (setting) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(storedMailModeOf(setting)).toBe('count');
    expect(said).not.toHaveBeenCalled();
  });

  it('exactly `on` clears', () => expect(storedMailModeOf('on')).toBe('clear'));

  it.each([['On'], ['true'], ['clear'], [true]])('%j only counts, and is named in the log', (setting) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(storedMailModeOf(setting)).toBe('count');
    expect(said).toHaveBeenCalledOnce();
    expect(said.mock.calls[0]![0]).toContain('CLEAR_STORED_MAIL');
  });
});

describe('the pass\'s settled-mail line', () => {
  const stored = { mode: 'count' as const, mails: 3, erased: 1, unreadable: 1, oldest: '2026-01-01T00:00:00.000Z', more: false };

  it('is not written by a pass that visited no scope in its hour', () => {
    expect(new SettledMailTally('count').line()).toBeNull();
  });

  it('adds up what the visits answered, names the scopes that hold stored mail, and the apps that answered nothing', () => {
    const tally = new SettledMailTally('count');
    tally.add('S1', 'todo', { due: 2, dueMore: false, stored });
    tally.add('S2', 'todo', { due: 1, dueMore: true, stored: { ...stored, mails: 0, erased: 0, unreadable: 0, oldest: null } });
    tally.add('S3', 'tock', undefined);
    tally.add('S4', 'tock', undefined);
    tally.failures = { mode: 'count', records: 4, oldest: null, more: false };
    expect(tally.line()).toEqual({
      substrat: 'settled-mail',
      mode: 'count',
      answered: 2,
      due: 3,
      dueMore: ['S2'],
      stored: { mails: 3, erased: 1, unreadable: 1 },
      scopes: [{ scopeId: 'S1', app: 'todo', mails: 3, erased: 1, unreadable: 1, oldest: stored.oldest, more: false }],
      olderVersion: { tock: 2 },
      failureRecords: { mode: 'count', records: 4, oldest: null, more: false },
    });
  });
});
