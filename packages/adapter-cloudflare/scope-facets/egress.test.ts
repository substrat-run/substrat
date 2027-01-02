/**
 * #3476, #3466, owner decision 2026-12-08: a supervised scope's facet reaches the internet only
 * through the platform's egress gate, when its supervisor's `SUBSTRAT_FACET_EGRESS` is `gate`. The
 * gate judges on the static props its binding was given (the app, the version, the declared hosts);
 * the tenant reaches it as a claim the supervisor's exit writes from its pin, used for the log alone. In local workerd, through `EgressScopeDO` (fixture/worker.ts), whose gate
 * records what it would have sent instead of sending it.
 *
 * What it holds:
 *   - a declared host is sent, judged as the app's, with the pinned tenant claimed for the log and
 *     counted by no limiter, since a claim could spend another's, and the claim stripped before the call leaves;
 *   - a claim the bundle writes itself is replaced by the pin, and on a scope with no pin there is
 *     no claim at all;
 *   - each scope calls out as itself, whichever scope of its tenant called first;
 *   - an undeclared host and a platform host are refused, and nothing is sent.
 *
 * Every scope is fresh, and each call's URL carries its own id: storage and the recorded lists carry
 * across `it`s in this pool.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { EGRESS_CALLER_HEADER, EGRESS_CLAIMED_TENANT_HEADER } from '../src/egress-gate.js';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import {
  EGRESS_APP,
  EGRESS_DECLARED_HOST,
  EGRESS_PLATFORM_HOST,
  EGRESS_VERSION,
  gateForwarded,
  gateLimited,
  gateLines,
  platformHost,
  type FixtureEnv,
} from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const host = platformHost(e.EGRESS_SCOPE);
const owner = principalId.parse(ulid());

type Fetched = { status: number; body: string } | { error: string };
interface EgressStub {
  egressFetch(url: string, headers: Record<string, string>): Promise<Fetched>;
}
const stub = (s: ScopeId) => e.EGRESS_SCOPE.get(e.EGRESS_SCOPE.idFromName(s)) as DurableObjectStub & EgressStub;

/**
 * A scope as its provision leaves it, never invoked: the provision pinned its tenant, so a call made
 * inside its very first invocation already names it.
 */
async function pinnedScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

/** What the gate sent for the call to `path`: each call's path is its own id. */
const sentTo = (path: string) => gateForwarded.filter((f) => new URL(f.url).pathname === path);

