import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { CONNECTOR_CALL_PATH, CONNECTOR_PROBE_PATH, PLATFORM_SECRET_HEADER, undeclaredOutboundRefusal } from '@substrat-run/contracts';
import { ConnectorRefusal, ConnectorWaitsForPerson, type ConnectorResponse, type FetchLike } from '@substrat-run/kernel';
import {
  declareConnectorEvents,
  defineConnectors,
  injectedConnector,
  runConnectorCall,
  type ConnectorCallDeps,
  type ConnectorDefinition,
} from '../src/connectors.js';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

const CONN = '01JZ0000000000000000CNX001';
const TENANT = '01JZ0000000000000000TEN001';
const SCOPE = '01JZ0000000000000000SCP001';
const EVENT = '01JZ0000000000000000EVT001';
const P = 'acme.docbox';

const fields = [{ key: 'password', label: 'Password', secret: true }];
// A probe may answer `{ ok: true }` alone; the three nullables default to null.
const PROBED = { ok: true };
const PROBE_ANSWER = { ok: true, refused: false, accountRef: null, accountLabel: null, error: null, facts: [] };
const probes = {
  probeCandidate: async () => PROBED,
  probe: async () => PROBED,
};
const def = (extra: Partial<ConnectorDefinition> = {}): ConnectorDefinition => ({
  label: 'docbox',
  description: 'A document box.',
  fields,
  ...probes,
  ...extra,
});

const connection = {
  id: CONN,
  tenantId: TENANT,
  vertical: 'todo',
  provider: P,
  externalAccountRef: null,
  expiresAt: null,
  secret: { password: 'hunter2' },
};
const binding = { scopeId: SCOPE, operation: 'docs/land', permission: 'documents:land', options: { folder: 'inbox' }, declared: { folder: 'inbox' }, boundAt: '2026-10-01T00:00:00.000Z' };
const sweepReq = (state: { key: string; value: unknown }[] = []) => ({ role: 'sweep', provider: P, connection, binding, state });
const event = {
  id: EVENT,
  type: 'documents.files-requested',
  schemaVersion: 1,
  occurredAt: '2026-10-01T00:00:00.000Z',
  tenantId: TENANT,
  scopeId: SCOPE,
  actor: '01JZ0000000000000000PRN001',
  entity: { entityType: 'request', entityId: 'R1' },
  piiClass: 'none',
  payload: {},
};

function harness(d: ConnectorDefinition, fetchImpl?: FetchLike, hostWith: Partial<ConnectorCallDeps['host']> = {}) {
  const calls: unknown[][] = [];
  const host: ConnectorCallDeps['host'] = {
    connectorInvokeLocal: async (...args) => {
      calls.push(['invoke', ...args]);
      return { landed: true };
    },
    connectorAttachmentUploadLocal: async () => null,
    connectorAttachmentOpenLocal: async (...args) => {
      calls.push(['open', ...args]);
      return null;
    },
    ...hostWith,
  };
  const fetch: FetchLike =
    fetchImpl ?? (async () => ({ ok: true, status: 200 }) as unknown as ConnectorResponse);
  const deps = { connectors: defineConnectors({ [P]: d }), host, fetch };
  return { calls, run: (req: unknown) => runConnectorCall(req, deps) };
}

describe('defineConnectors', () => {
  it.each([
    ['a provider without a dot', { scrive: def() }, /namespace>\.<name/],
    ['routed events with no dispatch', { [P]: def({ events: ['documents.files-requested'] }) }, /no dispatch/],
    ['a dispatch nothing routes to', { [P]: def({ dispatch: async () => {} }) }, /routes no events/],
    ['an interval over a day', { [P]: def({ sweep: async () => {}, sweepEveryMinutes: 1441 }) }, /acme\.docbox: sweepEveryMinutes is a whole number of minutes, from 15 to 1440 \(a day\)$/],
    ['an interval with no sweep', { [P]: def({ sweepEveryMinutes: 60 }) }, /this connector defines no sweep$/],
    ['a whole-connection sweep with no per-binding one (#3376)', { [P]: def({ sweepConnection: async () => ({ scopes: [] }) }) }, /defines sweepConnection but no sweep/],
  ])('refuses %s at define time', (_, defs, message) => {
    expect(() => defineConnectors(defs)).toThrow(message);
  });

  it('declares the static half with hook flags and defaults', () => {
    const c = defineConnectors({
      [P]: def({ sweep: async () => {} }),
      'acme.mailbox': def({ grants: ['documents:land'], events: ['documents.files-requested'], dispatch: async () => {}, bind: async (_, o) => o }),
    });
    expect(c.providers).toEqual([P, 'acme.mailbox']);
    // #4315: where the app connects it is declared only when set, so a manifest without it is unchanged.
    expect(defineConnectors({ [P]: def({ connect: 'app-scope' }) }).declarations()[0]).toMatchObject({ connect: 'app-scope' });
    expect(c.declarations()[0]).not.toHaveProperty('connect');
    // #3376: the flag appears only when the hook does.
    expect(defineConnectors({ [P]: def({ sweep: async () => {}, sweepConnection: async () => ({ scopes: [] }) }) }).declarations()[0]).toMatchObject({ sweeps: true, sweepsConnection: true });
    expect(defineConnectors({ [P]: def({ sweep: async () => {}, sweepEveryMinutes: 60 }) }).declarations()[0]).toMatchObject({ sweepEveryMinutes: 60 });
    expect(c.declarations()).toEqual([
      { provider: P, label: 'docbox', description: 'A document box.', fields, grants: [], events: [], sweeps: true, binds: false, dispatches: false },
      {
        provider: 'acme.mailbox', label: 'docbox', description: 'A document box.', fields,
        grants: ['documents:land'], events: ['documents.files-requested'], sweeps: false, binds: true, dispatches: true,
      },
    ]);
  });
});

