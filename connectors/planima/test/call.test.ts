import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CONNECTOR_PROBE_PATH, connectorCallResponse, connectorConnectionSweepResult } from '@substrat-run/contracts';
import { PLANIMA_RATE_WINDOW_KEY, PlanimaMock, planimaSyncOfPages, runPlanimaCall, type PlanimaConnectionSweepResult } from '../src/index.js';
import script from '../src/script.js';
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

    describe('over a hop (the connector\'s own script)', () => {
      const T = Date.parse('2026-12-10T08:00:00.000Z');

      it("answers the wire's strict result for its one binding, writes its rate window back, and throttles on the window it carried", async () => {
        const planima = new PlanimaMock({ facilities: FACILITIES });
        let now = T;
        const slept: number[] = [];
        const clocks = { now: () => now, sleep: async (ms: number) => void slept.push(ms, (now += ms)) };
        // Ten requests in the last ten seconds on this token: the first read has to wait for the oldest to leave.
        const full = Array.from({ length: 10 }, (_, i) => T - 9_000 + i * 100);
        const answer = await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase }, state: [{ key: PLANIMA_RATE_WINDOW_KEY, value: full }] }), { fetch: planima.fetch, clocks, hop: true });
        expect(answer.status).toBe(200);
        const body = connectorCallResponse.parse(answer.body);
        if (!body.ok) throw new Error(body.error);
        const result = connectorConnectionSweepResult.parse(body.result);
        expect(result.scopes.map((s) => s.scopeId)).toEqual([A]);
        expect(slept[0]).toBe(1_000);
        const written = body.state.find((w) => w.key === PLANIMA_RATE_WINDOW_KEY)?.value as number[];
        // The last ten sends on the token, this call's last: what the next call of the pass throttles on.
        expect(written).toHaveLength(10);
        expect(written.at(-1)).toBeGreaterThanOrEqual(T + 1_000);
        // What the in-process report says of the scope, read back off its pages.
        // The same clocks as the hop: the window a sweep reads, and so its sync id, starts at the clock's year.
        const local = resultOf(await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase } }), { fetch: planima.fetch, clocks }));
        expect(planimaSyncOfPages(A, result.scopes[0]!.land as never)).toEqual(local.report.changed[0]);
      });

      it('keeps a failure past the cap on uses, and counts what it dropped: a large plan whose last request fails answers it, not a run of successes', async () => {
        // 40 facilities is 1 + 3 × 40 = 121 requests, past the 100 uses an answer carries.
        const facilities = Array.from({ length: 40 }, (_, i) => ({ ...FACILITIES[0]!, id: 100 + i, organizationId: 1 }));
        const planima = new PlanimaMock({ facilities });
        let now = T;
        const clocks = { now: () => now, sleep: async (ms: number) => void (now += ms) };
        let sent = 0;
        const failingLast: typeof planima.fetch = async (input, init) => {
          sent += 1;
          if (sent === 121) throw new Error('the last read failed');
          return planima.fetch(input, init);
        };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        // In process the egress records every request and nothing reads the answer's uses: no loss to report.
        await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase } }), { fetch: failingLast, clocks });
        expect(sent).toBe(121);
        expect(warn).not.toHaveBeenCalled();
        sent = 0;
        const answer = await runPlanimaCall(sweep({ config: { apiBase: planima.apiBase } }), { fetch: failingLast, clocks, hop: true });
        expect(sent).toBe(121);
        // The 21 the answer could not carry are counted where the script's logs keep them.
        expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([{ connector: 'planima', role: 'sweep-connection', usesDropped: 21, usesAnswered: 100 }]);
        warn.mockRestore();
        const body = connectorCallResponse.parse(answer.body);
        expect(body).toMatchObject({ ok: false, error: expect.stringMatching(/the last read failed/) });
        expect(body.uses).toHaveLength(100);
        expect(body.uses.at(-1)).toMatchObject({ ok: false });
      });

      it.each([
        ['a read that fails', { fetch: async () => { throw new Error('offline'); } }, sweep(), /offline/],
        ["a binding whose options are not Planima's", {}, sweep({ bindings: [binding(A, { folder: '/x' })] }), /options do not read as Planima's/],
      ])("answers %s as the call's own failure, writing nothing", async (_, deps, body, error) => {
        const planima = new PlanimaMock({ facilities: FACILITIES });
        const answer = await runPlanimaCall({ ...body, config: { apiBase: planima.apiBase } }, { fetch: planima.fetch, ...deps, hop: true });
        expect(answer).toMatchObject({ status: 200, body: { ok: false, refused: false, error: expect.stringMatching(error) } });
      });

      it('is served on the connection-level route alone, and refuses a call carrying more than one binding before reading anything', async () => {
        const call = (path: string, body: unknown) =>
          script.fetch(new Request(`https://connector${path}`, { method: 'POST', body: JSON.stringify(body) })) as Promise<Response>;
        expect((await call('/internal/connector-call', sweep())).status).toBe(404);
        const refused = await call(CONNECTOR_PROBE_PATH, sweep({ bindings: [binding(A), binding(B)] }));
        expect(refused.status).toBe(400);
        expect(await refused.json()).toEqual({ error: 'a sweep-connection call over a hop carries one binding, not 2' });
        // What the deploy reads: a name, an entry, a date, and nothing it could store a credential in.
        const declared = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>;
        expect(Object.keys(declared).sort()).toEqual(['compatibility_date', 'main', 'name', 'observability', 'workers_dev']);
        expect(declared).toMatchObject({ name: 'substrat-connector-planima', main: 'src/script.ts' });
      });
    });
  });
});
