import {
  platformActorId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { seatWorld, ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ENTITLEMENT_KEYS, MODULES, permissions, ROLES } from './provision.js';
import { DEV_PROVIDER } from './personas.js';
import { WORLD } from './world.js';

// The provisioning surface (modules, roles) lives in provision.ts — node-free, so the worker
// bundles it and `substrat push` reads it. Re-exported for callers that treat seed.ts as the front door.
export { MODULES, permissions, ROLES } from './provision.js';

// ============================================================================
// The seeded world for the node harness and the scenario: one tenant with one active scope,
// its role table, and the cast from `src/world.ts` seated in it.
// ============================================================================

export interface AppWorld {
  tenant: TenantId;
  scope: ScopeId;
  ada: PrincipalId; // owner
  bo: PrincipalId; // signed in, holds no role
}

export function buildHost(dir: string): SqliteScopeHost {
  const host = new SqliteScopeHost({ dir, permissions });
  for (const m of MODULES) host.registerModule(m);
  return host;
}

export async function seedApp(host: SqliteScopeHost): Promise<AppWorld> {
  const staff = platformActorId.parse(ulid());
  const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  await host.admin.createTenant(staff, { id: node.tenantId, slug: 'acme', name: 'Acme' });
  // Entitlements are default-deny: the key of each module the app runs is granted before any of its operations resolve.
  for (const key of ENTITLEMENT_KEYS) await host.admin.grantEntitlement(staff, node.tenantId, key);
  await host.provisionScope(staff, { ...node, jurisdiction: 'global' });
  await host.admin.activateScope(staff, node.tenantId, node.scopeId);
  for (const role of ROLES) await host.admin.defineRole(staff, node.tenantId, role);
  await host.admin.registerIdentityPool(staff, { provider: DEV_PROVIDER, topology: 'central', tenantId: null });
  const seated = await seatWorld(host, { actor: staff, node, provider: DEV_PROVIDER, world: WORLD, seat: 'home', build: true });
  const principalOf = (sub: string): PrincipalId => {
    const at = seated.get(sub);
    if (!at) throw new Error(`seed: persona ${sub} was not seated`);
    return at.principal;
  };
  return { tenant: node.tenantId, scope: node.scopeId, ada: principalOf('dev|ada'), bo: principalOf('dev|bo') };
}