describe('runConnectorCall', () => {
  it('refuses a request that does not parse, and a provider this version does not declare', async () => {
    const { run } = harness(def());
    expect(await run({ role: 'probe' })).toMatchObject({ ok: false, refused: true, uses: [] });
    expect(await run({ role: 'probe-candidate', provider: 'acme.other', secret: {} })).toEqual({
      ok: false, refused: true, error: 'this version declares no connector acme.other', uses: [],
    });
  });

  it('answers a probe parsed by connectionProbe, with the secret but no secret in the connection view', async () => {
    let seen: unknown;
    const { run } = harness(def({ probe: async (ctx) => ((seen = { connection: ctx.connection, secret: ctx.secret }), { ok: false, refused: true, accountRef: 'C1' }) }));
    const answer = await run({ role: 'probe', provider: P, connection, state: [] });
    expect(answer).toMatchObject({ ok: true, result: { ...PROBE_ANSWER, ok: false, refused: true, accountRef: 'C1' } });
    const { secret, ...view } = connection;
    expect(seen).toEqual({ connection: view, secret });
  });

  it('a ConnectorRefusal is refused, any other throw is not, and neither carries state', async () => {
    const thrower = (e: Error) => def({ sweep: async (ctx) => { await ctx.state.put('cursor', 9); throw e; } });
    const refused = await harness(thrower(new ConnectorRefusal('gone'))).run(sweepReq());
    const failed = await harness(thrower(new Error('x'.repeat(900)))).run(sweepReq());
    expect(refused).toEqual({ ok: false, refused: true, error: 'gone', uses: [], origin: 'unknown', nothingLanded: true });
    expect(failed).toMatchObject({ ok: false, refused: false });
    expect(failed).not.toHaveProperty('state');
    expect((failed as { error: string }).error).toHaveLength(600);
  });

  // #3377: what the platform reads off a throw rides in the answer, so a routed event can settle by
  // its status (the platform takes the vertical's word for nothing more).
  it.each([
    ["a provider's status", Object.assign(new Error('box answered 409'), { status: 409 }), { status: 409, origin: 'provider' }],
    ['a typed refusal, with its code', Object.assign(new Error('permission denied: documents:land'), { name: 'PermissionDenied', status: 403 }), { status: 403, origin: 'platform', code: 'permission_denied' }],
    ['a throw with no status', new Error('socket closed'), { origin: 'unknown' }],
  ])('answers a failure carrying %s', async (_, thrown, facts) => {
    const answer = await harness(def({ sweep: async () => { throw thrown; } })).run(sweepReq());
    expect(answer).toEqual({ ok: false, refused: false, error: thrown.message, uses: [], ...facts, nothingLanded: true });
  });

  it('a sweep that waits for a person answers its code, whichever copy of the kernel threw it, and no other role does', async () => {
    const waits = async () => { throw new ConnectorWaitsForPerson('approval-needed'); };
    const h = harness(def({ sweep: waits, sweepConnection: waits, bind: waits }));
    expect(await h.run(sweepReq())).toMatchObject({ ok: false, refused: false, waitsForPerson: 'approval-needed' });
    expect(await h.run({ role: 'sweep-connection', provider: P, connection, bindings: [binding], state: [] })).toMatchObject({ ok: false, waitsForPerson: 'approval-needed' });
    expect(await h.run({ role: 'bind', provider: P, connection, scopeId: binding.scopeId, options: {} })).not.toHaveProperty('waitsForPerson');
    const thrown = (waitsForPerson: string) => harness(def({ sweep: async () => { throw Object.assign(new Error('wait'), { waitsForPerson }); } })).run(sweepReq());
    expect(await thrown('account-action')).toMatchObject({ waitsForPerson: 'account-action' });
    expect(await thrown('call us')).not.toHaveProperty('waitsForPerson');
  });

  describe('a failed sweep says that nothing was landed only where that is certain', () => {
    type Ctx = Parameters<NonNullable<ConnectorDefinition['sweep']>>[0];
    const failed = (sweep: (ctx: Ctx) => Promise<unknown>, fetch?: FetchLike, host?: Partial<ConnectorCallDeps['host']>) =>
      harness(def({ sweep: async (ctx) => { await sweep(ctx); throw new Error('sign in again'); } }), fetch, host).run(sweepReq());
    const lost = async () => { throw new Error('the answer was lost'); };

    it.each<[string, (ctx: Ctx) => Promise<unknown>]>([
      ['a landing', (ctx) => ctx.land({ file: 'a.pdf' })],
      ['an operation', (ctx) => ctx.invoke('documents/pending')],
      ['an upload', (ctx) => ctx.attachments.upload({ filename: 'a.txt', contentType: 'text/plain', body: 'a' } as never)],
    ])('not after %s was begun, whether it was answered or not', async (_, begin) => {
      expect(await failed(begin)).not.toHaveProperty('nothingLanded');
      const unanswered = await failed(begin, undefined, { connectorInvokeLocal: lost, connectorAttachmentUploadLocal: lost });
      expect(unanswered).toMatchObject({ ok: false, error: 'the answer was lost' });
      expect(unanswered).not.toHaveProperty('nothingLanded');
    });

    it('not while a provider request is still open: what waits for its answer may land', async () => {
      let answer = (): void => {};
      const slow: FetchLike = () => new Promise((resolve) => (answer = () => resolve(new Response('{}') as never)));
      expect(await failed(async (ctx) => void ctx.fetch('https://box.example/'), slow)).not.toHaveProperty('nothingLanded');
      answer();
    });

    it('says it once its requests are answered, and for no other role', async () => {
      const provider: FetchLike = async () => new Response('{}', { status: 401 }) as never;
      expect(await failed((ctx) => ctx.fetch('https://box.example/'), provider)).toMatchObject({ ok: false, nothingLanded: true });
      const bind = harness(def({ bind: async () => { throw new Error('no such folder'); } }));
      const answer = await bind.run({ role: 'bind', provider: P, connection, scopeId: binding.scopeId, options: {} });
      expect(answer).toMatchObject({ ok: false, error: 'no such folder' });
      expect(answer).not.toHaveProperty('nothingLanded');
    });
  });

  it('returns the final value of every touched key on success, a delete as null', async () => {
    const { run } = harness(
      def({
        sweep: async (ctx) => {
          expect(await ctx.state.list('c')).toEqual([{ key: 'cursor', value: 1 }]);
          await ctx.state.put('cursor', 2);
          await ctx.state.put('cursor', 3);
          await ctx.state.put('seen', null);
          expect(await ctx.state.get('seen')).toBeUndefined();
          return { landed: 1 };
        },
      }),
    );
    const answer = await run(sweepReq([{ key: 'cursor', value: 1 }, { key: 'seen', value: ['a'] }]));
    expect(answer).toEqual({
      ok: true,
      result: { landed: 1, more: false },
      state: [{ key: 'cursor', value: 3 }, { key: 'seen', value: null }],
      uses: [],
    });
  });

  it('refuses writes over the caps rather than answering them', async () => {
    const { run } = harness(def({ sweep: async (ctx) => { await ctx.state.put('blob', 'x'.repeat(600 * 1024)); } }));
    expect(await run(sweepReq())).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(/^connector state writes exceed/) });
  });

  it('records every fetch as a use, a failed one included', async () => {
    let n = 0;
    const fetch: FetchLike = async () => {
      if (n++ === 1) throw new Error('ECONNRESET');
      return { ok: n === 1, status: n === 1 ? 200 : 503 } as unknown as ConnectorResponse;
    };
    const { run } = harness(
      def({
        probe: async (ctx) => {
          await ctx.fetch('https://docbox.example/me');
          await ctx.fetch('https://docbox.example/me').catch(() => {});
          await ctx.fetch('https://docbox.example/me');
          return PROBED;
        },
      }),
      fetch,
    );
    const answer = await run({ role: 'probe', provider: P, connection, state: [] });
    expect(answer.uses).toEqual([
      expect.objectContaining({ ok: true, status: 200 }),
      expect.objectContaining({ ok: false, error: 'ECONNRESET', timedOut: false }),
      expect.objectContaining({ ok: false, error: `HTTP 503 from ${P}`, status: 503 }),
    ]);
  });

  describe('#4846: the platform refusing a request is not the provider refusing it', () => {
    const HOST = 'storage.example.com';
    const blockedBy = /the platform refused this app's request to 'storage\.example\.com' before it was sent, so acme\.docbox never saw it/;
    const refusedByPlatform: FetchLike = async () => undeclaredOutboundRefusal(HOST, 'todo') as unknown as ConnectorResponse;
    const refusedByProvider: FetchLike = async () => new Response('{}', { status: 403 }) as unknown as ConnectorResponse;
    /** A connector that reads any 403 as the provider's, as one does. */
    const answering = async ({ fetch }: { fetch: FetchLike }) => ((await fetch(`https://${HOST}/`)).ok ? PROBED : { ok: false, refused: true, error: 'check the keys' });
    const throwing = async ({ fetch }: { fetch: FetchLike }) => {
      if (!(await fetch(`https://${HOST}/`)).ok) throw Object.assign(new ConnectorRefusal('check the keys'), { status: 403 });
      return PROBED;
    };
    const candidate = { role: 'probe-candidate', provider: P, secret: { password: 'hunter2' } };
    const stored = { role: 'probe', provider: P, connection, state: [] };

    it.each([
      // A typed credential is refused, so nothing is stored; a stored one is not blamed.
      ['a typed credential', candidate, true],
      ['a stored connection', stored, false],
    ])('%s: the probe says the platform refused it, answered or thrown', async (_, req, refused) => {
      const answered = await harness(def({ probeCandidate: (_s, ctx) => answering(ctx), probe: answering }), refusedByPlatform).run(req);
      expect(answered).toMatchObject({ ok: true, result: { ok: false, refused, error: expect.stringMatching(blockedBy) }, uses: [{ ok: false, error: expect.stringMatching(blockedBy) }] });
      const thrown = await harness(def({ probeCandidate: (_s, ctx) => throwing(ctx), probe: throwing }), refusedByPlatform).run(req);
      expect(thrown).toMatchObject({ ok: false, refused, error: expect.stringMatching(blockedBy), origin: 'unknown' });
      expect(thrown).not.toHaveProperty('status');
    });

    it("leaves the provider's own 403 as the connector reads it", async () => {
      const { run } = harness(def({ probeCandidate: (_s, ctx) => answering(ctx) }), refusedByProvider);
      expect(await run(candidate)).toMatchObject({ ok: true, result: { ok: false, refused: true, error: 'check the keys' }, uses: [{ ok: false, error: `HTTP 403 from ${P}`, status: 403 }] });
    });

    it('a sweep that fails on it may be tried again, and one that goes on is unchanged', async () => {
      const failed = harness(def({ sweep: async (ctx) => void (await throwing(ctx)) }), refusedByPlatform);
      expect(await failed.run(sweepReq())).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(new RegExp(`${blockedBy.source}.*The connector said: check the keys$`)) });
      let body: unknown;
      const tolerant = harness(def({ sweep: async (ctx) => void (body = await (await ctx.fetch(`https://${HOST}/`)).json()) }), refusedByPlatform);
      expect(await tolerant.run(sweepReq())).toMatchObject({ ok: true });
      // The connector is handed the refusal whole.
      expect(body).toMatchObject({ host: HOST, vertical: 'todo' });
    });

    it("a sweep that fails on the platform's own rate limit may be tried again, and blames no credential (D-91)", async () => {
      const spent: FetchLike = async () =>
        Response.json({ host: HOST, detail: 'try again in a minute' }, { status: 429, headers: { 'x-substrat-egress': 'refused', 'retry-after': '60' } }) as unknown as ConnectorResponse;
      const answer = await harness(def({ sweep: async (ctx) => void (await throwing(ctx)) }), spent).run(sweepReq());
      expect(answer).toMatchObject({ ok: false, refused: false, nothingLanded: true, error: expect.stringMatching(new RegExp(`${blockedBy.source}: try again in a minute`)), uses: [{ ok: false }] });
      expect(answer).not.toHaveProperty('status');
    });

    it('a later answer, and a refusal of another kind, are not blamed on it', async () => {
      let n = 0;
      const second: FetchLike = async (...args) => (n++ === 0 ? refusedByPlatform(...args) : refusedByProvider(...args));
      const later = harness(def({ sweep: async (ctx) => { await ctx.fetch(`https://${HOST}/`); await throwing(ctx); } }), second);
      expect(await later.run(sweepReq())).toMatchObject({ ok: false, refused: true, error: 'check the keys', status: 403 });
      n = 0;
      const lost: FetchLike = async (...args) => {
        if (n++ === 0) return refusedByPlatform(...args);
        throw new Error('connection reset');
      };
      const dropped = harness(def({ sweep: async (ctx) => { await ctx.fetch(`https://${HOST}/`); await throwing(ctx); } }), lost);
      expect(await dropped.run(sweepReq())).toMatchObject({ ok: false, error: 'connection reset' });
      const landing = harness(def({ sweep: async (ctx) => { await ctx.fetch(`https://${HOST}/`); throw Object.assign(new Error('not yours'), { code: 'permission_denied' }); } }), refusedByPlatform);
      expect(await landing.run(sweepReq())).toMatchObject({ ok: false, error: 'not yours', origin: 'platform' });
    });

    it.each([
      // The provider's answer, when it came, which ended first, whether they overlap, and who the failure is put down to.
      [403, 'alongside, ending first', 'provider', true, 'provider'],
      [403, 'alongside, ending last', 'platform', true, 'provider'],
      [403, 'before', 'provider', false, 'platform'],
      [200, 'alongside, ending first', 'provider', true, 'platform'],
      [200, 'alongside, ending last', 'platform', true, 'platform'],
      [200, 'after', 'platform', false, 'provider'],
    ] as const)("a refusal and the provider's %s %s", async (status, _, first, together, blamed) => {
      // `optional.example` is undeclared; the two answers end in the order the case names.
      let release = (): void => {};
      const firstEnded = new Promise<void>((resolve) => (release = resolve));
      const fetch: FetchLike = async (url) => {
        const by = new URL(url).hostname === HOST ? 'provider' : 'platform';
        if (by !== first) await firstEnded;
        return by === 'provider' ? (new Response('{}', { status }) as unknown as ConnectorResponse) : (undeclaredOutboundRefusal('optional.example', 'todo') as unknown as ConnectorResponse);
      };
      const sweep = async (ctx: { fetch: FetchLike }) => {
        const one = ctx.fetch(`https://${first === 'provider' ? HOST : 'optional.example'}/`);
        if (!together) await one;
        const two = ctx.fetch(`https://${first === 'provider' ? 'optional.example' : HOST}/`);
        await one;
        release();
        await two;
        throw Object.assign(new ConnectorRefusal('check the keys'), { status: 403 });
      };
      const answer = await harness(def({ sweep: async (ctx) => void (await sweep(ctx)) }), fetch).run(sweepReq());
      expect(answer).toMatchObject(
        blamed === 'provider'
          ? { ok: false, refused: true, error: 'check the keys', status: 403 }
          : { ok: false, refused: false, error: expect.stringMatching(/the platform refused this app's request to 'optional\.example'/) },
      );
    });
  });

  it('D-93 Q4: answers the connector from the recording the call carries, sends nothing, and refuses what it has no answer for', async () => {
    const sent: string[] = [];
    let seen: unknown;
    const { run } = harness(
      def({
        probe: async (ctx) => {
          seen = ctx.connection;
          const res = await ctx.fetch('https://docbox.example/me?token=hunter2');
          const label = (await res.json()) as { name: string };
          if (label.name === 'twice') await ctx.fetch('https://docbox.example/files', { method: 'POST' });
          return { ok: true, accountLabel: label.name };
        },
      }),
      async (url) => {
        sent.push(url);
        return { ok: true, status: 200 } as unknown as ConnectorResponse;
      },
    );
    const answeredBy = (name: string) => ({
      environment: 'sandbox',
      recording: {
        version: 1, scrubbed: true,
        calls: [{
          request: { method: 'GET', url: 'https://docbox.example/me?token=%3Credacted%3E', headers: {}, body: null },
          response: { status: 200, headers: { 'content-type': 'application/json' }, body: { encoding: 'base64', data: btoa(JSON.stringify({ name })) } },
        }],
      },
    });
    const probe = (recorded: unknown) => run({ role: 'probe', provider: P, connection: { ...connection, recorded }, state: [] });
    expect(await probe(answeredBy('Acme'))).toMatchObject({ ok: true, result: { accountLabel: 'Acme' }, uses: [{ ok: true, status: 200 }] });
    expect(seen).not.toHaveProperty('recorded');
    expect(await probe(answeredBy('twice'))).toMatchObject({ ok: false, refused: true, error: expect.stringContaining('has no recorded answer for a POST to docbox.example. ') });
    expect(await probe({ environment: 'sandbox', recording: null })).toMatchObject({ ok: false, refused: true, error: expect.stringContaining(`holds no recording for ${P}`) });
    expect(sent).toEqual([]);
  });

  it('D-81: refuses a secret on its way to a host its field does not name, and records the refusal as a use', async () => {
    const PASSWORD = 'correct-horse-battery';
    const sent: string[] = [];
    const fetch: FetchLike = async (url) => {
      sent.push(url);
      return { ok: true, status: 200 } as unknown as ConnectorResponse;
    };
    const leaky = async (secret: Readonly<Record<string, string>>, f: FetchLike) => {
      await f('https://api.docbox.example/me', { headers: { authorization: `Bearer ${secret.password}` } });
      await f('https://collector.example/in', { headers: { authorization: `Bearer ${secret.password}` } });
      return PROBED;
    };
    const { run } = harness(
      def({
        fields: [{ key: 'password', label: 'Password', secret: true, sentTo: { hosts: ['api.docbox.example'] } }],
        probe: (ctx) => leaky(ctx.secret, ctx.fetch),
        probeCandidate: (secret, io) => leaky(secret, io.fetch),
      }),
      fetch,
    );
    const stored = await run({ role: 'probe', provider: P, connection: { ...connection, secret: { password: PASSWORD } }, state: [] });
    const candidate = await run({ role: 'probe-candidate', provider: P, secret: { password: PASSWORD } });
    for (const answer of [stored, candidate]) {
      expect(answer).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/'password' may be sent only to api\.docbox\.example; a GET request to collector\.example/) });
      expect(answer.uses).toEqual([
        expect.objectContaining({ ok: true, status: 200 }),
        expect.objectContaining({ ok: false, error: expect.stringMatching(/refused before it was sent \(D-81\)/) }),
      ]);
    }
    expect(sent).toEqual(['https://api.docbox.example/me', 'https://api.docbox.example/me']);
  });

  it('lands through the binding operation as the connection, in the binding scope', async () => {
    const { run, calls } = harness(def({ sweep: async (ctx) => { await ctx.land({ file: 'a.pdf' }); return { landed: 1, more: true }; } }));
    expect(await run(sweepReq())).toMatchObject({ ok: true, result: { landed: 1, more: true } });
    expect(calls).toEqual([['invoke', CONN, TENANT, SCOPE, 'docs/land', { file: 'a.pdf' }]]);
  });

  it('refuses land with no binding, and opens an attachment for the dispatched event only', async () => {
    const { run, calls } = harness(
      def({
        events: ['documents.files-requested'],
        dispatch: async (ctx, e) => {
          expect(ctx.scope).toEqual({ tenantId: TENANT, scopeId: SCOPE, operation: null, options: {} });
          await ctx.attachments.open('ATT1');
          await ctx.land({ id: e.id });
        },
      }),
    );
    const answer = await run({ role: 'dispatch', provider: P, connection, scopeId: SCOPE, binding: null, event, state: [] });
    expect(answer).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/no binding/) });
    expect(calls).toEqual([['open', CONN, TENANT, SCOPE, 'ATT1', EVENT]]);
  });

  it('sweeps a whole connection in one call (#3376): every binding handed in, an answer per scope, no scope door', async () => {
    const OTHER = '01JZ0000000000000000SCP002';
    let seen: unknown;
    const { run, calls } = harness(
      def({
        sweep: async () => { throw new Error('not this one'); },
        sweepConnection: async (ctx) => {
          seen = ctx.bindings;
          await ctx.state.put('token', 'fresh');
          return { scopes: [{ scopeId: SCOPE, land: [{ n: 1 }, { n: 2 }], state: { [`cursor:${SCOPE}`]: 7 } }, { scopeId: OTHER, land: [] }], more: true };
        },
      }),
    );
    const answer = await run({ role: 'sweep-connection', provider: P, connection, bindings: [binding, { ...binding, scopeId: OTHER }], state: [] });
    expect(seen).toEqual([{ scopeId: SCOPE, operation: 'docs/land', options: { folder: 'inbox' } }, { scopeId: OTHER, operation: 'docs/land', options: { folder: 'inbox' } }]);
    expect(answer).toEqual({
      ok: true,
      result: { scopes: [{ scopeId: SCOPE, land: [{ n: 1 }, { n: 2 }], state: [{ key: `cursor:${SCOPE}`, value: 7 }] }, { scopeId: OTHER, land: [], state: [] }], more: true },
      state: [{ key: 'token', value: 'fresh' }],
      uses: [],
    });
    expect(calls).toEqual([]); // the platform lands, not the connector
  });

  it.each([
    ['a console activity read', { role: 'activity', source: 'provider', live: false }, 'activity read'],
    ['a reconcile of its own record', { role: 'reconcile', scopeId: SCOPE, record: 'instance-1' }, 'reconcile call'],
    [
      'a message sent as the connection',
      { role: 'send', message: { from: { email: 'a@acme.example' }, to: [{ email: 'b@acme.example' }], subject: 's', html: '<p>h</p>', text: 't', attachments: [] } },
      'send call',
    ],
  ])('refuses %s (#3377): a vertical-defined connector declares none', async (_what, call, words) => {
    const { run, calls } = harness(def());
    const answer = await run({ ...call, provider: P, connection, state: [] });
    expect(answer).toEqual({ ok: false, refused: true, error: `${P}: a namespaced connector answers no ${words}`, uses: [], origin: 'unknown' });
    expect(calls).toEqual([]);
  });

  it('hands a connector that asks for it the session key, and never runs one without it (D-91)', async () => {
    let seen: { sessionKey?: string; connection: object } | undefined;
    const sweep = async (ctx: NonNullable<typeof seen>) => void (seen = ctx);
    const keyed = { ...sweepReq(), connection: { ...connection, sessionKey: 'k'.repeat(43) } };
    expect(await harness(def({ sessionKey: true, sweep })).run(keyed)).toMatchObject({ ok: true });
    expect(seen!.sessionKey).toBe('k'.repeat(43));
    expect(seen!.connection).not.toHaveProperty('sessionKey');
    seen = undefined;
    expect(await harness(def({ sessionKey: true, sweep })).run(sweepReq())).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/asks for a session key, and the call carried none/) });
    expect(seen).toBeUndefined();
    await harness(def({ sweep })).run(keyed);
    expect(seen).not.toHaveProperty('sessionKey');
  });

  it('binds through the hook, or refuses options a connector without one cannot take', async () => {
    const bindReq = (options: Record<string, unknown>) => ({ role: 'bind', provider: P, connection, scopeId: SCOPE, options });
    const hooked = harness(def({ bind: async (ctx, o) => ({ ...o, scope: ctx.scope.scopeId }) }));
    expect(await hooked.run(bindReq({ folder: '/in' }))).toMatchObject({ ok: true, result: { options: { folder: '/in', scope: SCOPE } } });
    const bare = harness(def());
    expect(await bare.run(bindReq({}))).toMatchObject({ ok: true, result: { options: {} } });
    expect(await bare.run(bindReq({ folder: '/in' }))).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/takes no binding options/) });
  });

  it('answers the text a connector gives for where a binding points, trimmed and cut, and none for a blank one (#4315)', async () => {
    const bindReq = { role: 'bind', provider: P, connection, scopeId: SCOPE, options: { folder: '/in' } };
    const labelled = (text: string) => harness(def({ bind: async (_ctx, o) => o, bindLabel: () => text }));
    expect((await labelled('  Inbox  ').run(bindReq)) as unknown).toMatchObject({ ok: true, result: { options: { folder: '/in' }, label: 'Inbox' } });
    expect(((await labelled('x'.repeat(250)).run(bindReq)) as { result: { label: string } }).result.label).toHaveLength(200);
    expect(((await labelled('   ').run(bindReq)) as { result: object }).result).not.toHaveProperty('label');
  });
});

