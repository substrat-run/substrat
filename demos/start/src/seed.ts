/**
 * The node seed the tests build on: two installs (`substrat` and `acme`), each with its roles,
 * its service accounts and the dev cast. Harness code, so node imports are fine here.
 *
 * Service accounts are seated as the door seats them in a worker: a fresh principal per role,
 * given that role by the platform's own assignment (`host.admin.assignRole`), which admits the
 * system-held `assistent` role and which no person's door would.
 */
import {
  platformActorId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { seatWorld, ulid, type Clock, type WorldSeat } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ENTITLEMENT_KEYS, MODULES, permissions, ROLES, SERVICE_ROLES, type ServiceRole } from './provision.js';
import { DEV_PROVIDER } from './personas.js';
import { WORLD } from './world.js';

export { ENTITY_GRANTS, MODULES, permissions, ROLES } from './provision.js';

export interface Install {
  tenantId: TenantId;
  scopeId: ScopeId;
  services: Record<ServiceRole, PrincipalId>;
}

export interface StartWorld {
  substrat: Install;
  acme: Install;
  stina: PrincipalId; // start-personal @ substrat
  ada: PrincipalId; // utkastagare @ substrat
  bo: PrincipalId; // utkastagare @ substrat
  rut: PrincipalId; // start-personal @ acme
}

/** A host over `dir`, registering `modules` (the decided limits unless a test passes its own), on `clock`. */
export function buildStartHost(dir: string, modules = MODULES, clock?: Clock, options: { purgeDue?: 'cadence' | 'event' } = {}): SqliteScopeHost {
  const host = new SqliteScopeHost({ dir, permissions: { ...permissions, modules }, ...(clock ? { clock } : {}), ...options });
  for (const m of modules) host.registerModule(m);
  return host;
}

async function provision(host: SqliteScopeHost, slug: string, name: string): Promise<Install> {
  const staff = platformActorId.parse(ulid());
  const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  await host.admin.createTenant(staff, { id: node.tenantId, slug, name });
  for (const key of ENTITLEMENT_KEYS) await host.admin.grantEntitlement(staff, node.tenantId, key);
  await host.provisionScope(staff, { ...node, jurisdiction: 'global' });
  await host.admin.activateScope(staff, node.tenantId, node.scopeId);
  for (const role of ROLES) await host.admin.defineRole(staff, node.tenantId, role);
  const services = {} as Record<ServiceRole, PrincipalId>;
  for (const role of SERVICE_ROLES) {
    const principal = ulid() as PrincipalId;
    await host.admin.assignRole(staff, { principalId: principal, roleKey: role, node });
    services[role] = principal;
  }
  return { ...node, services };
}

export async function seedStart(host: SqliteScopeHost): Promise<StartWorld> {
  const substrat = await provision(host, 'substrat', 'Substrat');
  const acme = await provision(host, 'acme', 'Acme');

  const staff = platformActorId.parse(ulid());
  await host.admin.registerIdentityPool(staff, { provider: DEV_PROVIDER, topology: 'central', tenantId: null });
  const seats = new Map<string, WorldSeat>();
  for (const [seat, install] of [
    ['home', substrat],
    ['elsewhere', acme],
  ] as const) {
    const seated = await seatWorld(host, {
      actor: staff,
      node: { tenantId: install.tenantId, scopeId: install.scopeId },
      provider: DEV_PROVIDER,
      world: WORLD,
      seat,
      build: true,
    });
    for (const [sub, at] of seated) seats.set(sub, at);
  }
  const principalOf = (sub: string): PrincipalId => {
    const at = seats.get(sub);
    if (!at) throw new Error(`seed: persona ${sub} was not seated`);
    return at.principal;
  };
  return {
    substrat,
    acme,
    stina: principalOf('dev|stina'),
    ada: principalOf('dev|ada'),
    bo: principalOf('dev|bo'),
    rut: principalOf('dev|rut'),
  };
}
