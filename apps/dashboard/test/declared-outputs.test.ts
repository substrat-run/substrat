import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LIST_PAGE_MAX, orgId, pageSchema, principalId, scopeId, tenantId, platformActorId, type Page } from '@substrat-run/contracts';
import { WALK_PAGE_LIMIT } from '@substrat-run/control-plane-client';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MODULES, provisionDashboard, type DashboardNode } from '../src/index.js';
import { registerDashboardMembership } from '../src/membership.js';
import { dashboardOperations } from '../src/module.js';
import { allApps, appByScopeId, walkAll } from '../src/walk-all.js';

/**
 * The dashboard's declared outputs are real schemas (#2426), and its six list reads page.
 *
 * Before, every output was an opaque `z.custom` typed from the handler, which an
 * `instanceof z.ZodArray` check cannot see into, so the six reads that answered a bare
 * array got past `defineOperations`' #811 gate and answered the whole table. Here every
 * operation is driven once and its answer parsed with its declaration (a paged read's as a
 * page of its entry), and each list read is walked two rows at a time.
 */

type Scope = Awaited<ReturnType<SqliteScopeHost['getScope']>>;
type OpName = keyof typeof dashboardOperations;
const LIST_READS = [
  'dashboard/list-apps',
  'dashboard/app-events',
  'dashboard/install-steps',
  'dashboard/list-app-env',
  'dashboard/list-members',
  'dashboard/list-connect-links',
] as const satisfies readonly OpName[];

/** What a declaration says the operation answers: its output, or a page of it when it pages. */
function answerSchema(name: OpName): z.ZodType {
  const decl = dashboardOperations[name] as { output: z.ZodType; paged?: unknown };
  return decl.paged === undefined ? decl.output : pageSchema(decl.output);
}

