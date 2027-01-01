import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CONNECTOR_WEBHOOK_MAX_BODY_BYTES, connectionId, platformActorId, tenantId, verticalConnectorDeclaration, type ConnectionId } from '@substrat-run/contracts';
import {
  connectorWebhookResponse,
  countWebhookFault,
  enterConnectorWebhook,
  receiveConnectorWebhook,
  WebhookAdmission,
  WEBHOOK_ADMISSION_DEFAULTS,
  type VerticalConnectorDeps,
  type WebhookAdmissionOptions,
  type WebhookFaultCounter,
} from '../src/index.js';
import { markedWebhookPath } from '../src/connector-webhook-address.js';

/**
 * #4806: the limit on refused webhook calls holds across the worker's copies. Six admissions stand for six
 * copies, taking the calls in turn, over one stand-in for Cloudflare's rate-limit binding, which counts
 * exactly unless told to lag. What the real one does, and how many copies there are, no local test says.
 */
const COPIES = 6;
const BOX_KEY = new Uint8Array(32).fill(7);
const SECRET = 'whsec-test';
const START = Date.parse('2026-12-29T12:00:00.000Z');
const enc = new TextEncoder();
// A tenth of the production limit, in the copies and in the stand-in alike: every call is a signature,
// an address mark and a credential read. The default is asserted on its own below.
const PER_MINUTE = 12;
/** Five times the limit, and under it in each copy. */
const CALLS = 5 * PER_MINUTE;

let dir: string;
let host: SqliteScopeHost;
let signing: CryptoKey;
let n = 0;
/** Live connections of the tenant, one an app. */
let busy: ConnectionId;
let quiet: ConnectionId;
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const declare = (webhook: object | undefined) =>
  verticalConnectorDeclaration.parse({
    provider: 'acme.hub', label: 'Hub', description: 'A code host.', grants: [], events: [], sweeps: true, binds: false, dispatches: false,
    fields: [{ key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } }], webhook,
  });
const HOOK = declare({ scheme: 'github', secretField: 'signingSecret' });
let declaration = HOOK;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'webhook-shared-limit-'));
  host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
  signing = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  const connect = async (vertical: string) => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical, provider: 'acme.hub', label: 'Hub', scopes: [], secret: { signingSecret: SECRET } });
    return id;
  };
  [busy, quiet] = [await connect('app-one'), await connect('app-two')];
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  declaration = HOOK;
  vi.restoreAllMocks();
});

/** The stand-in: `lag` calls pass before a count that is over is said to be. */
function counterOf(at: { now: number }, lag = 0) {
  const asked: string[] = [];
  const counts = new Map<string, number>();
  const limit = async ({ key }: { key: string }) => {
    asked.push(key);
    const inMinute = `${key} ${Math.floor((at.now - START) / 60_000)}`;
    const count = (counts.get(inMinute) ?? 0) + 1;
    counts.set(inMinute, count);
    return { success: count <= PER_MINUTE + lag };
  };
  return { asked, limit };
}

interface Call { to?: ConnectionId; from?: string; good?: boolean; copy?: number; big?: 'declared' | 'read' }

/** The worker's copies, each call through what the control plane's route runs, the count after the answer as there. */
function copiesOver(counter: (at: { now: number }) => WebhookFaultCounter | undefined, options: { copies?: number; admission?: WebhookAdmissionOptions } = {}) {
  const at = { now: START };
  const shared = counter(at);
  const copies = Array.from({ length: options.copies ?? COPIES }, () => new WebhookAdmission({ perSourceAndConnectionPerMinute: PER_MINUTE, ...options.admission }));
  const lines: string[] = [];
  const deps: VerticalConnectorDeps = {
    host, actor: staff, now: () => new Date(at.now).toISOString(),
    resolve: async () => ({ declaration, target: { deploymentRef: 'ref', slug: 'app', tenantId: t, scopeId: null, hosts: [] } }),
    call: async () => ({ status: 200, body: { ok: true, result: { scopes: [], more: false }, state: [], uses: [] } }),
  };
  let turn = 0;
  const answered = async ({ to = busy, from = 'ip:203.0.113.7', good = false, copy, big }: Call) => {
    const admission = copies[copy ?? turn++ % copies.length]!;
    const body = enc.encode(`call ${n++}`);
    const signature = good ? [...new Uint8Array(await crypto.subtle.sign('HMAC', signing, body))].map((b) => b.toString(16).padStart(2, '0')).join('') : '0'.repeat(64);
    const call = { boxKey: BOX_KEY, address: (await markedWebhookPath(BOX_KEY, to)).split('/').at(-1), source: from, now: at.now };
    const entered = await enterConnectorWebhook(admission, call);
    if ('refused' in entered) return { ingress: entered.refused, counted: Promise.resolve() };
    const headers = new Headers({ 'x-hub-signature-256': `sha256=${signature}`, ...(big === 'declared' ? { 'content-length': String(CONNECTOR_WEBHOOK_MAX_BODY_BYTES + 1) } : {}) });
    const ingress = await receiveConnectorWebhook(deps, { ...entered, body: big === 'read' ? async () => 'too-large' : body, headers, admission });
    const counted = countWebhookFault(admission, shared, { source: from, connectionId: entered.connectionId, now: () => at.now }, ingress).then((line) => void (line !== null && lines.push(line)));
    return { ingress, counted };
  };
  /** `count` calls, `together` at a time; how many got each answer. */
  const send = async (count: number, call: Call = {}, { together = 1, wait = true } = {}) => {
    const statuses: Record<number, number> = {};
    for (let sent = 0; sent < count; sent += together) {
      const round = await Promise.all(Array.from({ length: Math.min(together, count - sent) }, () => answered(call)));
      if (wait) await Promise.all(round.map((r) => r.counted));
      for (const { ingress } of round) statuses[ingress.status] = (statuses[ingress.status] ?? 0) + 1;
    }
    return statuses;
  };
  return { at, lines, send, answered };
}
/** The copies over a stand-in the test can read. */
function world(lag?: number, options?: Parameters<typeof copiesOver>[1]) {
  let asked: string[] = [];
  const copies = copiesOver((at) => {
    const counter = counterOf(at, lag);
    asked = counter.asked;
    return counter;
  }, options);
  return { ...copies, asked: () => asked };
}
const HELD = { 404: PER_MINUTE + COPIES, 429: CALLS - PER_MINUTE - COPIES };

