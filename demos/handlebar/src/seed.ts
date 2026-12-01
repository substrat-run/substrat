import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
  type Page,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import { ENTITY_GRANTS, MODULES, ROLES, permissions, portalPerms } from './provision.js';
import { DEV_PROVIDER, PERSONAS, PERSONA_PRINCIPALS } from './personas.js';
import { PRICE_LIST, TILLSTANDSRAPPORT } from './world.js';

/**
 * What ANY instance of this vertical has: one tenant, one scope, an owner.
 *
 * The boundary #31 blocker 3 is about. Everything in BikeShopWorld beyond these three is
 * the DEMO STORY, and a customer who instantiates the template must not receive
 * it. Separate types make that structural: `provisionHandlebar` cannot return a cast,
 * because its return type has no room for one.
 */
export interface HandlebarInstance {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The first workshop-admin — whoever provisioned it. */
  owner: PrincipalId;
}

/** The demo world: an instance, plus the cast and fixtures the story needs. */
export interface BikeShopWorld extends HandlebarInstance {
  t1: TenantId; // Kedja & Kugghjul Cykelverkstad AB
  t2: TenantId; // Trampolin Cykel AB (the attack perpetrator's shop)
  s1: ScopeId; // Söder workshop (Kedja & Kugghjul)
  s2: ScopeId; // Trampolin's workshop
  greta: PrincipalId; // workshop-admin, t1 tenant-level
  mans: PrincipalId; // mechanic @ s1
  lisbeth: PrincipalId; // portal user, Crescent owner
  otto: PrincipalId; // portal user, Bianchi owner
  rutger: PrincipalId; // workshop-admin @ t2 — the attacker
  lisbethId?: string; // customer Lisbeth Sandell
  ottoId?: string; // customer Otto Vinge
  crescentId?: string; // Lisbeth's bike
  bianchiId?: string; // Otto's bike
}

export { MODULES, ROLES, ENTITY_GRANTS, permissions };

export function buildBikeShopHost(dir: string): SqliteScopeHost {
  const host = new SqliteScopeHost({ dir, attachmentExtractors: defaultAttachmentExtractors(), permissions }); // default checker: the tuple engine
  for (const m of MODULES) host.registerModule(m);
  return host;
}

/** Idempotent: safe on every server start; demo data seeds only once. */
/**
 * Provision ONE instance of this vertical — what a customer gets (#31 blocker 3).
 *
 * Tenant, scope, entitlements, roles, identity pool, and an owner holding
 * `workshop-admin`. No cast, no fixtures, no second company. Idempotent, so it is
 * safe on every start and safe against an instance that already exists.
 *
 * This is the function an instantiate button calls.
 */
export async function provisionHandlebar(
  host: SqliteScopeHost,
  input: { tenantId: TenantId; scopeId: ScopeId; owner: PrincipalId; slug: string; name: string },
): Promise<HandlebarInstance> {
  const staff = platformActorId.parse(ulid());

  await host.admin.createTenant(staff, { id: input.tenantId, slug: input.slug, name: input.name });
  // K-23: a provider declares its topology before it may link an identity.
  await host.admin.registerIdentityPool(staff, {
    provider: 'better-auth',
    topology: 'central',
    tenantId: null,
  });
  // Entitlements (§4.3) are default-deny, so the SKU flags for the modules this
  // vertical runs must be granted before any of its operations resolve.
  for (const key of ['workorder', 'invoicing', 'protocol', 'notifications', 'handlebar']) {
    await host.admin.grantEntitlement(staff, input.tenantId, key);
  }
  await host.provisionScope(staff, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    jurisdiction: 'eu',
  });
  // Provisioning writes the row as `provisioning`; nothing may use the scope until
  // it is active (K-31). Here the platform and the vertical are the same process, so
  // the confirmation is immediate — hosted, it arrives from the vertical over a
  // separate call, which is the gap the state exists to make observable.
  await host.admin.activateScope(staff, input.tenantId, input.scopeId);
  for (const role of ROLES) await host.admin.defineRole(staff, input.tenantId, role);
  await host.admin.assignRole(staff, {
    principalId: input.owner,
    roleKey: 'workshop-admin',
    node: { tenantId: input.tenantId, scopeId: null },
  });

  return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner };
}

