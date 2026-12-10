import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeSignIn } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { adoptScopeSignIn, signInReadinessPage } from '../src/sign-in-readiness.js';

/**
 * K-67 (W5b): which of an app's instances have a recorded sign-in, read by a person, a page at a time.
 * The app is listed in VERTICAL_STORE_CALL_PERSON only once no page names one missing.
 */
describe('POST /sign-in-records/readiness (K-67, W5b)', () => {
  const person = platformActorId.parse(ulid());
  const [tA, tB] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
  const [withRecord, without, suspended, archived, unreadable, otherApp] = Array.from({ length: 6 }, () => scopeId.parse(ulid()));
  const records = new Map<string, ScopeSignIn>([
    [withRecord, { issuer: 'https://auth.acme.test', clientId: 'app-client' }],
    [suspended, { issuer: 'https://auth.acme.test', clientId: 'app-client' }],
  ]);
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sign-in-readiness-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(person, { id: tA, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(person, { id: tB, slug: 'tenant-b', name: 'Tenant B' });
    const scopes: [typeof tA, typeof withRecord, string][] = [
      [tA, withRecord, 'demo-vert'],
      [tA, without, 'demo-vert'],
      [tB, suspended, 'demo-vert'],
      [tB, archived, 'demo-vert'],
      [tB, unreadable, 'demo-vert'],
      [tA, otherApp, 'other-vert'],
    ];
    for (const [t, s, vertical] of scopes) {
      await host.provisionScope(person, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(person, t, s);
    }
    await host.admin.suspendScope(person, tB, suspended);
    await host.admin.suspendScope(person, tB, archived);
    await host.admin.archiveScope(person, tB, archived);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const read = (body: unknown) =>
    app.request('/sign-in-records/readiness', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('answers 501 on a host that records no sign-ins', async () => {
    expect((await read({ vertical: 'demo-vert' })).status).toBe(501);
  });

  it('pages the app’s active and suspended scopes, counting those recorded and naming those missing or unread, never an issuer', async () => {
    Object.assign(host.admin, {
      scopeSignIn: async (_actor: unknown, _t: string, s: string) => {
        if (s === unreadable) throw new Error('not_found');
        return records.get(s) ?? null;
      },
    });
    try {
      const pages: { recorded: number; missing: { scopeId: string; status: string }[]; unread: { scopeId: string }[]; next: string | null }[] = [];
      let cursor: string | null = null;
      do {
        const res = await read({ vertical: 'demo-vert', limit: 2, ...(cursor ? { cursor } : {}) });
        expect(res.status).toBe(200);
        const page = (await res.json()) as (typeof pages)[number];
        pages.push(page);
        cursor = page.next;
      } while (cursor);
      // The archived scope and the other app's are not read.
      expect(pages.reduce((n, p) => n + p.recorded, 0)).toBe(2);
      expect(pages.flatMap((p) => p.missing.map((m) => [m.scopeId, m.status]))).toEqual([[without, 'active']]);
      expect(pages.flatMap((p) => p.unread.map((m) => m.scopeId))).toEqual([unreadable]);
      expect(JSON.stringify(pages)).not.toContain('auth.acme.test');
      // A limit past the page's bound is refused, not clamped.
      expect((await read({ vertical: 'demo-vert', limit: 51 })).status).toBe(400);
    } finally {
      delete (host.admin as { scopeSignIn?: unknown }).scopeSignIn;
    }
  });
});

it('names a child scope with no sign-in of its own apart from those missing one: its store calls go under its parent’s (K-64)', async () => {
  const [parent, child, recordedChild] = [1, 2, 3].map(() => scopeId.parse(ulid()));
  const scope = (id: typeof parent, parentScopeId: typeof parent | null) => ({ tenantId: 't', id, kind: 'install', status: 'active', parentScopeId });
  const page = await signInReadinessPage(
    {
      listScopes: async () => [scope(parent, null), scope(child, parent!), scope(recordedChild, parent!)],
      scopeSignIn: async (_a: unknown, _t: unknown, s: unknown) => (s === recordedChild ? { issuer: 'https://auth.acme.test', clientId: 'c' } : null),
    } as unknown as Parameters<typeof signInReadinessPage>[0],
    platformActorId.parse(ulid()),
    { vertical: 'demo-vert', limit: 5 },
  );
  expect(page).toMatchObject({ recorded: 1, missing: [{ scopeId: parent }], children: [{ scopeId: child }], unread: [] });
});

describe('adopting an instance’s own sign-in (K-67, W5b)', () => {
  const actor = platformActorId.parse(ulid());
  const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  const ISSUER = 'https://auth.acme.test';
  const auth = (over: Record<string, unknown> = {}) => [
    { key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: 'app-client', clientSecret: 'never-recorded', ...over }) },
  ];
  /**
   * A stand-in directory: what it records, whether a hold is free, a record another delivery makes just
   * after adoption's first look (`late`), and a hold taken tainted, which records none.
   */
  const world = (opts: { recorded?: ScopeSignIn | null; busy?: boolean; late?: ScopeSignIn; tainted?: boolean } = {}) => {
    const calls: string[] = [];
    let record: ScopeSignIn | null = opts.recorded ?? null;
    const admin = {
      scopeSignIn: async () => record,
      beginScopeSignIn: async (_a: unknown, _t: unknown, _s: unknown, _signIn: unknown, versionId?: string, options?: { unrecorded?: boolean }) => {
        // The other delivery recorded just before this hold was asked for.
        if (opts.late) record = opts.late;
        calls.push(`begin ${versionId} ${JSON.stringify(options)}`);
        return opts.busy || (options?.unrecorded && record !== null) ? null : 'hold-1';
      },
      recordScopeSignIn: async (_a: unknown, _t: unknown, _s: unknown, signIn: ScopeSignIn | null, hold?: string, versionId?: string) => {
        calls.push(`record ${JSON.stringify(signIn)} ${hold} ${versionId}`);
        record = opts.tainted ? null : signIn;
      },
      abandonScopeSignIn: async () => void calls.push('abandon'),
    } as unknown as HostAdmin;
    return { admin, calls, record: () => record };
  };
  const reading = (...answers: ({ key: string; value: string }[] | Error)[]) => {
    let i = 0;
    return async () => {
      const a = answers[Math.min(i++, answers.length - 1)]!;
      if (a instanceof Error) throw a;
      return a;
    };
  };
  const A = { issuer: ISSUER, clientId: 'app-client' };
  const B = { issuer: ISSUER, clientId: 'delivered-meanwhile' };
  const V = 'version-1';
  const begin = `begin ${V} {"unrecorded":true}`;
  const recordedA = `record ${JSON.stringify(A)} hold-1 ${V}`;
  // Letting go of the hold records none over none, never abandons it: a read cannot land late.
  const released = `record null hold-1 ${V}`;

  it.each([
    ['a scope with a record is left alone, unread', { recorded: { issuer: ISSUER, clientId: 'x' } }, reading(auth()), true, 'recorded-already', []],
    ['no deployment to read', {}, undefined, true, 'unreadable', []],
    ['a read that fails (a deployment that predates it answers 501)', {}, reading(new Error('501')), true, 'unreadable', []],
    ['no sign-in the router could verify against', {}, reading(auth({ mode: 'header' })), true, 'no-sign-in', []],
    ['no substrat:auth at all', {}, reading([]), true, 'no-sign-in', []],
    ['a dry run reads and writes nothing', {}, reading(auth()), false, 'would-record', []],
    ['applied: recorded under an unrecorded hold of the read version, issuer and client only', {}, reading(auth()), true, 'recorded', [begin, recordedA]],
    ['changed between the two reads: nothing recorded, the hold released', {}, reading(auth(), auth({ clientId: 'other' })), true, 'changed', [begin, released]],
    ['the second read fails: nothing recorded, the hold released', {}, reading(auth(), new Error('reset')), true, 'unreadable', [begin, released]],
    ['a delivery in progress holds the scope', { busy: true }, reading(auth()), true, 'busy', [begin]],
    ['a hold the directory took tainted records none: not answered as recorded', { tainted: true }, reading(auth()), true, 'not-recorded', [begin, recordedA]],
  ] as const)('%s', async (_name, opts, read, apply, outcome, calls) => {
    const w = world(opts);
    expect(await adoptScopeSignIn({ admin: w.admin, actor }, { ...at, versionId: V }, read, apply)).toBe(outcome);
    expect(w.calls).toEqual(calls);
  });

  it('a record another delivery made after the first look is left standing', async () => {
    const w = world({ late: B });
    expect(await adoptScopeSignIn({ admin: w.admin, actor }, { ...at, versionId: V }, reading(auth()), true)).toBe('recorded-already');
    expect(w.calls).toEqual([begin]);
    expect(w.record()).toEqual(B);
  });
});

describe('POST /sign-in-records/adopt (K-67, W5b)', () => {
  const person = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const [holds, holdsNone] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
  const records = new Map<string, ScopeSignIn | null>();
  const value = JSON.stringify({ mode: 'oidc', issuer: 'https://auth.acme.test', clientId: 'app-client', clientSecret: 'never-recorded' });
  let dir: string;
  let host: SqliteScopeHost;
  const planes = {} as Record<'on' | 'off', ReturnType<typeof createControlPlaneApi>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sign-in-adopt-'));
    host = new SqliteScopeHost({ dir });
    // The pure host records no sign-in: stand the directory's three calls in.
    Object.assign(host.admin, {
      scopeSignIn: async (_a: unknown, _t: string, s: string) => records.get(s) ?? null,
      beginScopeSignIn: async () => 'hold',
      recordScopeSignIn: async (_a: unknown, _t: string, s: string, signIn: ScopeSignIn | null) => void records.set(s, signIn),
    });
    const vertical = {
      readPreviewConfig: async (input: { scopeId: string; keys: string[] }) =>
        input.scopeId === holds && input.keys.includes('substrat:auth') ? [{ key: 'substrat:auth', value }] : [],
    } as unknown as VerticalClient;
    for (const on of [true, false]) {
      planes[on ? 'on' : 'off'] = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
        verticals: { 'demo-vert': vertical },
        recordSignIns: on,
      });
    }
    await host.admin.createTenant(person, { id: t, slug: 'acme', name: 'Acme' });
    for (const s of [holds, holdsNone]) {
      await host.provisionScope(person, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
      await host.admin.activateScope(person, t, s);
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const adopt = (plane: 'on' | 'off', body: unknown) =>
    planes[plane].request('/sign-in-records/adopt', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const outcomes = async (res: Response) => {
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('never-recorded');
    return Object.fromEntries((JSON.parse(text) as { scopes: { scopeId: string; outcome: string }[] }).scopes.map((s) => [s.scopeId, s.outcome]));
  };

  it('is dry by default; applied, it records what the instance holds and only that; refused while recording is off', async () => {
    expect((await adopt('off', { vertical: 'demo-vert', apply: true })).status).toBe(409);
    expect(await outcomes(await adopt('on', { vertical: 'demo-vert' }))).toEqual({ [holds]: 'would-record', [holdsNone]: 'no-sign-in' });
    expect(records.size).toBe(0);
    expect(await outcomes(await adopt('on', { vertical: 'demo-vert', apply: true }))).toEqual({ [holds]: 'recorded', [holdsNone]: 'no-sign-in' });
    expect([...records]).toEqual([[holds, { issuer: 'https://auth.acme.test', clientId: 'app-client' }]]);
    expect(await outcomes(await adopt('on', { vertical: 'demo-vert', apply: true }))).toEqual({ [holds]: 'recorded-already', [holdsNone]: 'no-sign-in' });
  });
});
