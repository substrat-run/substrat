import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, platformRequestId, principalId, scopeId, SEND_EMAIL_KIND, tenantId } from '@substrat-run/contracts';
import type { PlatformRequestOutcome } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { INTENT_CLAIM_MS, INTENT_CLAIM_PREFIX, INTENT_DONE_KEPT_MS, decideIntentClaim, type IntentClaimState } from '../src/intent-claim.js';
import worker, { PlatformDrainKickDO, claimIntentFor } from '../src/worker.js';
import { RETURNED_KICK } from '../src/scope-wake.js';
import { warmControlPlane } from './do-warmup.js';

const actor = platformActorId.parse(ulid());
const objectOf = (t: string, s: string) => {
  const ns = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
  return ns.get(ns.idFromName(kickCoalescerName(t as never, s as never)));
};
const DONE: PlatformRequestOutcome = { status: 'done', result: { sent: true, messageId: 'm-1' } };

it('a claim holds until it ends, is done, or runs out', () => {
  const at = 1_000_000;
  const held: IntentClaimState = { at, holder: 'a' };
  expect(decideIntentClaim(undefined, at)).toEqual({ state: 'claimed' });
  expect(decideIntentClaim(held, at + INTENT_CLAIM_MS - 1)).toEqual({ state: 'running' });
  expect(decideIntentClaim(held, at + INTENT_CLAIM_MS)).toEqual({ state: 'claimed' });
  expect(decideIntentClaim({ ...held, done: DONE }, at + INTENT_CLAIM_MS)).toEqual({ state: 'done', outcome: DONE });
});

