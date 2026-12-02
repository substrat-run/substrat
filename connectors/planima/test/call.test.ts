import { describe, expect, it } from 'vitest';
import { PlanimaMock, runPlanimaCall, type PlanimaConnectionSweepResult } from '../src/index.js';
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

  describe('a whole-connection sweep (#3377)', () => {
    const A = '01HZ0000000000000000000001';
    const B = '01HZ0000000000000000000002';
    const CONNECTION = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'maintenance', provider: 'planima', externalAccountRef: null, expiresAt: null, secret: SECRET };
    const OPTIONS = { organizationId: null, currency: 'SEK', window: null, horizonYears: 10 };
    const binding = (scopeId: string, options: Record<string, unknown> = OPTIONS) => ({
      scopeId,
      operation: 'maintenance/record-plan',
      permission: 'plan:record',
      options,
      declared: options,
      boundAt: '2026-06-01T00:00:00.000Z',
    });
    const sweep = (extra: Record<string, unknown> = {}) => ({ role: 'sweep-connection', provider: 'planima', connection: CONNECTION, bindings: [binding(A)], state: [], ...extra });
    const resultOf = (answer: Awaited<ReturnType<typeof runPlanimaCall>>) => {
      if (answer.status !== 200 || !answer.body.ok) throw new Error(`the call failed: ${JSON.stringify(answer.body)}`);
      return answer.body.result as PlanimaConnectionSweepResult;
    };

    it('reads the host its config carries, answers the pages and the cursor after them, and nothing for an unchanged plan', async () => {
      const planima = new PlanimaMock({ facilities: FACILITIES });
      const first = await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase } }), { fetch: planima.fetch });
      expect(first).toMatchObject({ status: 200, body: { ok: true, state: [] } });
      const { scopes, more, report } = resultOf(first);
      expect(more).toBe(false);
      expect(scopes.map((s) => s.scopeId)).toEqual([A]);
      expect(scopes[0]!.land.length).toBeGreaterThan(0);
      // The cursor is the binding's row, rebuilt from the call, written only once the scope landed.
      expect(scopes[0]!.state).toEqual([
        { key: `planima:binding:${A}`, value: expect.objectContaining({ scopeId: A, tenantId: CONNECTION.tenantId, vertical: 'maintenance', lastSync: expect.objectContaining({ contentHash: report.changed[0]!.syncId }) }) },
      ]);

      // The next call carries that row as its state: the plan is read again, and nothing lands.
      const second = resultOf(await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase }, state: scopes[0]!.state }), { fetch: planima.fetch }));
      expect(second.scopes).toEqual([]);
      expect(second.report.unchanged.map((u) => u.scopeId)).toEqual([A]);
    });

    it('reads the real host when the call carries no config: nothing beside the call moves it', async () => {
      const asked: string[] = [];
      const answer = await runPlanimaCall(sweep(), {
        fetch: async (input) => {
          asked.push(String(input));
          throw new Error('offline');
        },
      });
      expect(resultOf(answer).report.failed).toEqual([{ scopeId: A, error: expect.stringMatching(/offline/) }]);
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every((url) => url.startsWith('https://api.planima.se/'))).toBe(true);
    });

    it('answers only the scopes it carried, stepping over a binding whose options are not Planima\'s', async () => {
      const planima = new PlanimaMock({ facilities: FACILITIES });
      const strayCursor = { key: 'planima:binding:01HZ0000000000000000000003', value: { scopeId: '01HZ0000000000000000000003' } };
      const answer = await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase }, bindings: [binding(A), binding(B, { folder: '/x' })], state: [strayCursor] }), { fetch: planima.fetch });
      const { scopes, report } = resultOf(answer);
      expect(scopes.map((s) => s.scopeId)).toEqual([A]);
      expect(scopes.flatMap((s) => s.state.map((w) => w.key))).toEqual([`planima:binding:${A}`]);
      expect(report.failed).toEqual([{ scopeId: B, error: expect.stringMatching(/options do not read as Planima's/) }]);
    });
  });
});