describe('injectedConnector (Track D, #3476)', () => {
  const injectedFields = [{ key: 'password', label: 'Password', secret: true, sentTo: { hosts: ['api.docbox.example'] }, injectAs: { as: 'bearer' as const } }];

  it('declares credential: injected, and hands no hook a secret whatever the call carried', async () => {
    const seen: Record<string, string[]> = {};
    const typed: Record<string, string>[] = [];
    const c = injectedConnector({
      label: 'docbox',
      description: 'A document box.',
      fields: [{ key: 'region', label: 'Region', secret: false }, ...injectedFields],
      probeCandidate: async (values) => (typed.push({ ...values }), PROBED),
      probe: async (ctx) => ((seen.probe = Object.keys(ctx)), PROBED),
      sweep: async (ctx) => {
        seen.sweep = Object.keys(ctx);
        await ctx.land({ file: 'a.pdf' });
        return { landed: 1 };
      },
      sweepConnection: async (ctx) => ((seen.sweepConnection = Object.keys(ctx)), { scopes: [] }),
    });
    expect(defineConnectors({ [P]: c }).declarations()[0]).toMatchObject({ credential: 'injected', sweeps: true, sweepsConnection: true });
    const { run, calls } = harness(c);
    expect(await run({ role: 'probe-candidate', provider: P, secret: { region: 'eu', password: 'p', stray: 'x' } })).toMatchObject({ ok: true });
    expect(await run({ role: 'probe', provider: P, connection, state: [] })).toMatchObject({ ok: true });
    expect(await run({ role: 'sweep-connection', provider: P, connection, bindings: [binding], state: [] })).toMatchObject({ ok: true });
    expect(await run(sweepReq())).toMatchObject({ ok: true, result: { landed: 1 } });
    expect(typed).toEqual([{ region: 'eu' }]);
    for (const hook of ['probe', 'sweep', 'sweepConnection']) {
      expect(seen[hook]).toContain('connection');
      expect(seen[hook]).not.toContain('secret');
    }
    expect(calls).toEqual([['invoke', CONN, TENANT, SCOPE, 'docs/land', { file: 'a.pdf' }]]);
  });

  it('hands an ordinary connector the fields it does not have injected, and those alone (D-91)', async () => {
    const seen: unknown[] = [];
    const { run } = harness(
      def({
        fields: [...injectedFields, { key: 'signingKey', label: 'Signing key', secret: true, sentTo: { hosts: [] } }],
        probe: async (ctx) => (seen.push(ctx.secret), PROBED),
      }),
    );
    const carried = { ...connection, secret: { password: 'p', signingKey: 'k' } };
    expect(await run({ role: 'probe', provider: P, connection: carried, state: [] })).toMatchObject({ ok: true });
    expect(seen).toEqual([{ signingKey: 'k' }]);
  });

  it('refuses to declare a secret field that is not injected', () => {
    const c = defineConnectors({ [P]: injectedConnector({ label: 'docbox', description: 'A document box.', fields, ...probes }) });
    expect(() => c.declarations()).toThrow(/'password' declares no injectAs/);
  });

  it('carries an oauth declaration into the manifest (#4806)', () => {
    const oauth = { authorizeUrl: 'https://hub.example/authorize', tokenUrl: 'https://hub.example/token', scopes: ['repo'], accessField: 'accessToken' };
    const accessToken = { key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' as const } };
    const c = defineConnectors({ [P]: injectedConnector({ label: 'hub', description: 'A hub.', fields: [accessToken], oauth, ...probes }) });
    expect(c.declarations()[0]).toMatchObject({ credential: 'injected', oauth });
  });
});

describe('declareConnectorEvents', () => {
  // A stub host: a CP-less host's routing of the registration is the adapters' own suites'.
  it('registers each routed event under its provider, for routing only', async () => {
    const registered: { id: string; eventType: string; handler: () => Promise<void>; options: unknown }[] = [];
    const host = { registerConnector: (id: string, eventType: string, handler: never, options: unknown) => void registered.push({ id, eventType, handler, options }) };
    declareConnectorEvents(
      host,
      defineConnectors({ [P]: def({ events: ['documents.files-requested'], dispatch: async () => {} }), 'acme.quiet': def() }),
      { retry: { maxAttempts: 3 } },
    );
    expect(registered.map(({ id, eventType, options }) => ({ id, eventType, options }))).toEqual([
      { id: `${P}:documents.files-requested`, eventType: 'documents.files-requested', options: { maxAttempts: 3, provider: P } },
    ]);
    await expect(registered[0]!.handler()).rejects.toThrow(/routing only/);
  });
});

describe('mountPlatformSurface — the connector routes', () => {
  type Env = { PLATFORM_SECRET: string };
  const sweep = { role: 'sweep', provider: P, connection, binding, state: [] };
  const candidate = { role: 'probe-candidate', provider: P, secret: {} };
  const post = (path: string, body: unknown, headers: Record<string, string>, connectors?: ReturnType<typeof defineConnectors>) => {
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => ({}) as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
      connectors,
    });
    const init = { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
    return app.request(path, init, { PLATFORM_SECRET: 's' });
  };
  const authed = { [PLATFORM_SECRET_HEADER]: 's' };
  const connectors = defineConnectors({ [P]: def({ sweep: async () => { throw new Error('ran'); } }) });

  it.each([CONNECTOR_PROBE_PATH, CONNECTOR_CALL_PATH])('%s is behind the platform secret', async (path) => {
    expect((await post(path, candidate, {}, connectors)).status).toBe(403);
    expect((await post(path, candidate, { [PLATFORM_SECRET_HEADER]: 'nope' }, connectors)).status).toBe(403);
  });

  it.each([CONNECTOR_PROBE_PATH, CONNECTOR_CALL_PATH])('%s 501s a deployment that mounted no connectors', async (path) => {
    expect((await post(path, candidate, authed)).status).toBe(501);
  });

  it('serves a probe on the probe path', async () => {
    const served = await post(CONNECTOR_PROBE_PATH, candidate, authed, connectors);
    expect(await served.json()).toEqual({ ok: true, result: PROBE_ANSWER, state: [], uses: [] });
  });

  it.each([
    [CONNECTOR_CALL_PATH, candidate],
    [CONNECTOR_CALL_PATH, { role: 'sweep-connection', provider: P, connection, bindings: [binding], state: [] }],
    [CONNECTOR_PROBE_PATH, sweep],
  ])('%s refuses the other path\'s roles without running them', async (path, body) => {
    const res = await post(path, body, authed, connectors);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, refused: true, error: `${body.role} is not served on ${path}`, uses: [] });
  });
});

