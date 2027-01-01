import { describe, expect, it } from 'vitest';
import { handleGatedCaller } from '../src/gated-caller.js';

/**
 * D-91: the router hands the fence's ask to the directory and decides nothing itself. What it holds is
 * the ask's shape and the answer's: three names in, `{ state, primary, egressPolicy }` out, and nothing else either way.
 */
function directory(answer: unknown) {
  const asked: unknown[][] = [];
  const ns = {
    idFromName: (name: string) => name,
    get: () => ({ gatedCaller: async (...args: unknown[]) => (asked.push(args), answer) }),
  } as unknown as DurableObjectNamespace;
  return { ns, asked };
}

const ASK = { tenantId: 't1', scopeId: 's1', app: 'acme/crm' };

describe('the router’s gated-caller read', () => {
  it('asks the directory with the three names and hands back its own fields alone', async () => {
    const d = directory({ state: 'ok', primary: true, egressPolicy: { deny: ['api.example.com'] }, status: 'active', extra: 'x' });

    expect(await handleGatedCaller(d.ns, ASK)).toEqual({ state: 'ok', primary: true, egressPolicy: { deny: ['api.example.com'] } });
    expect(d.asked).toEqual([['t1', 's1', 'acme/crm']]);
  });

  it.each([
    ['none', { egressPolicy: null }, null],
    ['no field, from a directory before it', {}, 'unreadable'],
    ['one it could not read', { egressPolicy: 'unreadable' }, 'unreadable'],
    ['a list that is no list', { egressPolicy: { deny: 'api.example.com' } }, 'unreadable'],
  ])('hands on a policy of %s, and never reads what is no policy as none', async (_name, held, egressPolicy) => {
    expect(await handleGatedCaller(directory({ state: 'ok', primary: true, ...held }).ns, ASK)).toEqual({ state: 'ok', primary: true, egressPolicy });
  });

  it.each([
    ['no ask', undefined],
    ['a name that is not a string', { ...ASK, scopeId: 7 }],
    ['an empty name', { ...ASK, tenantId: '' }],
    ['a name with a character no id has', { ...ASK, scopeId: 's1"}' }],
  ])('answers %s as unknown without asking the directory', async (_name, ask) => {
    const d = directory({ state: 'ok', primary: true });

    expect(await handleGatedCaller(d.ns, ask)).toEqual({ state: 'unknown', primary: false });
    expect(d.asked).toEqual([]);
  });

  it.each([
    ['an answer with no primary', { state: 'ok' }],
    ['a state it does not know', { state: 'yes', primary: true }],
    ['no answer', undefined],
  ])('reads %s as unknown', async (_name, answer) => {
    expect(await handleGatedCaller(directory(answer).ns, ASK)).toEqual({ state: 'unknown', primary: false });
  });
});
