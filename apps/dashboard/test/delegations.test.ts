import { describe, expect, it } from 'vitest';
import { delegationGrants, scopeId, tenantId, type ManifestDelegation } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import {
  delegationGrantsFor,
  delegationsConverged,
  logDelegations,
  reconcileDelegations,
  runningDelegationsReader,
  runningPersonCallsReader,
  runningVersionReader,
} from '../src/delegations.js';
import type { DashboardAppRow } from '../src/module.js';
import { TenantNarrowedControlPlane } from '../src/authority.js';

/**
 * The dashboard's half of delegation (#3161): what a host app's running version declares,
 * turned into the grants its team auth-server holds. The issuer's half, which turns a delivery
 * into rows and refuses an exchange without one, is `demos/auth-server/src/delegations.ts`.
 */

const row = (over: Partial<DashboardAppRow>): DashboardAppRow =>
  ({
    id: ulid(),
    app_scope_id: scopeId.parse(ulid()),
    vertical_slug: 'notes',
    name: 'App',
    status: 'active',
    hostname: null,
    created_at: '2026-11-01T00:00:00.000Z',
    ...over,
  }) as DashboardAppRow;

const ISSUER_A = scopeId.parse(ulid());
const ISSUER_B = scopeId.parse(ulid());

describe('the grants a host declares', () => {
  it('resolves each slug to the one app of the team on the same issuer, and skips the rest', () => {
    const todo = row({ vertical_slug: 'acme/todo' });
    const crmA = row({ vertical_slug: 'crm' });
    const crmB = row({ vertical_slug: 'acme/crm' });
    const desk = row({ vertical_slug: 'desk' });
    const elsewhere = row({ vertical_slug: 'other/wiki' });
    const declared: ManifestDelegation[] = [
      { actor: 'todo', permissions: ['note:read', 'note:write'] as ManifestDelegation['permissions'], channels: ['peer'] },
      { actor: 'crm', permissions: ['note:read'] as ManifestDelegation['permissions'] },
      { actor: 'desk', permissions: ['note:read'] as ManifestDelegation['permissions'] },
      { actor: 'billing', permissions: ['note:read'] as ManifestDelegation['permissions'] },
      // Another tenant's pinned spelling is never this tenant's app.
      { actor: 'wiki', permissions: ['note:read'] as ManifestDelegation['permissions'] },
      // A second spelling of an app already granted: the issuer would refuse a set naming it twice.
      { actor: 'acme/todo', permissions: ['note:read'] as ManifestDelegation['permissions'] },
    ];
    const extraCrm = row({ vertical_slug: 'crm' });
    const { grants, skipped } = delegationGrantsFor({
      declared,
      hostIssuerScopeId: ISSUER_A,
      apps: [todo, crmA, crmB, extraCrm, desk, elsewhere, row({ vertical_slug: 'billing', status: 'provisioning' })],
      tenantSlug: 'acme',
      issuerOfApp: new Map([
        [todo.app_scope_id, ISSUER_A],
        [crmA.app_scope_id, ISSUER_A],
        [extraCrm.app_scope_id, ISSUER_A],
        [desk.app_scope_id, ISSUER_B],
      ]),
    });
    // The pinned `acme/todo` answers the bare slug; channels travel as declared.
    expect(grants).toEqual([{ actor: todo.app_scope_id, permissions: ['note:read', 'note:write'], channels: ['peer'] }]);
    expect(skipped).toEqual([
      // Two exact `crm` installs: which one is meant is not guessed (the pinned one loses to exact spellings).
      { actor: 'crm', reason: 'ambiguous', scopeIds: [crmA.app_scope_id, extraCrm.app_scope_id].sort() },
      { actor: 'desk', reason: 'other-issuer', scopeId: desk.app_scope_id },
      { actor: 'billing', reason: 'not-installed' },
      { actor: 'wiki', reason: 'not-installed' },
      { actor: 'acme/todo', reason: 'duplicate', scopeId: todo.app_scope_id },
    ]);
  });

  it('carries no channels when none were declared, which the issuer reads as mcp alone', () => {
    const todo = row({ vertical_slug: 'todo' });
    const { grants } = delegationGrantsFor({
      declared: [{ actor: 'todo', permissions: ['note:read'] as ManifestDelegation['permissions'] }],
      hostIssuerScopeId: ISSUER_A,
      apps: [todo],
      tenantSlug: null,
      issuerOfApp: new Map([[todo.app_scope_id, ISSUER_A]]),
    });
    expect(grants).toEqual([{ actor: todo.app_scope_id, permissions: ['note:read'] }]);
  });

  it("delivers the person's own keys as the form, which the issuer's grant schema admits (#3360)", () => {
    const todo = row({ vertical_slug: 'todo' });
    const { grants } = delegationGrantsFor({
      declared: [{ actor: 'todo', permissions: 'own', channels: ['mcp', 'peer'] }],
      hostIssuerScopeId: ISSUER_A,
      apps: [todo],
      tenantSlug: null,
      issuerOfApp: new Map([[todo.app_scope_id, ISSUER_A]]),
    });
    expect(grants).toEqual([{ actor: todo.app_scope_id, permissions: 'own', channels: ['mcp', 'peer'] }]);
    expect(delegationGrants.safeParse(grants).success).toBe(true);
  });
});