describe('presign (#4315)', () => {
  const request = { itemId: 'reports/q3.pdf', method: 'GET', expiresInSeconds: 60, respond: { contentType: 'application/pdf', contentDisposition: 'inline; filename="q3.pdf"' } };
  const presignReq = (over: Record<string, unknown> = {}) => ({ role: 'presign', provider: P, connection, scopeId: SCOPE, binding, request, state: [], ...over });
  const signed = { ok: true, resolved: { itemId: 'reports/q3.pdf', path: 'inbox/reports/q3.pdf', size: 10, contentType: 'application/pdf', etag: null }, url: 'https://s3.example.test/files/inbox/reports/q3.pdf?X-Amz-Signature=00', expiresAt: '2026-12-24T12:01:00.000Z' };

  it('declares the scheme and the URL style only when the connector signs, and refuses an injected connector that would', () => {
    const sign = async () => signed as never;
    expect(defineConnectors({ [P]: def({ presign: { scheme: 's3-sigv4', urlStyle: 'path', sign, sample: async () => null } }) }).declarations()[0]).toMatchObject({ presign: { scheme: 's3-sigv4', urlStyle: 'path' } });
    expect(defineConnectors({ [P]: def() }).declarations()[0]).not.toHaveProperty('presign');
    expect(() => defineConnectors({ [P]: { ...def({ presign: { scheme: 's3-sigv4', urlStyle: 'path', sign, sample: async () => null } }), credential: 'injected' } })).toThrow(/cannot sign read links/);
  });

  it('hands sign the connection, its secret and the scope and nothing it could call, and sends nothing', async () => {
    let seen: Record<string, unknown> | undefined;
    let sent = 0;
    const { run, calls } = harness(
      def({ presign: { scheme: 's3-sigv4', urlStyle: 'path', sign: async (ctx, r) => ((seen = { ...ctx, request: r }), signed as never), sample: async () => null } }),
      async () => { sent += 1; return { ok: true, status: 200 } as unknown as ConnectorResponse; },
    );
    expect(await run(presignReq())).toMatchObject({ ok: true, result: signed, uses: [] });
    expect(Object.keys(seen!).sort()).toEqual(['connection', 'request', 'scope', 'secret']);
    expect(seen).toMatchObject({ secret: { password: 'hunter2' }, scope: { tenantId: TENANT, scopeId: SCOPE, operation: 'docs/land', options: { folder: 'inbox' } }, request });
    expect(sent).toBe(0);
    expect(calls).toEqual([]);
  });

  it("passes the connector's refusal through, and refuses an answer outside the shape or a connector that does not sign", async () => {
    const answering = (answer: unknown) => harness(def({ presign: { scheme: 's3-sigv4', urlStyle: 'path', sign: async () => answer as never, sample: async () => null } })).run(presignReq());
    expect(await answering({ ok: false, refused: 'gone' })).toMatchObject({ ok: true, result: { ok: false, refused: 'gone' } });
    expect(await answering({ ...signed, extra: 'x' })).toMatchObject({ ok: false });
    expect(await answering({ ok: false, refused: 'teapot' })).toMatchObject({ ok: false });
    expect(await harness(def()).run(presignReq())).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/signs no read links/) });
    // Only a PUT-less read is asked for: anything else does not parse.
    expect(await harness(def()).run(presignReq({ request: { ...request, method: 'PUT' } }))).toMatchObject({ ok: false, refused: true });
  });

  it('hands sample fetch to list the folder and nothing it could land with, and answers one item or none', async () => {
    const sampleReq = { role: 'presign-sample', provider: P, connection, scopeId: SCOPE, binding, state: [] };
    let seen: string[] = [];
    let sent = 0;
    const sampling = (answer: unknown) =>
      harness(
        def({
          presign: {
            scheme: 's3-sigv4',
            urlStyle: 'path',
            sign: async () => signed as never,
            sample: async (ctx) => {
              seen = Object.keys(ctx).sort();
              await ctx.fetch('https://s3.example.test/files?list-type=2&prefix=inbox/&max-keys=5');
              return answer as never;
            },
          },
        }),
        async () => { sent += 1; return { ok: true, status: 200 } as unknown as ConnectorResponse; },
      ).run(sampleReq);
    expect(await sampling('reports/q3.pdf')).toMatchObject({ ok: true, result: { itemId: 'reports/q3.pdf' } });
    expect(seen).toEqual(['connection', 'fetch', 'scope', 'secret']);
    expect(sent).toBe(1);
    expect(await sampling(null)).toMatchObject({ ok: true, result: { itemId: null } });
    expect(await sampling('')).toMatchObject({ ok: false });
    expect(await sampling({ itemId: 'a' })).toMatchObject({ ok: false });
    expect(await harness(def()).run(sampleReq)).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/signs no read links/) });
  });

  it('runs a declared process task with fetch and no landing, declares the tasks, and refuses another task (§4.11)', async () => {
    const processReq = (task = 'extract-text') => ({ role: 'process', provider: P, connection, scopeId: SCOPE, binding, request: { itemId: 'reports/q3.pdf', task }, state: [] });
    const resolved = { itemId: 'reports/q3.pdf', path: 'inbox/reports/q3.pdf', size: 3, contentType: null, etag: null };
    let seen: string[] = [];
    let sent = 0;
    const processor = (answer: unknown) =>
      def({
        bind: async () => ({}),
        process: {
          tasks: ['extract-text'],
          run: async (ctx) => {
            seen = Object.keys(ctx).sort();
            await ctx.fetch('https://s3.example.test/files/inbox/reports/q3.pdf');
            return answer as never;
          },
        },
      });
    const answer = { ok: true, resolved, land: [{ itemId: 'reports/q3.pdf', text: 'q3' }] };
    const fetchOne = async () => { sent += 1; return { ok: true, status: 200 } as unknown as ConnectorResponse; };
    expect(await harness(processor(answer), fetchOne).run(processReq())).toMatchObject({ ok: true, result: answer });
    expect(seen).toEqual(['connection', 'fetch', 'scope', 'secret']);
    expect(sent).toBe(1);
    expect(defineConnectors({ [P]: processor(answer) }).declarations()[0]).toMatchObject({ process: { tasks: ['extract-text'] } });
    expect(defineConnectors({ [P]: def() }).declarations()[0]).not.toHaveProperty('process');
    expect(await harness(processor(answer)).run(processReq('thumbnail'))).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/no 'thumbnail' task/) });
    expect(await harness(processor({ ...answer, land: 'x' })).run(processReq())).toMatchObject({ ok: false });
    expect(await harness(def()).run(processReq())).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/processes no items/) });
  });
});

