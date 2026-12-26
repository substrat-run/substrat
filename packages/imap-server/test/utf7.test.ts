import { describe, expect, it } from 'vitest';
import { ImapSyntaxError, decodeMailboxName, encodeMailboxName } from '../src/index.js';

describe('modified UTF-7 mailbox names', () => {
  it.each([
    ['INBOX', 'INBOX'],
    ['Skräp', 'Skr&AOQ-p'],
    ['Entwürfe/Ärzte', 'Entw&APw-rfe/&AMQ-rzte'],
    ['A & B', 'A &- B'],
    ['日本語', '&ZeVnLIqe-'],
    ['😀', '&2D3eAA-'],
  ])('%s <-> %s', (plain, wire) => {
    expect(encodeMailboxName(plain)).toBe(wire);
    expect(decodeMailboxName(wire)).toBe(plain);
  });

  it.each(['&AOQ', '&-&', '&!!!-', '\u00e4', 'a\u0001b', '&AOQ-&2D0-', '&AGE-', '&AA0ACg-', '&AAA-', '&AH8-'])('refuses %j', (wire) => {
    expect(() => decodeMailboxName(wire)).toThrow(ImapSyntaxError);
  });

  it('refuses a name over the length a mailbox may have', () => {
    expect(() => decodeMailboxName('a'.repeat(1025))).toThrow(/too long/);
  });
});