// D-89 (row 14): a delegation naming a contract reaches the installs a tenant bound to this host for it.
describe('the grants of a delegation through a contract', () => {
  it('grants each live install bound here for the contract on the same issuer, and names the contract when none is', () => {
    const CONTRACT = '@todo/lists@1';
    const notes = row({ vertical_slug: 'notes' });
    const otherIssuer = row({ vertical_slug: 'notes' });
    const failed = row({ vertical_slug: 'notes', status: 'failed' });
    const forOther = row({ vertical_slug: 'tags' });
    const declared = [{ contract: CONTRACT, permissions: ['list:contribute'], channels: ['peer'] }] as ManifestDelegation[];
    const base = {
      declared,
      hostIssuerScopeId: ISSUER_A,
      apps: [notes, otherIssuer, failed, forOther],
      tenantSlug: null,
      issuerOfApp: new Map([[notes.app_scope_id, ISSUER_A], [otherIssuer.app_scope_id, ISSUER_B], [forOther.app_scope_id, ISSUER_A]]),
    };
    const { grants, skipped } = delegationGrantsFor({
      ...base,
      boundTo: [
        { callerScopeId: notes.app_scope_id, contracts: [CONTRACT] },
        { callerScopeId: otherIssuer.app_scope_id, contracts: [CONTRACT] },
        { callerScopeId: failed.app_scope_id, contracts: [CONTRACT] },
        { callerScopeId: forOther.app_scope_id, contracts: ['@todo/other@1'] },
      ],
    });
    expect(grants).toEqual([{ actor: notes.app_scope_id, permissions: ['list:contribute'], channels: ['peer'] }]);
    expect(skipped).toEqual([{ actor: CONTRACT, reason: 'other-issuer', scopeId: otherIssuer.app_scope_id }]);
    expect(delegationGrantsFor({ ...base, boundTo: [] })).toEqual({ grants: [], skipped: [{ actor: CONTRACT, reason: 'not-bound' }] });
  });

  it('gives an install bound for two contracts one grant holding both keys, on the same channels only', () => {
    const notes = row({ vertical_slug: 'notes' });
    const declared = [
      { contract: '@todo/lists@1', permissions: ['list:contribute'], channels: ['peer'] },
      { contract: '@todo/people@1', permissions: ['person:read'], channels: ['peer'] },
      // A grant carries one channel set for all its keys: this one's key would reach `peer` unasked.
      { contract: '@todo/files@1', permissions: ['file:read'] },
    ] as ManifestDelegation[];
    const { grants, skipped } = delegationGrantsFor({
      declared,
      hostIssuerScopeId: ISSUER_A,
      apps: [notes],
      tenantSlug: null,
      issuerOfApp: new Map([[notes.app_scope_id, ISSUER_A]]),
      boundTo: [{ callerScopeId: notes.app_scope_id, contracts: ['@todo/lists@1', '@todo/people@1', '@todo/files@1'] }],
    });
    expect(grants).toEqual([{ actor: notes.app_scope_id, permissions: ['list:contribute', 'person:read'], channels: ['peer'] }]);
    expect(skipped).toEqual([{ actor: '@todo/files@1', reason: 'duplicate', scopeId: notes.app_scope_id }]);
  });
});