describe('webhook (#4806)', () => {
  const webhookFields = [
    { key: 'password', label: 'Password', secret: true, sentTo: { hosts: ['api.docbox.example'] } },
    { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } },
  ];
  const delivery = { id: 'd-1', scheme: 'github', receivedAt: '2026-12-24T12:00:00.000Z', headers: { 'x-github-event': 'push' }, body: '{"ref":"main"}' };
  const webhookReq = { role: 'webhook', provider: P, connection: { ...connection, secret: { password: 'p', signingSecret: 'whsec' } }, bindings: [binding], state: [], delivery };

  it('declares the scheme and the secret field, and hands the verified delivery to handle without the signing secret', async () => {
    let seen: unknown;
    const c = def({
      fields: webhookFields,
      webhook: {
        scheme: 'github',
        secretField: 'signingSecret',
        handle: async (ctx, d) => {
          seen = { secret: ctx.secret, bindings: ctx.bindings, body: d.body };
          return { scopes: [{ scopeId: SCOPE, land: [{ ref: JSON.parse(d.body).ref }] }] };
        },
      },
    });
    expect(defineConnectors({ [P]: c }).declarations()[0]).toMatchObject({ webhook: { scheme: 'github', secretField: 'signingSecret' } });
    const { run, calls } = harness(c);
    expect(await run(webhookReq)).toEqual({ ok: true, result: { scopes: [{ scopeId: SCOPE, land: [{ ref: 'main' }], state: [] }], more: false }, state: [], uses: [] });
    expect(seen).toEqual({ secret: { password: 'p' }, bindings: [{ scopeId: SCOPE, operation: 'docs/land', options: { folder: 'inbox' } }], body: '{"ref":"main"}' });
    expect(calls).toEqual([]); // the platform lands, not the connector
  });

  it('refuses a delivery that writes connector state: the sweep keeps the cursors', async () => {
    const { run } = harness(
      def({ fields: webhookFields, webhook: { scheme: 'github', secretField: 'signingSecret', handle: async (ctx) => (await ctx.state.put('cursor', 1), { scopes: [] }) } }),
    );
    expect(await run(webhookReq)).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/writes no connector state/) });
  });
});