describe('the shared limit on refused webhook calls (#4806)', () => {
  it.each<[string, WebhookFaultCounter | undefined, boolean]>([
    ['no counter', undefined, true],
    ['a counter that throws', { limit: async () => { throw new Error('unavailable'); } }, true],
    ['a counter that never answers', { limit: () => new Promise(() => undefined) }, false],
  ])('with %s, leaves each copy its own limit and refuses nothing for it', async (_what, counter, wait) => {
    // The six together pass what one would refuse: what the shared count is for.
    expect(await copiesOver(() => counter).send(CALLS, {}, { wait })).toEqual({ 404: CALLS });
    expect(await copiesOver(() => counter, { copies: 1 }).send(PER_MINUTE + 5, {}, { wait })).toEqual({ 404: PER_MINUTE, 429: 5 });
  });

  it('stops one caller at one connection in every copy, says so once a copy, and touches no other connection, caller or verified call', async () => {
    const w = world();
    expect(await w.send(CALLS)).toEqual(HELD);
    // One line for each copy that stopped it. Neither they nor the keys hold the address's mark, and no line the caller's address.
    expect(w.lines).toHaveLength(COPIES);
    const mark = (await markedWebhookPath(BOX_KEY, busy)).split('.').at(-1)!;
    for (const line of w.lines) expect(line).toMatch(new RegExp(`^${busy}: `));
    expect(w.lines.join()).not.toContain('203.0.113.7');
    expect([...w.lines, ...w.asked()].join()).not.toContain(mark);
    // The other connection, and another caller at this one, each have a limit of their own.
    expect(await w.send(PER_MINUTE, { to: quiet })).toEqual({ 404: PER_MINUTE });
    expect(await w.send(PER_MINUTE, { from: 'ip:203.0.113.8' })).toEqual({ 404: PER_MINUTE });
    // The same caller's verified calls to the other connection never ask the counter. All in one copy, past
    // its own limit: a call that verifies gives its place back.
    const asked = w.asked().length;
    expect(await w.send(PER_MINUTE + 6, { to: quiet, good: true, copy: 0 })).toEqual({ 200: PER_MINUTE + 6 });
    expect(w.asked()).toHaveLength(asked);
  });

  it('gives way by the calls under way, and by what the counter lags', async () => {
    // Two calls a copy under way: a round that starts under the limit is judged whole.
    const together = 2 * COPIES;
    expect(await world().send(CALLS, {}, { together })).toEqual({ 404: PER_MINUTE + together, 429: CALLS - PER_MINUTE - together });
    const lag = 5;
    expect(await world(lag).send(CALLS)).toEqual({ 404: PER_MINUTE + lag + COPIES, 429: CALLS - PER_MINUTE - lag - COPIES });
  });

  it('says once that it stopped a caller, however many of its calls were being counted', async () => {
    let told = (): void => undefined;
    const answer = new Promise<{ success: boolean }>((r) => { told = () => r({ success: false }); });
    const w = copiesOver(() => ({ limit: () => answer }), { copies: 1 });
    const calls = await Promise.all([1, 2, 3].map(() => w.answered({})));
    told();
    await Promise.all(calls.map((c) => c.counted));
    expect(w.lines).toHaveLength(1);
  });

  it('answers for a connection that is gone as for a live one, asking the directory once a copy', async () => {
    const lookups = vi.spyOn(host.admin, 'connectionTenant');
    expect(await world().send(CALLS, { to: connectionId.parse(ulid()) })).toEqual(HELD);
    expect(lookups).toHaveBeenCalledTimes(COPIES);
  });

  it('asks the counter again after the stop, and opens with a new minute', async () => {
    const w = world();
    await w.send(CALLS);
    w.at.now = START + 31_000;
    expect(await w.send(2 * COPIES)).toEqual({ 404: COPIES, 429: COPIES });
    w.at.now = START + 62_000;
    expect(await w.send(1, { good: true })).toEqual({ 200: 1 });
    // As before, but the copy that just verified one judges all of its share, under its own limit.
    const itsRest = CALLS / COPIES - PER_MINUTE / COPIES - 1;
    expect(await w.send(CALLS)).toEqual({ 404: HELD[404] + itsRest, 429: HELD[429] - itsRest });
  });

  it('refuses a good call of a stopped caller, asking it to wait, except in a copy that verified one of theirs in the last ten minutes', async () => {
    const w = world();
    const one = async (call: Call) => connectorWebhookResponse((await w.answered({ good: true, ...call })).ingress);
    expect((await one({ copy: 1 })).status).toBe(200);
    expect((await one({ copy: 2, from: 'ip:203.0.113.8' })).status).toBe(200);
    w.at.now += 9 * 60_000;
    await w.send(CALLS);
    expect((await one({ copy: 1 })).status).toBe(200);
    for (const copy of [0, 2]) {
      const refused = await one({ copy });
      expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '60']);
    }
    // And the copy's own limit on what does not verify still holds for the caller it lets past,
    // and what it refuses them while they are stopped is not asked of the counter.
    const asked = w.asked().length;
    await w.send(PER_MINUTE, { copy: 1 });
    expect(w.asked()).toHaveLength(asked);
    expect((await one({ copy: 1 })).status).toBe(429);
    // Ten minutes after the last one verified, the copy has no reason to let it past.
    w.at.now += 10 * 60_000 + 1;
    await w.send(CALLS);
    expect((await one({ copy: 1 })).status).toBe(429);
  });

  it('counts a body that is too large, by its declared length or by what arrived', async () => {
    const w = world();
    for (const big of ['declared', 'read'] as const) {
      const { ingress, counted } = await w.answered({ big });
      await counted;
      expect(ingress.status).toBe(big === 'declared' ? 413 : 404);
    }
    expect(w.asked()).toHaveLength(2);
  });

  it('counts no refusal that is not the caller\'s fault', async () => {
    const w = world(0, { copies: 1, admission: { perConnectionPerMinute: 2 } });
    declaration = declare(undefined);
    expect(await w.send(3)).toEqual({ 404: 2, 429: 1 }); // a promote cures it; and a refusal of our own
    declaration = HOOK;
    w.at.now += 60_000;
    const open = vi.spyOn(host.admin, 'openConnection').mockRejectedValue(new Error('no key'));
    expect(await w.send(5)).toEqual({ 404: 5 });
    open.mockResolvedValue({ id: busy, secret: {}, expiresAt: null } as never);
    expect(await w.send(5)).toEqual({ 404: 5 });
    expect(w.asked()).toEqual([]);
    open.mockRestore();
    expect(await w.send(1)).toEqual({ 404: 1 });
    expect(w.asked()).toEqual([`ip:203.0.113.7 ${busy}`]);
  });

  it('times the stop from when it is recorded, however long the count took', async () => {
    const stopFor = WEBHOOK_ADMISSION_DEFAULTS.stopForMs;
    const w = copiesOver((at) => ({ limit: async () => { at.now += stopFor + 1; return { success: false }; } }), { copies: 1 });
    await w.send(1);
    w.at.now += stopFor - 1;
    expect(await w.send(1)).toEqual({ 429: 1 });
  });

  it('allows 120 unverified calls a minute from one source to one connection by default', () => {
    expect(WEBHOOK_ADMISSION_DEFAULTS.perSourceAndConnectionPerMinute).toBe(120);
    const admission = new WebhookAdmission();
    for (let i = 0; i < 120; i++) expect(admission.enter('a', 'c', START)).toBeDefined();
    expect(admission.enter('a', 'c', START)).toBeUndefined();
  });

  it('never shortens the time a verified call counts for, when an older call finishes last', () => {
    const { verifiedForMs } = WEBHOOK_ADMISSION_DEFAULTS;
    const admission = new WebhookAdmission();
    const older = admission.enter('a', 'c', START)!;
    admission.enter('a', 'c', START + 1_000)!.verified();
    older.verified();
    admission.stop('a', 'c', START + verifiedForMs);
    expect(admission.enter('a', 'c', START + verifiedForMs + 500)).toBeDefined();
  });

  it('forgets the oldest stop when it holds too many', () => {
    const admission = new WebhookAdmission({ maxKeys: 2 });
    for (const id of ['c1', 'c2', 'c3']) admission.stop('a', id, START);
    expect(['c1', 'c2', 'c3'].map((id) => admission.isStopped('a', id, START))).toEqual([false, true, true]);
    expect(admission.enter('a', 'c1', START)).toBeDefined();
  });
});