describe('the dashboard’s declared outputs (#2426)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let node: DashboardNode;
  let own: Scope;
  const staff = platformActorId.parse(ulid());

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-declared-outputs-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    registerDashboardMembership(host);
    node = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner: principalId.parse(ulid()),
      slug: 'acme',
      name: 'Acme',
    });
    own = await host.getScope(node.principal, node.tenantId, node.scopeId);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('declares no opaque output: a `z.custom` hides a bare array from the #811 gate', () => {
    const opaque = Object.entries(dashboardOperations)
      .filter(([, decl]) => (decl.output as z.ZodType) instanceof z.ZodCustom)
      .map(([name]) => name);
    expect(opaque).toEqual([]);
    for (const name of LIST_READS) expect(dashboardOperations[name], name).toHaveProperty('paged');
  });

  it('every operation answers what it declares', async () => {
    const answered = new Set<string>();
    const call = async <T>(scope: Scope, name: OpName, input?: unknown): Promise<T> => {
      const result = await scope.invoke<T>(name, input);
      const parsed = answerSchema(name).safeParse(result);
      expect(parsed.error?.issues, name).toBeUndefined();
      answered.add(name);
      return result;
    };
    const app = scopeId.parse(ulid());
    const stuck = scopeId.parse(ulid());

    // -- apps
    await call(own, 'dashboard/provision-app', { appScopeId: app, verticalSlug: 'protocol', name: 'One' });
    await call(own, 'dashboard/record-install-step', { appScopeId: app, step: 'directory', seq: 0, status: 'running' });
    await call(own, 'dashboard/install-steps', { appScopeId: app });
    await call(own, 'dashboard/mark-app-active', { appScopeId: app, hostname: 'one.example.test', provisionResult: { clientId: 'c1' } });
    await call(own, 'dashboard/adopt-app', { appScopeId: scopeId.parse(ulid()), verticalSlug: 'acme/stickers', name: 'Stickers', hostname: null });
    await call(own, 'dashboard/update-app', { appScopeId: app, detail: '0.1 → 0.2' });
    await call(own, 'dashboard/reconcile-app-vertical', { appScopeId: app, verticalSlug: 'acme/protocol' });
    for (const name of [
      'dashboard/snapshot-app',
      'dashboard/delete-app-snapshot',
      'dashboard/export-app-data',
      'dashboard/restore-app-data',
      'dashboard/bind-app-hostname',
      'dashboard/unbind-app-hostname',
    ] as const) {
      await call(own, name, { appScopeId: app, detail: 'detail' });
    }
    for (const name of ['dashboard/authorize-scope-change', 'dashboard/authorize-findings-read', 'dashboard/authorize-findings-change', 'dashboard/authorize-restore', 'dashboard/authorize-rewind', 'dashboard/authorize-event-lake-read', 'dashboard/authorize-subject-access', 'dashboard/authorize-dead-letters', 'dashboard/authorize-support-grants', 'dashboard/authorize-publish', 'dashboard/authorize-egress-policy', 'dashboard/authorize-support-trace-read'] as const) {
      await call(own, name);
    }
    await call(own, 'dashboard/provision-app', { appScopeId: stuck, verticalSlug: 'protocol', name: 'Two' });
    await call(own, 'dashboard/resume-app', { appScopeId: stuck });
    await call(own, 'dashboard/mark-app-failed', { appScopeId: stuck, reason: 'boom' });
    await call(own, 'dashboard/app-events', { appScopeId: app });
    await call(own, 'dashboard/list-apps');
    await call(own, 'dashboard/delete-app', { appScopeId: stuck });

    // -- env + identity
    await call(own, 'dashboard/set-app-env', {
      appScopeId: app,
      modelKeys: [],
      entries: [{ key: 'PUBLIC_ORIGIN', value: 'https://one.example.test' }, { key: 'API_KEY', value: 'k', secret: true }],
    });
    await call(own, 'dashboard/list-app-env', { appScopeId: app });
    await call(own, 'dashboard/pending-install', { appScopeId: app });
    await call(own, 'dashboard/delete-app-env', { appScopeId: app, key: 'PUBLIC_ORIGIN' });
    await call(own, 'dashboard/set-app-auth', {
      appScopeId: app,
      config: { mode: 'oidc', issuer: 'https://issuer.example.test', clientId: 'client', clientSecret: 'secret' },
    });
    await call(own, 'dashboard/get-app-auth', { appScopeId: app });
    await call(own, 'dashboard/set-app-outside-clients', { appScopeId: app, clientIds: ['https://portal.example.test/oauth-client.json'] });
    await call(own, 'dashboard/get-app-outside-clients', { appScopeId: app });

    // -- team + members
    const org = orgId.parse(ulid());
    await host.admin.createOrg(staff, { id: org, tenantId: node.tenantId, slug: 'team', name: 'Acme' });
    await call(own, 'dashboard/init-team', { orgId: org, ownerEmail: 'owner@acme.test' });
    expect(await call<string | null>(own, 'dashboard/my-role')).toBe('owner');
    const { invitationId } = await call<{ invitationId: string }>(own, 'dashboard/invite-member', { email: 'jane@acme.test', roleKey: 'member' });
    const jane = principalId.parse(ulid());
    const janeScope = await host.getScope(jane, node.tenantId, node.scopeId);
    await call(janeScope, 'dashboard/preview-invite', { invitationId });
    await call(own, 'dashboard/invite-link', { invitationId });
    await call(own, 'dashboard/resend-invite', { invitationId });
    await call(janeScope, 'dashboard/accept-invite', { invitationId, identifier: 'jane@acme.test' });
    const roster = await call<Page<{ id: string; email: string }>>(own, 'dashboard/list-members');
    const kim = await call<{ invitationId: string }>(own, 'dashboard/invite-member', { email: 'kim@acme.test', roleKey: 'viewer' });
    await call(own, 'dashboard/revoke-invite', { invitationId: kim.invitationId });
    await call(own, 'dashboard/remove-member', { memberId: roster.entries.find((m) => m.email === 'jane@acme.test')!.id });

    // -- connections
    await call(own, 'dashboard/begin-connection', { provider: 'fortnox' });
    expect(await call<boolean>(own, 'dashboard/may-manage-integrations')).toBe(true);
    const link = await call<{ id: string }>(own, 'dashboard/mint-connect-link', { provider: 'fortnox', appScopeId: app });
    await call(own, 'dashboard/list-connect-links', { provider: 'fortnox' });
    await call(own, 'dashboard/consume-connect-link', { linkId: link.id, provider: 'fortnox', accountRef: '1', accountLabel: 'One AB' });
    await call(own, 'dashboard/restore-connect-link', { linkId: link.id });
    await call(own, 'dashboard/revoke-connect-link', { linkId: link.id });
    const github = { id: ulid(), account: 'acme', label: 'GitHub — acme', scopes: ['contents:read'], keyId: 'k', ciphertext: 'c', createdBy: 'p', createdAt: '2026-12-20T10:00:00.000Z', revokedAt: null };
    await call(own, 'dashboard/adopt-github-connections', { rows: [github] });
    await call(own, 'dashboard/github-connections', { ids: [github.id] });

    // -- AI-written text (#1749)
    await call(own, 'dashboard/explanation-budget');
    const reserved = await call<{ id: string }>(own, 'dashboard/reserve-explanation', { subject: 'finding:one' });
    await call(own, 'dashboard/settle-explanation', {
      id: reserved.id,
      outcome: 'filed',
      usage: { model: 'cloudflare:@cf/x', inputTokens: 1, outputTokens: 1, listUsd: null },
      filed: {
        digest: 'a'.repeat(64),
        text: 'Written.',
        provenance: { writtenAt: '2026-10-23T00:00:00.000Z', model: 'm', since: 's', until: 'u', sources: [{ kind: 'finding', count: null, href: null }], summary: '1 failure record' },
      },
    });
    await call(own, 'dashboard/get-explanation', { subject: 'finding:one' });

    // -- last, since they empty the roster
    await call(own, 'dashboard/delete-team');
    await call(own, 'dashboard/leave-self');

    expect([...answered].sort()).toEqual(Object.keys(dashboardOperations).sort());
  });

  it('refuses a cursor that no page handed out', async () => {
    await expect(own.invoke('dashboard/install-steps', { appScopeId: ulid(), cursor: 'no-separator' })).rejects.toThrow(/invalid cursor/);
    await expect(own.invoke('dashboard/list-apps', { cursor: `a\u0000b` })).rejects.toThrow(/invalid cursor/);
  });

  /**
   * Walk `name` two rows at a time and return the pages. The concatenation must equal one
   * page large enough to hold everything — no row skipped or repeated at a boundary — and
   * only the last page may say the walk is over.
   */
  async function byTwo<T>(name: OpName, input: Record<string, unknown> = {}): Promise<T[]> {
    const pages: Page<T>[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<T> = await own.invoke<Page<T>>(name, { ...input, limit: 2, ...(cursor === null ? {} : { cursor }) });
      expect(answerSchema(name).safeParse(page).error?.issues, name).toBeUndefined();
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor !== null && pages.length < 10);
    const rows = pages.flatMap((p) => p.entries);
    const whole = await own.invoke<Page<T>>(name, { ...input, limit: LIST_PAGE_MAX });
    expect(rows, name).toEqual(whole.entries);
    expect(whole.nextCursor).toBeNull();
    expect(pages.map((p) => p.entries.length), name).toEqual([2, 2, 1]);
    return rows;
  }

  const desc = (ids: string[]) => [...ids].sort().reverse();

  it('list-apps pages newest first, and honours an ascending walk', async () => {
    for (let i = 0; i < 5; i++) {
      await own.invoke('dashboard/provision-app', { appScopeId: ulid(), verticalSlug: 'protocol', name: `App ${i}` });
    }
    const rows = await byTwo<{ id: string }>('dashboard/list-apps');
    expect(rows.map((r) => r.id)).toEqual(desc(rows.map((r) => r.id)));
    const asc = await own.invoke<Page<{ id: string }>>('dashboard/list-apps', { order: 'asc' });
    expect(asc.entries.map((r) => r.id)).toEqual(rows.map((r) => r.id).reverse());
    // A call that names no page gets the default one, never the whole table.
    expect((await own.invoke<Page<unknown>>('dashboard/list-apps')).entries).toHaveLength(5);
  });

  /** `own`, counting every invoke made through it. */
  function counted() {
    const calls: Array<{ operation: string; input: unknown }> = [];
    const scope = {
      invoke: <O>(operation: string, input?: unknown): Promise<O> => {
        calls.push({ operation, input });
        return own.invoke<O>(operation, input);
      },
    };
    return { scope, calls };
  }

  it('appByScopeId finds one app in ONE invoke, however many apps the team has (#2437)', async () => {
    // More apps than one walk page, so a lookup by walking needs a second read to reach the oldest.
    const scopes = Array.from({ length: WALK_PAGE_LIMIT + 50 }, () => scopeId.parse(ulid()));
    for (const [i, appScopeId] of scopes.entries()) {
      await own.invoke('dashboard/provision-app', { appScopeId, verticalSlug: 'protocol', name: `App ${i}` });
    }
    const walked = counted();
    expect(await allApps(walked.scope)).toHaveLength(scopes.length);
    expect(walked.calls.length).toBeGreaterThan(1);

    // The oldest app is the last row of the newest-first walk: the worst case for a lookup that walks.
    for (const appScopeId of [scopes[0]!, scopes.at(-1)!]) {
      const lookup = counted();
      const row = await appByScopeId(lookup.scope, appScopeId);
      expect(row).toMatchObject({ app_scope_id: appScopeId, vertical_slug: 'protocol' });
      expect(lookup.calls).toHaveLength(1);
      expect(lookup.calls[0]).toMatchObject({ operation: 'dashboard/list-apps', input: { appScopeId } });
    }
  });

  it('a list-apps filter only narrows: another team’s, a deleted and an unknown scope id answer nothing', async () => {
    const mine = scopeId.parse(ulid());
    const gone = scopeId.parse(ulid());
    await own.invoke('dashboard/provision-app', { appScopeId: mine, verticalSlug: 'protocol', name: 'Mine' });
    await own.invoke('dashboard/provision-app', { appScopeId: gone, verticalSlug: 'protocol', name: 'Gone' });
    await own.invoke('dashboard/delete-app', { appScopeId: gone });

    const otherNode = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner: principalId.parse(ulid()),
      slug: 'other',
      name: 'Other',
    });
    const other = await host.getScope(otherNode.principal, otherNode.tenantId, otherNode.scopeId);
    const theirs = scopeId.parse(ulid());
    await other.invoke('dashboard/provision-app', { appScopeId: theirs, verticalSlug: 'protocol', name: 'Theirs' });

    const nothing = { entries: [], nextCursor: null };
    for (const appScopeId of [theirs, gone, scopeId.parse(ulid())]) {
      await expect(own.invoke('dashboard/list-apps', { appScopeId }), appScopeId).resolves.toEqual(nothing);
      await expect(appByScopeId(own, appScopeId), appScopeId).resolves.toBeUndefined();
    }
    // Positive twins: the same filter finds each team's own app, and nobody else's.
    await expect(appByScopeId(own, mine)).resolves.toMatchObject({ app_scope_id: mine });
    await expect(appByScopeId(other, theirs)).resolves.toMatchObject({ app_scope_id: theirs });
    await expect(appByScopeId(other, mine)).resolves.toBeUndefined();

    // An empty filter is refused by the read, and the helper never sends one: the absence of
    // the filter is the whole list, which a lookup must not turn into an answer.
    await expect(own.invoke('dashboard/list-apps', { appScopeId: '' })).rejects.toThrow();
    const none = counted();
    await expect(appByScopeId(none.scope, '')).resolves.toBeUndefined();
    await expect(appByScopeId(none.scope, undefined)).resolves.toBeUndefined();
    expect(none.calls).toEqual([]);

    // A bare call and an unfiltered page are unchanged (#2418): both answer the live apps.
    for (const input of [undefined, {}] as const) {
      const page = await own.invoke<Page<{ app_scope_id: string }>>('dashboard/list-apps', input);
      expect(page.entries.map((a) => a.app_scope_id)).toEqual([mine]);
    }
  });

  it('app-events pages newest first', async () => {
    const app = ulid();
    await own.invoke('dashboard/provision-app', { appScopeId: app, verticalSlug: 'protocol', name: 'One' });
    for (const detail of ['a', 'b', 'c', 'd']) await own.invoke('dashboard/update-app', { appScopeId: app, detail });
    const rows = await byTwo<{ id: string }>('dashboard/app-events', { appScopeId: app });
    expect(rows.map((r) => r.id)).toEqual(desc(rows.map((r) => r.id)));
  });

  it('install-steps pages in (seq, step) order: numerically, and through a tie at a page boundary', async () => {
    const app = ulid();
    // 9 before 10 only when seq compares as a number; c and d share a seq and fall either side of the first page.
    for (const [step, seq] of [['a', 10], ['b', 9], ['c', 2], ['d', 2], ['e', 0]] as const) {
      await own.invoke('dashboard/record-install-step', { appScopeId: app, step, seq, status: 'done' });
    }
    const rows = await byTwo<{ step: string }>('dashboard/install-steps', { appScopeId: app });
    expect(rows.map((r) => r.step)).toEqual(['e', 'c', 'd', 'b', 'a']);
  });

  it('record-install-step refuses a step name its own cursor could not carry', async () => {
    const app = ulid();
    const record = (step: string) =>
      own.invoke('dashboard/record-install-step', { appScopeId: app, step, seq: 0, status: 'done' });
    // NUL joins the cursor's halves; any control character is refused with it.
    for (const step of ['a\u0000b', 'line\nbreak', 'tab\there', 'del\u007f']) {
      await expect(record(step), JSON.stringify(step)).rejects.toThrow(/control characters/);
    }
    // Anything else is a name, and walks like one.
    await record('identité step');
    await record('a');
    const rows = await walkAll(own, 'dashboard/install-steps', { appScopeId: app });
    expect(rows.map((r) => r.step)).toEqual(['a', 'identité step']);
    const first = await own.invoke<Page<{ step: string }>>('dashboard/install-steps', { appScopeId: app, limit: 1 });
    const second = await own.invoke<Page<{ step: string }>>('dashboard/install-steps', {
      appScopeId: app,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.entries.map((r) => r.step)).toEqual(['identité step']);
  });

  it('list-app-env pages in key order', async () => {
    const app = ulid();
    await own.invoke('dashboard/set-app-env', {
      appScopeId: app,
      modelKeys: [],
      entries: ['E_KEY', 'B_KEY', 'D_KEY', 'A_KEY', 'C_KEY'].map((key) => ({ key, value: key.toLowerCase() })),
    });
    const rows = await byTwo<{ key: string }>('dashboard/list-app-env', { appScopeId: app });
    expect(rows.map((r) => r.key)).toEqual(['A_KEY', 'B_KEY', 'C_KEY', 'D_KEY', 'E_KEY']);
  });

  it('list-members pages newest first', async () => {
    const org = orgId.parse(ulid());
    await host.admin.createOrg(staff, { id: org, tenantId: node.tenantId, slug: 'team', name: 'Acme' });
    await own.invoke('dashboard/init-team', { orgId: org, ownerEmail: 'owner@acme.test' });
    for (const who of ['a', 'b', 'c', 'd']) await own.invoke('dashboard/invite-member', { email: `${who}@acme.test`, roleKey: 'viewer' });
    const rows = await byTwo<{ id: string }>('dashboard/list-members');
    expect(rows.map((r) => r.id)).toEqual(desc(rows.map((r) => r.id)));
  });

  it('list-connect-links pages newest first', async () => {
    for (let i = 0; i < 5; i++) await own.invoke('dashboard/mint-connect-link', { provider: 'fortnox', appScopeId: 'app-1' });
    const rows = await byTwo<{ id: string }>('dashboard/list-connect-links', { provider: 'fortnox' });
    expect(rows.map((r) => r.id)).toEqual(desc(rows.map((r) => r.id)));
  });
});