describe("a supervised scope's facet reaches the internet only through the egress gate (#3476, #3466)", () => {
  it('sends a declared host as the app, with the pinned tenant claimed for the log only', async () => {
    const { t, s } = await pinnedScope();
    const path = `/${ulid()}`;
    const lines = gateLines.length;
    const limited = gateLimited.length;

    // The bundle claims another tenant and names another caller: the exit replaces both with the pin
    // and the scope the supervisor is named for (D-91), and the gate leaves the caller for the fence.
    const got = await stub(s).egressFetch(`https://${EGRESS_DECLARED_HOST}${path}`, {
      [EGRESS_CLAIMED_TENANT_HEADER]: 'another-tenant',
      [EGRESS_CALLER_HEADER]: JSON.stringify({ tenant: 'another-tenant', scope: 'another-scope' }),
    });

    expect(got).toEqual({ status: 200, body: 'sent' });
    expect(sentTo(path)).toEqual([{ url: `https://${EGRESS_DECLARED_HOST}${path}`, claimed: null, caller: JSON.stringify({ tenant: t, scope: s }) }]);
    expect(gateLines.slice(lines)).toEqual([
      {
        substrat: 'egress-gate',
        verdict: 'allowed',
        tenant: t,
        tenantClaimed: true,
        app: EGRESS_APP,
        version: EGRESS_VERSION,
        host: EGRESS_DECLARED_HOST,
        method: 'GET',
      },
    ]);
    expect(gateLimited.slice(limited)).toEqual([]);
  });

  it("names each scope itself after the install has called, so a preview, a fork and a child never go out as the install (D-91)", async () => {
    const { t, s: install } = await pinnedScope();
    const caller = async (s: ScopeId) => {
      const path = `/${ulid()}`;
      expect(await stub(s).egressFetch(`https://${EGRESS_DECLARED_HOST}${path}`, {})).toEqual({ status: 200, body: 'sent' });
      return sentTo(path).map((f) => JSON.parse(f.caller!) as unknown);
    };
    const provision = async (more: { parentScopeId?: ScopeId } = {}) => {
      const s = scopeId.parse(ulid());
      await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY, ...more });
      return s;
    };
    // The install loads first: an isolate it shared would keep naming it.
    expect(await caller(install)).toEqual([{ tenant: t, scope: install }]);

    const preview = await provision();
    const child = await provision({ parentScopeId: install });
    const fork = await provision();
    await host.restoreScopeLocal(fork, await host.exportScopeLocal(install), { tenantId: t, sourceScopeId: install });
    for (const s of [preview, fork, child]) expect(await caller(s)).toEqual([{ tenant: t, scope: s }]);
    expect(await caller(install)).toEqual([{ tenant: t, scope: install }]);
  });

  it("names each scope itself after the install has called, so a preview, a fork and a child never go out as the install (D-91)", async () => {
    const { t, s: install } = await pinnedScope();
    const caller = async (s: ScopeId) => {
      const path = `/${ulid()}`;
      expect(await stub(s).egressFetch(`https://${EGRESS_DECLARED_HOST}${path}`, {})).toEqual({ status: 200, body: 'sent' });
      return sentTo(path).map((f) => JSON.parse(f.caller!) as unknown);
    };
    const provision = async (more: { parentScopeId?: ScopeId } = {}) => {
      const s = scopeId.parse(ulid());
      await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY, ...more });
      return s;
    };
    // The install loads first: an isolate it shared would keep naming it.
    expect(await caller(install)).toEqual([{ tenant: t, scope: install }]);

    const preview = await provision();
    const child = await provision({ parentScopeId: install });
    const fork = await provision();
    await host.restoreScopeLocal(fork, await host.exportScopeLocal(install), { tenantId: t, sourceScopeId: install });
    for (const s of [preview, fork, child]) expect(await caller(s)).toEqual([{ tenant: t, scope: s }]);
    expect(await caller(install)).toEqual([{ tenant: t, scope: install }]);
  });

  it('refuses an undeclared host and a platform host, and sends neither', async () => {
    const { s } = await pinnedScope();
    for (const target of ['elsewhere.test', EGRESS_PLATFORM_HOST]) {
      const path = `/${ulid()}`;
      const got = await stub(s).egressFetch(`https://${target}${path}`, {});
      expect(got).toMatchObject({ status: 403 });
      expect(sentTo(path)).toEqual([]);
    }
  });

  it('claims no tenant and names no caller for a scope with no pin, whatever the bundle writes', async () => {
    const s = scopeId.parse(ulid());
    const path = `/${ulid()}`;
    const lines = gateLines.length;

    const got = await stub(s).egressFetch(`https://${EGRESS_DECLARED_HOST}${path}`, {
      [EGRESS_CLAIMED_TENANT_HEADER]: 'forged-tenant',
      [EGRESS_CALLER_HEADER]: JSON.stringify({ tenant: 'forged-tenant', scope: s }),
    });

    expect(got).toEqual({ status: 200, body: 'sent' });
    expect(sentTo(path)).toEqual([{ url: `https://${EGRESS_DECLARED_HOST}${path}`, claimed: null, caller: null }]);
    expect(gateLines.slice(lines)).toEqual([expect.objectContaining({ verdict: 'allowed', tenant: null, app: EGRESS_APP })]);
    expect(gateLines.slice(lines)[0]).not.toHaveProperty('tenantClaimed');
  });
});
