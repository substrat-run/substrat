import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, platformRequestId, principalId, scopeId, SEND_EMAIL_KIND, tenantId } from '@substrat-run/contracts';
import type { PlatformRequestOutcome } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { INTENT_CLAIM_MS, INTENT_CLAIM_PREFIX, INTENT_DONE_KEPT_MS, decideIntentClaim, type IntentClaimState } from '../src/intent-claim.js';
import worker, { PlatformDrainKickDO, claimIntentFor } from '../src/worker.js';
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
    await h.admin.setVerticalServing(actor, vertical, { versionId: ulid(), ref, doClasses: [], migrationTag: 'v1' });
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
    const bindings = {
      ...env, PLATFORM_SECRET: 'test-secret',
      EMAIL: { send: async (m: { subject: string }) => { sends.push(m.subject); await answerSend(); return { delivered: [], messageId: `m-${sends.length}` }; } },
      DISPATCH: {
        get: (script: string) => ({
          fetch: async (input: string | Request, init?: RequestInit) => {
            const request = new Request(input as string, init);
            const { pathname } = new URL(request.url);
            if (script !== ref) return new Response('not here', { status: 404 });
            if (pathname === '/internal/platform-requests/settle') {
              if (journal.loseSettle) return new Response('gone', { status: 503 });
              journal.settles.push(await request.json());
              journal.pending = false;
              return Response.json({ ok: true });
            }
            if (pathname !== '/internal/platform-requests') return new Response('not here', { status: 404 });
            journal.reads += 1;
            return Response.json({ requests: journal.pending ? [row] : [], next: null, pending: journal.pending ? 1 : 0 });
          },
        }),
      },
    };
    return {
      journal, sends, holdSend: (wait: () => Promise<void>) => (answerSend = wait),
      pass: () => worker.scheduled({} as ScheduledController, bindings as never),
      /** The drain a router kick, a scope wake or a broker asks for, run from the scope's own object. */
      kicked: () => runInDurableObject(objectOf(t, s), async (_i, state) => {
        const drain = new PlatformDrainKickDO(state, bindings as never);
        await state.storage.delete('state');
        await drain.kick(t, s, ['intents']);
        await state.storage.setAlarm(Date.now() + 60_000);
        await drain.alarm!();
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