export async function seedBikeShop(host: SqliteScopeHost, dir: string): Promise<BikeShopWorld> {
  const castPath = join(dir, 'cast.json');
  const fresh = !existsSync(castPath);
  const raw: Record<string, string> = fresh
    ? {
        t1: ulid(), t2: ulid(), s1: ulid(), s2: ulid(),
        greta: ulid(), mans: ulid(), lisbeth: ulid(), otto: ulid(), rutger: ulid(),
        lisbethId: '', ottoId: '', crescentId: '', bianchiId: '',
      }
    : (JSON.parse(readFileSync(castPath, 'utf8')) as Record<string, string>);

  const world: BikeShopWorld = {
    tenantId: tenantId.parse(raw.t1),
    scopeId: scopeId.parse(raw.s1),
    owner: principalId.parse(raw.greta),
    t1: tenantId.parse(raw.t1), t2: tenantId.parse(raw.t2),
    s1: scopeId.parse(raw.s1), s2: scopeId.parse(raw.s2),
    greta: principalId.parse(raw.greta), mans: principalId.parse(raw.mans),
    lisbeth: principalId.parse(raw.lisbeth), otto: principalId.parse(raw.otto),
    rutger: principalId.parse(raw.rutger),
    lisbethId: raw.lisbethId ?? '', ottoId: raw.ottoId ?? '',
    crescentId: raw.crescentId ?? '', bianchiId: raw.bianchiId ?? '',
  };

  // Control-plane dev actor (control-plane.md §6): the platform actor is a local
  // stub; every admin mutation below is stamped with it in the audit trail.
  const staff = platformActorId.parse(ulid());

  // The real instance — everything a customer would get, and nothing else.
  await provisionHandlebar(host, {
    tenantId: world.t1,
    scopeId: world.s1,
    owner: world.greta,
    slug: 'kedja-kugghjul',
    name: 'Kedja & Kugghjul Cykelverkstad AB',
  });

  // ---------------------------------------------------------------------------
  // DEMO ONLY, below. A second workshop and an admin nobody hired, so the
  // scenario can watch the tenant boundary turn them away (#31 blocker 4). This
  // must never be reachable from provisioning: instantiating the template would
  // otherwise hand a customer a company they do not own with an admin account
  // they did not create — and since #71 that account has a working login.
  // ---------------------------------------------------------------------------
  await provisionHandlebar(host, {
    tenantId: world.t2,
    scopeId: world.s2,
    owner: world.rutger,
    slug: 'trampolin',
    name: 'Trampolin Cykel AB',
  });

  // The demo cast's extra roles. The two tenant-level admins were assigned by
  // provisioning; these are the rest of the story.
  await host.admin.assignRole(staff, { principalId: world.mans, roleKey: 'mechanic', node: { tenantId: world.t1, scopeId: world.s1 } });

  if (fresh) {
    const stub = await host.getScope(world.greta, world.t1, world.s1);
    const lisbeth = await stub.invoke<{ id: string }>('bike-shop/create-customer', {
      number: '2001', name: 'Lisbeth Sandell', phone: '070-123 45 67',
    });
    const otto = await stub.invoke<{ id: string }>('bike-shop/create-customer', {
      number: '2002', name: 'Otto Vinge',
    });
    const crescent = await stub.invoke<{ id: string }>('bike-shop/register-bike', {
      customerId: lisbeth.id, label: 'Crescent Elina 3-vxl', frameNo: 'CR-88412',
    });
    const bianchi = await stub.invoke<{ id: string }>('bike-shop/register-bike', {
      customerId: otto.id, label: 'Bianchi Oltre XR3',
    });
    for (const price of PRICE_LIST) await stub.invoke('bike-shop/upsert-price', price);

    world.lisbethId = lisbeth.id;
    world.ottoId = otto.id;
    world.crescentId = crescent.id;
    world.bianchiId = bianchi.id;
    writeFileSync(castPath, JSON.stringify(world, null, 2));
  }

  // The tillståndsrapport template (idempotent, outside `fresh` so existing
  // demo data gains it on restart): per-bike condition report, filled at
  // intake/during the repair, signed by the workshop, counter-signed by the
  // customer at pickup — 100% Handlebar content; only the invariants are
  // protocol machinery.
  const stub = await host.getScope(world.greta, world.t1, world.s1);
  const { entries: templates } = await stub.invoke<Page<{ key: string }>>('protocol/list-templates');
  if (!templates.some((t) => t.key === 'tillstandsrapport')) {
    await stub.invoke('protocol/define-template', TILLSTANDSRAPPORT);
  }

  // Portal grants (idempotent): the declared `customer` shape on each person's customer record,
  // with its holder marker (#2083) — see ENTITY_GRANTS.
  for (const [principal, customerId] of [
    [world.lisbeth, world.lisbethId],
    [world.otto, world.ottoId],
  ] as const) {
    if (!customerId) continue;
    await host.admin.grantEntityShape(staff, {
      principalId: principal,
      node: { tenantId: world.t1, scopeId: world.s1 },
      entity: { entityType: 'customer', entityId: customerId },
      permissions: portalPerms,
      grantedBy: world.greta,
    });
  }
  // ...and topped up to the shape as it is now, which is what a deployed install's reconcile does.
  await host.admin.reconcileEntityGrantShapes(staff, { tenantId: world.t1, scopeId: world.s1 }, ENTITY_GRANTS);

  // Where the workshop's staff hear about their repairs: each person's own persona address,
  // set as that person (a notification address is a preference nobody else may set). Only
  // where they have none, so existing demo data gains it on restart while an address a person
  // changed survives one, and a restart writes and announces nothing. The `.test` addresses
  // are placeholders; the dev server sends nothing.
  for (const persona of PERSONAS) {
    const key = PERSONA_PRINCIPALS[persona.sub];
    if (key !== 'greta' && key !== 'mans') continue;
    const self = await host.getScope(world[key], world.t1, world.s1);
    const { email } = await self.invoke<{ email: string | null }>('notifications/my-preferences', {});
    if (email === null) await self.invoke('notifications/set-my-address', { email: persona.email });
  }

  return world;
}