// D-89 (row 14 step 3-2): an offer's keys reach a bound install only when its running version uses the
// contract as the person; one using it as the app acts for nobody, and an unbound offer is no finding.
describe('the grants an offer implies', () => {
  it('grants a bound install that uses the contract as the person, and no other', () => {
    const CONTRACT = '@todo/people@1';
    const asPerson = row({ vertical_slug: 'notes' });
    const asApp = row({ vertical_slug: 'tags' });
    const offered = [{ contract: CONTRACT, permissions: ['person:read'], channels: ['peer'] }] as ManifestDelegation[];
    const input = {
      declared: [],
      offered,
      hostIssuerScopeId: ISSUER_A,
      apps: [asPerson, asApp],
      tenantSlug: null,
      issuerOfApp: new Map([[asPerson.app_scope_id, ISSUER_A], [asApp.app_scope_id, ISSUER_A]]),
      boundTo: [asPerson, asApp].map((a) => ({ callerScopeId: a.app_scope_id, contracts: [CONTRACT] })),
    };
    expect(delegationGrantsFor({ ...input, personUsesOf: new Map([[asPerson.app_scope_id, new Set([CONTRACT])]]) })).toEqual({
      grants: [{ actor: asPerson.app_scope_id, permissions: ['person:read'], channels: ['peer'] }],
      skipped: [],
    });
    expect(delegationGrantsFor(input)).toEqual({ grants: [], skipped: [] });
  });

  it('carries the same keys on both channels when an install is named and bound for them, and keeps apart keys that differ', () => {
    const CONTRACT = '@todo/people@1';
    const notes = row({ vertical_slug: 'notes' });
    const grantsFor = (named: string[]) =>
      delegationGrantsFor({
        declared: [{ actor: 'notes', permissions: named, channels: ['mcp'] }] as ManifestDelegation[],
        offered: [{ contract: CONTRACT, permissions: ['person:read'], channels: ['peer'] }] as ManifestDelegation[],
        hostIssuerScopeId: ISSUER_A,
        apps: [notes],
        tenantSlug: null,
        issuerOfApp: new Map([[notes.app_scope_id, ISSUER_A]]),
        boundTo: [{ callerScopeId: notes.app_scope_id, contracts: [CONTRACT] }],
        personUsesOf: new Map([[notes.app_scope_id, new Set([CONTRACT])]]),
      }).grants;
    expect(grantsFor(['person:read'])).toEqual([{ actor: notes.app_scope_id, permissions: ['person:read'], channels: ['mcp', 'peer'] }]);
    expect(grantsFor(['person:write'])).toEqual([{ actor: notes.app_scope_id, permissions: ['person:write'], channels: ['mcp'] }]);
  });
});