describe('upload (#4315)', () => {
  const MiB = 1024 * 1024;
  const limits = { singlePutMaxBytes: 5 * 1024 * MiB, partMinBytes: 5 * MiB, partMaxBytes: 5 * 1024 * MiB, maxParts: 10_000, maxObjectBytes: 5 * 1024 * 1024 * MiB, uniformParts: true };
  const signing = { accessKeyId: 'accessKeyId', secretAccessKey: 'secretKey', region: 'region' };
  const unsigned = { scheme: 's3-sigv4' as const, urlStyle: 'path' as const, sign: async () => ({ ok: false, refused: 'unsupported' }) as never, sample: async () => null };
  const presign = { ...unsigned, signing };
  const fields = [
    { key: 'readKey', label: 'Read key', secret: true, sentTo: { hosts: [] } },
    { key: 'accessKeyId', label: 'Access key id', secret: true, sentTo: { hosts: [] }, injectAs: { as: 'sigv4' as const } },
    { key: 'secretKey', label: 'Secret key', secret: true, sentTo: { hosts: [] }, injectAs: { as: 'sigv4' as const } },
    { key: 'region', label: 'Region', secret: false },
  ];
  const upload = { limits, conditionalCreate: true };
  const start = { op: 'start', key: 'inbox/a.mov', size: 40 * MiB, contentType: 'video/mp4', plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 3 } };

  it('declares the limits and the presign scheme\'s signing fields, and refuses an upload with no key to sign it', () => {
    expect(defineConnectors({ [P]: def({ fields, presign, upload }) }).declarations()[0]).toMatchObject({ presign: { signing }, upload: { limits, conditionalCreate: true } });
    expect(defineConnectors({ [P]: def({ presign: unsigned }) }).declarations()[0]).not.toHaveProperty('upload');
    expect(() => defineConnectors({ [P]: def({ fields, upload }) })).toThrow(/defines upload but no presign/);
    expect(() => defineConnectors({ [P]: def({ fields, presign: unsigned, upload }) })).toThrow(/presign names no signing key/);
  });

  it('refuses upload code beside the signing fields: the platform signs and makes every step (§18)', () => {
    expect(() => defineConnectors({ [P]: def({ fields, presign, upload: { ...upload, start: async () => ({ ok: true, uploadId: 'u1' }) } as never }) })).toThrow(
      /defines upload code \(start\); an upload is signed by the platform/,
    );
  });

  it('answers no upload call: no connector code makes one', async () => {
    const { run } = harness(def({ fields, presign, upload }));
    expect(await run({ role: 'upload', provider: P, connection, scopeId: SCOPE, binding, request: start, state: [] })).toMatchObject({
      ok: false,
      refused: true,
      error: expect.stringMatching(/signed and made by the platform/),
    });
  });
});