describe('walkAll', () => {
  it('sends the read its filters and the page, and no cursor at all on the first request', async () => {
    // `walkPages` (control-plane-client) owns the loop; what is the dashboard's is the request.
    const rows = Array.from({ length: WALK_PAGE_LIMIT + 1 }, (_, i) => String(i).padStart(3, '0'));
    const seen: Array<Record<string, unknown>> = [];
    const scope = {
      invoke: async <O>(_op: string, input?: unknown): Promise<O> => {
        const page = input as { limit: number; cursor?: string };
        seen.push(input as Record<string, unknown>);
        const from = page.cursor === undefined ? 0 : rows.indexOf(page.cursor) + 1;
        const entries = rows.slice(from, from + page.limit);
        return { entries, nextCursor: entries.length === page.limit ? entries.at(-1)! : null } as O;
      },
    };
    expect(await walkAll(scope, 'dashboard/app-events', { appScopeId: 'x' })).toEqual(rows);
    // A `null` cursor would be refused by the read's parse, so the first request names none.
    expect(seen).toEqual([
      { appScopeId: 'x', limit: WALK_PAGE_LIMIT },
      { appScopeId: 'x', limit: WALK_PAGE_LIMIT, cursor: rows[WALK_PAGE_LIMIT - 1] },
    ]);
  });
});