describe('the reconcile pass', () => {
  const issuerApp = row({ vertical_slug: 'auth-server', hostname: 'auth-acme.global.substrat.run' });
  const otherIssuer = row({ vertical_slug: 'auth-server', hostname: 'auth2-acme.global.substrat.run' });
  const isIssuer = (a: DashboardAppRow) => a.vertical_slug === 'auth-server';
  const READS: ManifestDelegation[] = [{ actor: 'todo', permissions: ['note:read'] as ManifestDelegation['permissions'] }];

  const world = (opts: { declared: Map<string, ManifestDelegation[] | null>; issuerOf: Map<string, string | null> }) => {
    const configured: Array<{ scopeId: string; key: string; value: string }> = [];
    const controlPlane = {
      listHostnames: async () => [],
      configureInstance: async (sid: string, entries: Array<{ key: string; value: string }>) => {
        for (const e of entries) configured.push({ scopeId: sid, ...e });
      },
    };
    return {
      configured,
      run: (apps: DashboardAppRow[]) =>
        reconcileDelegations({
          apps: [issuerApp, otherIssuer, ...apps],
          isIssuer,
          issuerOf: async (id) => opts.issuerOf.get(id) ?? null,
          declaredOf: async (a) => opts.declared.get(a.app_scope_id) ?? null,
          tenantSlug: null,
          controlPlane: controlPlane as never,
        }),
    };
  };

  it('grants when the actor is installed, revokes when it goes, and leaves an undeclared version alone', async () => {
    const notes = row({ vertical_slug: 'notes' });
    const todo = row({ vertical_slug: 'todo' });
    const legacy = row({ vertical_slug: 'ticket0' });
    const issuer = 'https://auth-acme.global.substrat.run';
    const w = world({
      declared: new Map([
        [notes.app_scope_id, READS],
        [todo.app_scope_id, []],
        [legacy.app_scope_id, null],
      ]),
      issuerOf: new Map([
        [notes.app_scope_id, issuer],
        [todo.app_scope_id, issuer],
        [legacy.app_scope_id, issuer],
      ]),
    });
    const key = `substrat:delegations:${notes.app_scope_id}`;

    const order = (cs: typeof w.configured) => [...cs].sort((a, b) => `${a.key}${a.scopeId}`.localeCompare(`${b.key}${b.scopeId}`));

    // The actor is installed: the host's set names it at its own issuer, and is `""` at the
    // team's other one (what an Identity change leaves behind). An app that declares nothing
    // is told so, which is what revokes a declaration a later version removed.
    const installed = await w.run([notes, todo, legacy]);
    expect(delegationsConverged(installed)).toBe(true);
    expect(order(w.configured)).toEqual(
      order([
        { scopeId: issuerApp.app_scope_id, key, value: JSON.stringify([{ actor: todo.app_scope_id, permissions: ['note:read'] }]) },
        { scopeId: otherIssuer.app_scope_id, key, value: '' },
        { scopeId: issuerApp.app_scope_id, key: `substrat:delegations:${todo.app_scope_id}`, value: '' },
        { scopeId: otherIssuer.app_scope_id, key: `substrat:delegations:${todo.app_scope_id}`, value: '' },
      ]),
    );

    // The actor is removed: the host's whole set is delivered without it.
    w.configured.length = 0;
    await w.run([notes, legacy]);
    expect(order(w.configured)).toEqual(
      order([
        { scopeId: issuerApp.app_scope_id, key, value: '' },
        { scopeId: otherIssuer.app_scope_id, key, value: '' },
      ]),
    );
  });

  it('grants nothing to an app on an issuer that is not a team auth-server, and says so once', async () => {
    const notes = row({ vertical_slug: 'notes' });
    const todo = row({ vertical_slug: 'todo' });
    const w = world({
      declared: new Map([[notes.app_scope_id, READS]]),
      issuerOf: new Map([
        [notes.app_scope_id, 'https://login.example.com'],
        [todo.app_scope_id, 'https://auth-acme.global.substrat.run'],
      ]),
    });
    const result = await w.run([notes, todo]);
    // Cleared at the team's auth-servers, in case it signed in at one before.
    expect(w.configured.map((c) => [c.scopeId, c.key, c.value]).sort()).toEqual(
      [issuerApp.app_scope_id, otherIssuer.app_scope_id].sort().map((sid) => [sid, `substrat:delegations:${notes.app_scope_id}`, '']),
    );
    const lines: string[] = [];
    const seen = new Set<string>();
    logDelegations('t', result, (m) => lines.push(m), seen);
    logDelegations('t', result, (m) => lines.push(m), seen);
    expect(lines).toEqual(['dashboard: delegations not delivered: the app does not sign in at a team auth-server']);
  });

  it('delivers nothing when an app\'s stored identity cannot be read, and does not converge', async () => {
    const notes = row({ vertical_slug: 'notes' });
    const configured: unknown[] = [];
    const result = await reconcileDelegations({
      apps: [issuerApp, notes],
      isIssuer,
      issuerOf: async () => {
        throw new Error('scope away');
      },
      declaredOf: async () => READS,
      tenantSlug: null,
      controlPlane: { listHostnames: async () => [], configureInstance: async (...a: unknown[]) => void configured.push(a) } as never,
    });
    expect(configured).toEqual([]);
    expect(result.unreadable).toEqual([notes.app_scope_id]);
    expect(delegationsConverged(result)).toBe(false);
  });
});