/** The claim at the real object, as each drain of one scope asks for it. */
describe("the claim at a scope's drain object", () => {
  const ask = () => {
    const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
    const request = { id: platformRequestId.parse(ulid()) };
    return { ctx, request, claim: () => claimIntentFor(env as never)(ctx, request) };
  };
  const ended = async (c: Awaited<ReturnType<ReturnType<typeof ask>['claim']>>, done: PlatformRequestOutcome | null) => {
    if (c.state !== 'claimed') throw new Error(`expected a claim, got ${c.state}`);
    await c.end(done);
  };

  it('a second drain is turned away until the first ends: run again after a failure, answered after a success', async () => {
    const { claim } = ask();
    const first = await claim();
    expect((await claim()).state).toBe('running');
    await ended(first, null);
    const second = await claim();
    await ended(second, DONE);
    expect(await claim()).toEqual({ state: 'done', outcome: DONE });
    // The first drain's late word does not undo what the second one kept.
    await ended(first, null);
    expect((await claim()).state).toBe('done');
  });

  it('drops claims past their keep, and no younger one', async () => {
    const { ctx, claim } = ask();
    const key = (n: number) => INTENT_CLAIM_PREFIX + String(n).padStart(26, '0');
    const object = objectOf(ctx.tenantId, ctx.scopeId);
    await runInDurableObject(object, async (_i, state) => {
      await state.storage.put(key(1), { at: Date.now() - INTENT_DONE_KEPT_MS - 1000, holder: 'x', done: DONE });
      await state.storage.put(key(2), { at: Date.now() - INTENT_DONE_KEPT_MS + 60_000, holder: 'x', done: DONE });
    });
    await claim();
    await runInDurableObject(object, async (_i, state) => {
      expect((await state.storage.get(key(1))) === undefined).toBe(true);
      expect((await state.storage.get(key(2))) === undefined).toBe(false);
    });
  });

  it('an object out of reach runs the intent unclaimed, and says so', async () => {
    const { ctx, request } = ask();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { PLATFORM_DRAIN_KICK: { idFromName: (n: string) => n, get: () => ({ claimIntent: async () => { throw new Error('down'); } }) } };
    expect((await claimIntentFor(broken as never)(ctx, request)).state).toBe('claimed');
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
});

/**
 * The defect: the scheduled pass and a kick's drain read the same pending mail, and both sent it before
 * either settled. Both drains are the worker's own, over one scope's journal, which a fake deployment holds.
 */
describe('one mail, two drains at once', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));
  afterEach(() => vi.restoreAllMocks());

  const world = async () => {
    const h = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const vertical = `mailer-${t.toLowerCase()}`;
    const ref = `${vertical}-serving`;
    await h.admin.createTenant(actor, { id: t, slug: `mail-${t.toLowerCase()}`, name: 'Mail' });
    await h.admin.registerVertical(actor, { slug: vertical, name: 'Mailer', source: 'cli' });
    await h.admin.setVerticalEmailSender(actor, vertical, true);
    const versionId = ulid();
    await h.admin.publishVersion(actor, {
      id: versionId, verticalSlug: vertical, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: ref, manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true }),
    });
    await h.admin.setVerticalServing(actor, vertical, { versionId, ref, doClasses: [], migrationTag: 'v1' });
    await h.provisionScope(actor, { tenantId: t, scopeId: s, vertical });
    await h.admin.activateScope(actor, t, s);

    const row = {
      id: platformRequestId.parse(ulid()), kind: SEND_EMAIL_KIND,
      payload: { to: 'ada@example.com', subject: 'Kvitto', html: '<p>Tack</p>', text: 'Tack' },
      requestedBy: principalId.parse(ulid()), impersonation: null, status: 'pending', attempts: 0,
      lastError: null, lastFailure: null, result: null, requestedAt: '2026-01-01T00:00:00.000Z', settledAt: null,
    };
    const journal = { pending: true, reads: 0, settles: [] as { status: string; result?: unknown }[], loseSettle: false };
    const sends: string[] = [];
    let answerSend = async () => {};
    const switches: Record<string, unknown> = {};
    const bindings = () => ({
      ...env, WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
      EMAIL: { send: async (m: { subject: string }) => { sends.push(m.subject); await answerSend(); return { delivered: [], messageId: `m-${sends.length}` }; } },
      DISPATCH: {
        get: (script: string) => ({
          fetch: async (input: string | Request, init?: RequestInit) => {
            const request = new Request(input as string, init);
            const { pathname } = new URL(request.url);
            if (script !== ref) return new Response('not here', { status: 404 });
            if (pathname === '/internal/platform-requests/settle') {
              if (journal.loseSettle) return new Response('gone', { status: 503 });
              const settled = (await request.json()) as { status: string; result?: unknown };
              journal.settles.push(settled);
              if (settled.status !== 'pending') journal.pending = false;
              return Response.json({ ok: true });
            }
            if (pathname !== '/internal/platform-requests') return new Response('not here', { status: 404 });
            journal.reads += 1;
            return Response.json({ requests: journal.pending ? [row] : [], next: null, pending: journal.pending ? 1 : 0 });
          },
        }),
      },
      ...switches,
    });
    return {
      t, s, vertical, switches, journal, sends, holdSend: (wait: () => Promise<void>) => (answerSend = wait),
      /** K-74: serve a version not recorded as handing a sweeper's report to the broker, so the app is no longer live. */
      serveWithoutHandOff: async () => {
        const id = ulid();
        await h.admin.publishVersion(actor, {
          id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: ref, manifestJson: JSON.stringify({ platformBroker: true }),
        });
        await h.admin.setVerticalServing(actor, vertical, { versionId: id, ref, doClasses: [], migrationTag: 'v1' });
      },
      pass: () => worker.scheduled({} as ScheduledController, bindings() as never),
      /** The drain a router kick, a scope wake or a broker asks for, run from the scope's own object. */
      kicked: (wants = ['intents']) => runInDurableObject(objectOf(t, s), async (_i, state) => {
        const drain = new PlatformDrainKickDO(state, bindings() as never);
        await state.storage.delete('state');
        await drain.kick(t, s, wants);
        await state.storage.setAlarm(Date.now() + 60_000);
        await drain.alarm!();
      }),
      /** The return the object keeps for what its drain left pending, and that return run now. */
      kept: () => runInDurableObject(objectOf(t, s), async (_i, state) => (await state.storage.get<{ later?: { at: number; wants: string[] } }>('state'))?.later),
      returns: () => runInDurableObject(objectOf(t, s), async (_i, state) => {
        const now = (await state.storage.get<{ later: { at: number } }>('state'))!;
        await state.storage.put('state', { ...now, lastStartedAt: 0, dirty: false, later: { ...now.later, at: Date.now() - 1 } });
        await new PlatformDrainKickDO(state, bindings() as never).alarm!();
      }),
    };
  };

  it('sends it once: the drain that comes second leaves the row to the one sending', async () => {
    const w = await world();
    let sent!: () => void;
    let release!: () => void;
    const sending = new Promise<void>((r) => (sent = r));
    const gate = new Promise<void>((r) => (release = r));
    w.holdSend(async () => { sent(); await gate; });
    const pass = w.pass();
    await sending;
    const readByPass = w.journal.reads;
    await w.kicked();
    expect(w.journal.reads).toBeGreaterThan(readByPass);
    expect(w.journal.settles).toEqual([]);
    release();
    await pass;
    expect(w.sends).toHaveLength(1);
    expect(w.journal.settles).toEqual([expect.objectContaining({ status: 'done', result: expect.objectContaining({ messageId: 'm-1' }) })]);
  });

  it('K-74: a pending intent of a quiet, retired scope outlives the broker’s eight attempts, and the scope’s own object still runs it', async () => {
    const w = await world();
    Object.assign(w.switches, { DELIVERY_DRAIN_RETIRED: 'all' });
    let up = false;
    w.holdSend(async () => { if (!up) throw new Error('the mail service is down'); });
    // The broker asks once. Nobody does after that: the scope raises nothing more, and the pass leaves it alone.
    await w.kicked(['intents', 'broker']);
    const attempts = 8; // the default delivery policy's, after which a broker gives up
    for (let tries = 1; tries <= attempts; tries++) {
      expect(w.journal.settles.map((s) => s.status)).toEqual(Array.from({ length: tries }, () => 'pending'));
      expect(await w.kept()).toMatchObject({ wants: ['intents', 'broker'] });
      await w.returns();
    }
    const sends = w.sends.length;
    await w.pass();
    expect(w.sends).toHaveLength(sends);

    up = true;
    await w.returns();
    expect(w.journal.settles.at(-1)).toMatchObject({ status: 'done' });
    expect(await w.kept()).toBeUndefined();
  });

  it('K-74: while the pass still runs an app’s old intents, the fifteen-minute returns spend none of their attempts', async () => {
    const w = await world();
    w.holdSend(async () => { throw new Error('the mail service is down'); });
    await w.kicked(['intents', 'broker']);
    const tried = [w.sends.length];
    for (let i = 0; i < 5; i++) {
      await w.returns();
      tried.push(w.sends.length);
    }
    // Once for the broker, then after 15 s, 1 min and 4 min.
    expect(tried).toEqual([1, 2, 3, 4, 4, 4]);
    await w.pass();
    expect(w.sends).toHaveLength(5);
    // It goes on looking, until nothing is left.
    expect(await w.kept()).toBeDefined();
    w.journal.pending = false;
    await w.returns();
    expect(await w.kept()).toBeUndefined();
  });

  it('a scope back from being held was told to stop asking, so its object runs what is left at every return', async () => {
    const w = await world();
    w.holdSend(async () => { throw new Error('the mail service is down'); });
    await w.kicked(['intents', 'broker', RETURNED_KICK]);
    for (let i = 0; i < 5; i++) await w.returns();
    expect(w.sends).toHaveLength(6);
  });

  it('K-74: a retired pass hands an overdue intent on, to an object that takes it once', async () => {
    const w = await world();
    const handed: string[][] = [];
    Object.assign(w.switches, {
      DELIVERY_DRAIN_RETIRED: 'all',
      PLATFORM_DRAIN_KICK: {
        idFromName: (n: string) => n,
        get: () => ({
          claimScheduledPass: async () => 'claimed', releaseScheduledPass: async () => {}, scopeWokeAt: async () => null,
          keepIntents: async (...ids: string[]) => { handed.push(ids); return true; },
        }),
      },
    });
    await w.pass();
    expect([w.sends, w.journal.settles, handed]).toEqual([[], [], [[w.t, w.s]]]);

    const asked = await runInDurableObject(objectOf(w.t, w.s), async (_i, state) => {
      const drain = new PlatformDrainKickDO(state, env as never);
      const kicks = vi.spyOn(drain, 'kick').mockResolvedValue('deferred');
      const first = await drain.keepIntents(w.t, w.s);
      await state.storage.put('state', { later: { at: 1, wants: [], returns: 0 } });
      const second = await drain.keepIntents(w.t, w.s);
      await state.storage.delete('state');
      return { first, second, kicks: kicks.mock.calls.map((c) => c[2]) };
    });
    expect(asked).toEqual({ first: true, second: false, kicks: [['intents', 'broker']] });
  });

  /** The pair `DELIVERY_DRAIN_RETIRED` names. */
  const retire = (w: Awaited<ReturnType<typeof world>>) => Object.assign(w.switches, { DELIVERY_DRAIN_RETIRED: `${w.t}:${w.vertical}` });
  /** A drain object that records what a retired pass hands it; taken away, the real one claims again. */
  const recordHandOffs = (w: Awaited<ReturnType<typeof world>>) => {
    const handed: string[][] = [];
    w.switches.PLATFORM_DRAIN_KICK = {
      idFromName: (n: string) => n,
      get: () => ({
        claimScheduledPass: async () => 'claimed', releaseScheduledPass: async () => {}, scopeWokeAt: async () => null,
        keepIntents: async (...ids: string[]) => { handed.push(ids); return true; },
      }),
    };
    return { handed, done: () => delete w.switches.PLATFORM_DRAIN_KICK };
  };

  it('K-74 hand-over: an app joins DELIVERY_DRAIN_RETIRED while the pass is sending its mail, and the broker’s kick sends none', async () => {
    const w = await world();
    let sent!: () => void;
    let release!: () => void;
    const sending = new Promise<void>((r) => (sent = r));
    const gate = new Promise<void>((r) => (release = r));
    w.holdSend(async () => { sent(); await gate; });
    const pass = w.pass(); // read before the switch: the drain is still the app's
    await sending;
    retire(w);
    await w.kicked(['intents', 'broker']);
    expect([w.sends.length, w.journal.settles]).toEqual([1, []]);
    release();
    await pass;
    await w.pass();
    await w.kicked(['intents', 'broker']);
    expect(w.sends).toHaveLength(1);
    expect(w.journal.settles).toEqual([expect.objectContaining({ status: 'done' })]);
  });

  it('K-74 hand-over: the pair is taken out of DELIVERY_DRAIN_RETIRED with an intent the broker could not deliver, and the pass sends it once', async () => {
    const w = await world();
    retire(w);
    const object = recordHandOffs(w);
    let up = false;
    w.holdSend(async () => { if (!up) throw new Error('the mail service is down'); });
    // Retired: the pass leaves it to the scope's object, and the broker's own try fails.
    await w.pass();
    expect([w.sends.length, object.handed]).toEqual([0, [[w.t, w.s]]]);
    object.done();
    await w.kicked(['intents', 'broker']);
    expect([w.sends.length, w.journal.settles.map((s) => s.status)]).toEqual([1, ['pending']]);
    // The way back: the drain's backstop returns at the next pass, and runs it.
    delete w.switches.DELIVERY_DRAIN_RETIRED;
    up = true;
    await w.pass();
    expect(w.journal.settles.map((s) => s.status)).toEqual(['pending', 'done']);
    // The broker's return finds it settled.
    await w.returns();
    expect(w.sends).toHaveLength(2);
    expect(w.journal.settles.map((s) => s.status)).toEqual(['pending', 'done']);
  });

  it('K-74: a drain no broker asked for leaves its pending intents to the pass', async () => {
    const w = await world();
    w.holdSend(async () => { throw new Error('the mail service is down'); });
    await w.kicked();
    expect(w.journal.settles).toEqual([expect.objectContaining({ status: 'pending' })]);
    expect(await w.kept()).toBeUndefined();
    // Nor does one asked for by the broker of an app that is not live any more.
    await w.serveWithoutHandOff();
    await w.kicked(['intents', 'broker']);
    expect(await w.kept()).toBeUndefined();
  });

  it('a send whose settle was lost is settled by the next drain, not sent again', async () => {
    const w = await world();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    w.journal.loseSettle = true;
    await w.kicked();
    expect([w.sends.length, w.journal.settles.length]).toEqual([1, 0]);
    w.journal.loseSettle = false;
    await w.kicked();
    expect(w.sends).toHaveLength(1);
    expect(w.journal.settles).toEqual([expect.objectContaining({ status: 'done', result: expect.objectContaining({ messageId: 'm-1' }) })]);
  });
});
