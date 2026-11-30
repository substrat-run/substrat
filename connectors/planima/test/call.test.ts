import { describe, expect, it } from 'vitest';
import { PlanimaMock, runPlanimaCall } from '../src/index.js';
import { FACILITIES } from './fixture.js';

/** Planima over the one call contract (#3377): what `runPlanimaCall` admits, and what it answers. */
describe('planima over the call contract', () => {
  const SECRET = { token: 'planima-test-token' };

  it.each([
    ['a body that is no call', { role: 'probe' }, /not a connector call/],
    ['another provider', { role: 'probe-candidate', provider: 'scrive', secret: SECRET }, /serves planima, not scrive/],
  ])('refuses %s as the platform\'s failure, calling nothing', async (_, body, error) => {
    const answer = await runPlanimaCall(body, {
      fetch: async () => {
        throw new Error('no provider call is expected');
      },
    });
    expect(answer).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
  });

  it('answers a candidate probe with its verdict, and each provider call as a use', async () => {
    const planima = new PlanimaMock({ organizations: [{ id: 1, name: 'Bostads AB Exempel' }], facilities: FACILITIES });
    const answer = await runPlanimaCall({ role: 'probe-candidate', provider: 'planima', secret: SECRET, config: { apiBase: planima.apiBase } }, { fetch: planima.fetch });
    expect(answer).toMatchObject({ status: 200, body: { ok: true, result: { ok: true, refused: false }, state: [], uses: [{ ok: true, status: 200 }] } });
  });
});