describe('the reconcile pass over offers', () => {
  const issuerApp = row({ vertical_slug: 'auth-server', hostname: 'auth-acme.global.substrat.run' });
  const ISSUER = 'https://auth-acme.global.substrat.run';
  const CONTRACT = '@todo/people@1';
  const todo = row({ vertical_slug: 'todo' });
  const notes = row({ vertical_slug: 'notes' });
  const pass = (
    personCallsOf: (a: DashboardAppRow) => Promise<{ offered: ManifestDelegation[]; personUses: string[] } | null>,
    declared: ManifestDelegation[] = [],
  ) => {
    const configured: Array<{ scopeId: string; key: string; value: string }> = [];
    const run = reconcileDelegations({
      apps: [issuerApp, todo, notes],
      isIssuer: (a) => a.vertical_slug === 'auth-server',
      issuerOf: async () => ISSUER,
      declaredOf: async (a) => (a.app_scope_id === todo.app_scope_id ? declared : []),
      boundTo: async (host) => (host === todo.app_scope_id ? [{ callerScopeId: notes.app_scope_id, contracts: [CONTRACT] }] : []),
      personCallsOf,
      tenantSlug: null,
      controlPlane: {
        listHostnames: async () => [],
        configureInstance: async (sid: string, entries: Array<{ key: string; value: string }>) => {
          for (const e of entries) configured.push({ scopeId: sid, ...e });
        },
      } as never,
    });
    return { configured, run };
  };
  const offered = [{ contract: CONTRACT, permissions: ['person:read'], channels: ['peer'] }] as ManifestDelegation[];

  it("grants the host's offer to a bound install whose running version uses it as the person", async () => {
    const { configured, run } = pass(async (a) =>
      a.app_scope_id === todo.app_scope_id ? { offered, personUses: [] } : { offered: [], personUses: [CONTRACT] },
    );
    expect(delegationsConverged(await run)).toBe(true);
    expect(configured.find((c) => c.key === `substrat:delegations:${todo.app_scope_id}`)?.value).toBe(
      JSON.stringify([{ actor: notes.app_scope_id, permissions: ['person:read'], channels: ['peer'] }]),
    );
  });

  it("delivers nothing for the host when a bound install's uses cannot be read, and does not converge", async () => {
    const { configured, run } = pass(async (a) => {
      if (a.app_scope_id === todo.app_scope_id) return { offered, personUses: [] };
      throw new Error('scope away');
    });
    const result = await run;
    expect(delegationsConverged(result)).toBe(false);
    expect(configured.filter((c) => c.key === `substrat:delegations:${todo.app_scope_id}`)).toEqual([]);
  });

  it("delivers the host's own grants when a bound install's app cannot be read by the team, giving it no offer's keys", async () => {
    const named = [{ actor: 'notes', permissions: ['item:read'], channels: ['peer'] }] as ManifestDelegation[];
    const { configured, run } = pass(async (a) => {
      if (a.app_scope_id === todo.app_scope_id) return { offered, personUses: [] };
      throw new ControlPlaneError(404, 'not found');
    }, named);
    // Notes is a host here too, and its own read is the one a 404 still stops; the pass over Todo converges.
    const todoOutcome = (await run).outcomes.find((o) => o.hostScopeId === todo.app_scope_id);
    expect(todoOutcome).toMatchObject({ readFailed: null, failed: [] });
    expect(configured.find((c) => c.key === `substrat:delegations:${todo.app_scope_id}`)?.value).toBe(
      JSON.stringify([{ actor: notes.app_scope_id, permissions: ['item:read'], channels: ['peer'] }]),
    );
  });
});