/**
 * Bind each dev persona's OIDC `sub` to the principal it already IS.
 *
 * Re-applied on every boot, not once: `seedBikeShop` short-circuits when `cast.json`
 * exists, so a link written into a `.data` that was later cleared would never be rewritten.
 * It is idempotent, so running it every time costs nothing.
 *
 * `scopeId` on the link is what carries a persona to its own node: Rutger resolves into
 * t2/s2 and everyone else into t1/s1, which is how the cross-tenant beat still works
 * without a persona table in the server. Nobody is auto-minted here — registering an email
 * does not make you staff at a bike workshop, and a subject with no link resolves to
 * nobody at all.
 */
export async function linkDevPersonas(host: SqliteScopeHost, world: BikeShopWorld): Promise<void> {
  const staff = platformActorId.parse(ulid());
  await host.admin.registerIdentityPool(staff, {
    provider: DEV_PROVIDER,
    topology: 'central',
    tenantId: null,
  });
  for (const persona of PERSONAS) {
    const key = PERSONA_PRINCIPALS[persona.sub];
    if (!key) continue;
    const home =
      key === 'rutger'
        ? { tenantId: world.t2, scopeId: world.s2 }
        : { tenantId: world.t1, scopeId: world.s1 };
    await host.admin.linkIdentity(staff, {
      provider: DEV_PROVIDER,
      externalId: persona.sub,
      principal: world[key],
      ...home,
    });
  }
}
