import { describe, expect, it } from 'vitest';
import { egressPolicyIn, egressPolicyWrite } from '../src/index.js';

/** D-91: what is stored and is no policy is never read as none, and never quietly written over. */
const HELD = JSON.stringify({ 'acme/crm': { deny: ['api.example.com'] }, 'acme/bad': { deny: ['API.example.com'] } });

describe('a stored egress policy that is not one', () => {
  it('is unreadable for the app it stands under, or for every app when the whole column is no object', () => {
    expect([egressPolicyIn(HELD, 'acme/crm'), egressPolicyIn(HELD, 'acme/bad'), egressPolicyIn(HELD, 'acme/other')])
      .toEqual([{ deny: ['api.example.com'] }, 'unreadable', null]);
    for (const column of ['{', '[]', 'null', '"x"']) expect(egressPolicyIn(column, 'acme/crm'), column).toBe('unreadable');
    // A name every object answers for is no app's policy.
    expect(egressPolicyIn('{}', 'constructor')).toBeNull();
  });

  it('is replaced for the app that writes, with the others kept, and a column that is no object refuses the write', () => {
    const out = egressPolicyWrite(HELD, 'acme/bad', null);
    expect([out.changed, out.before, JSON.parse(out.column!)]).toEqual([true, 'unreadable', { 'acme/crm': { deny: ['api.example.com'] } }]);
    expect(() => egressPolicyWrite('{', 'acme/crm', null)).toThrow(/cannot be read/);
  });
});