describe("the running version's declaration", () => {
  it('is the bound version, else prod, and none without either', async () => {
    const asked: string[] = [];
    const pinned = row({ vertical_slug: 'notes' });
    const following = row({ vertical_slug: 'notes' });
    const loose = row({ vertical_slug: 'wiki' });
    const read = runningDelegationsReader({
      releaseNotice: async () => null,
      boundVersionId: async (sid: string) => (sid === pinned.app_scope_id ? 'v1' : null),
      listChannels: async (slug: string) => (slug === 'notes' ? [{ channel: 'prod', versionId: 'v2' }] : []),
      versionDelegations: async (slug: string, v: string) => {
        asked.push(`${slug}@${v}`);
        return v === 'v1' ? [] : null;
      },
    } as never);
    expect(await read(pinned)).toEqual([]);
    expect(await read(following)).toBeNull();
    expect(await read(loose)).toBeNull();
    expect(asked).toEqual(['notes@v1', 'notes@v2']);
  });

  it("throws on a failed channel read of an app that follows prod, so a pass revokes nothing; a vertical it cannot see runs none", async () => {
    const app = row({ vertical_slug: 'notes' });
    const reader = (listChannels: (slug: string, onError?: string) => Promise<unknown>) =>
      runningVersionReader({ releaseNotice: async () => null, boundVersionId: async () => null, listChannels } as never)(app);
    await expect(reader(async (_s, onError) => (onError === 'throw' ? Promise.reject(new ControlPlaneError(503, 'down')) : []))).rejects.toThrow('down');
    await expect(reader(() => Promise.reject(new ControlPlaneError(404, 'not found')))).resolves.toBeNull();
    await expect(reader(async () => [{ channel: 'preview', versionId: 'v1' }])).resolves.toBeNull();
  });

  it('starts no prod read for an app pinned to a version, so a failing one cannot reject unawaited', async () => {
    let asked = 0;
    const read = runningVersionReader({
      releaseNotice: async () => null,
      boundVersionId: async () => 'v1',
      listChannels: async () => {
        asked += 1;
        throw new ControlPlaneError(503, 'down');
      },
    } as never);
    await expect(read(row({ vertical_slug: 'notes' }))).resolves.toBe('v1');
    expect(asked).toBe(0);
  });

  it("drops an offered row a delegation cannot carry, and keeps the version's others", async () => {
    const good = { contract: '@todo/people@1', permissions: ['person:read'], channels: ['peer'] };
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 'secret-token',
      tenantId: tenantId.parse(ulid()),
      fetch: (async () =>
        Response.json({ offerDelegations: [{ ...good, contract: '@Todo/people@1' }, good], personUses: [] })) as typeof fetch,
    });
    expect(await cp.versionPersonCalls('todo', 'v1')).toEqual({ offered: [good], personUses: [] });
  });

  it('is what the serving script runs when a rollback left the pointer ahead, and a failed notice read throws', async () => {
    const app = row({ vertical_slug: 'notes' });
    const reader = (releaseNotice: () => Promise<unknown>) =>
      runningVersionReader({ releaseNotice, boundVersionId: async () => 'v2', listChannels: async () => [] } as never)(app);
    await expect(reader(async () => ({ running: { versionId: 'v1' } }))).resolves.toBe('v1');
    await expect(reader(async () => ({ running: null }))).resolves.toBe('v2');
    await expect(reader(() => Promise.reject(new ControlPlaneError(503, 'down')))).rejects.toThrow('down');
  });

  it('asks which version an app runs once, for both of a pass\'s readers (D-89)', async () => {
    const app = row({ vertical_slug: 'notes' });
    let bound = 0;
    const cp = {
      releaseNotice: async () => null,
      boundVersionId: async () => (bound++, 'v1'),
      listChannels: async () => [],
      versionDelegations: async () => [],
      versionPersonCalls: async () => ({ offered: [], personUses: ['@todo/people@1'] }),
    } as never;
    const running = runningVersionReader(cp);
    expect(await runningDelegationsReader(cp, running)(app)).toEqual([]);
    expect(await runningPersonCallsReader(cp, running)(app)).toEqual({ offered: [], personUses: ['@todo/people@1'] });
    expect(bound).toBe(1);
  });
});
