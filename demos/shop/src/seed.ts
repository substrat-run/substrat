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
} from '@substrat-run/contracts';
import { ulid, type Clock } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import { ENTITY_GRANTS, MODULES, ROLES, permissions, portalPerms } from './provision.js';
import { stockTheShop } from './world.js';
import { PERSONA_PRINCIPALS } from './personas.js';

/**
 * What ANY instance of this vertical has: one tenant, one scope, an owner.
 *
 * The boundary #31 blocker 3 is about. Everything in ShopWorld beyond these three is
 * the DEMO STORY, and a customer who instantiates the template must not receive
 * it. Separate types make that structural: `provisionShop` cannot return a cast,
 * because its return type has no room for one.
 */
export interface ShopInstance {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The first shop-admin — whoever provisioned it. */
  owner: PrincipalId;
}

/** The demo world: an instance, plus the cast and fixtures the story needs. */
export interface ShopWorld extends ShopInstance {
  t1: TenantId; // Kallkälla Kaffe AB
  t2: TenantId; // Bönfeber Rosteri AB (the attack victim owner)
  s1: ScopeId; // Kallkälla web shop
  s2: ScopeId; // Bönfeber web shop
  astrid: PrincipalId; // shop-admin (tenant-level)
  gustav: PrincipalId; // warehouse @ s1
  elin: PrincipalId; // customer-shopper (Café Pascal)
  otto: PrincipalId; // customer-shopper (Kontoret Otto)
  guest: PrincipalId; // anonymous shopper — no order grant
  public: PrincipalId; // browse-only fallback for not-logged-in visitors
  rurik: PrincipalId; // shop-admin @ t2 — the attacker
  elinCustomerId?: string;
  ottoCustomerId?: string;
  microLotVariantId?: string; // Gichichi AA 250 g — on_hand 1 (the oversell beat)
  chelbesaVariantId?: string; // Chelbesa 250 g — the TTL-release beat
}

export { MODULES, ROLES, ENTITY_GRANTS, permissions, portalPerms };

/**
 * `clock` is the #812 seam: absent, the host reads the wall clock, which is every
 * dev and production path. A test hands one in to make elapsed time an assertion
 * rather than a `setTimeout` — see `test/hold-expiry.test.ts`, where a cart hold
 * lapses after its real 15 minutes instead of being declared zero-length.
 */
export function buildShopHost(dir: string, options?: { clock?: Clock }): SqliteScopeHost {
  const host = new SqliteScopeHost({ dir, attachmentExtractors: defaultAttachmentExtractors(), permissions, ...(options?.clock ? { clock: options.clock } : {}) });
  for (const m of MODULES) host.registerModule(m);
  return host;
}

/** Idempotent: safe on every server start; demo data seeds only once. */
/**
 * The identity provider for one storefront. Per instance, because the pool is
 * tenant-bound and a provider string names exactly one pool (K-23).
 *
 * Named for the POOL, not for whatever issuer currently fills it: the shop verifies an
 * OIDC token and maps the subject, so moving from the dev issuer to a real one is a
 * change of `OIDC_ISSUER` and nothing else. A provider string carrying the issuer's
 * name (it used to say `better-auth`) would orphan every link in the directory the day
 * that changed.
 */
export const shopProvider = (slug: string): string => `oidc:${slug}`;

/**
 * Provision ONE instance of this vertical — what a customer gets (#31 blocker 3).
 *
 * Tenant, scope, entitlements, roles, identity pool, and an owner holding
 * `shop-admin`. No cast, no fixtures, no second company. Idempotent, so it is
 * safe on every start and safe against an instance that already exists.
 *
 * This is the function an instantiate button calls.
 */
export async function provisionShop(
  host: SqliteScopeHost,
  input: { tenantId: TenantId; scopeId: ScopeId; owner: PrincipalId; slug: string; name: string },
): Promise<ShopInstance> {
  const staff = platformActorId.parse(ulid());

  await host.admin.createTenant(staff, { id: input.tenantId, slug: input.slug, name: input.name });
  // K-23: a provider declares its topology before it may link an identity.
  //
  // TENANT-BOUND here, unlike the other templates: a white-label storefront is
  // the case §4.3 reserves it for — a shopper at two shops is correctly two
  // accounts, and the shop must never learn the platform exists.
  //
  // Which forces a per-instance provider string. A provider names exactly ONE
  // pool, so two tenant-bound instances both calling themselves `oidc` would
  // collide on the second registration. `shopProvider` derives it from the
  // slug — the same rule K-23 states for separate per-tenant deployments.
  await host.admin.registerIdentityPool(staff, {
    provider: shopProvider(input.slug),
    topology: 'tenant-bound',
    tenantId: input.tenantId,
  });
  // Entitlements (§4.3) are default-deny, so the SKU flags for the modules this
  // vertical runs must be granted before any of its operations resolve.
  for (const key of ['invoicing', 'shop']) {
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
    roleKey: 'shop-admin',
    node: { tenantId: input.tenantId, scopeId: null },
  });

  return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner };
}

export async function seedShop(host: SqliteScopeHost, dir: string): Promise<ShopWorld> {
  const castPath = join(dir, 'cast.json');
  const fresh = !existsSync(castPath);
  const raw: Record<string, string> = fresh
    ? {
        t1: ulid(), t2: ulid(), s1: ulid(), s2: ulid(),
        astrid: ulid(), gustav: ulid(), elin: ulid(), otto: ulid(), guest: ulid(),
        public: ulid(), rurik: ulid(),
        elinCustomerId: '', ottoCustomerId: '', microLotVariantId: '', chelbesaVariantId: '',
      }
    : (JSON.parse(readFileSync(castPath, 'utf8')) as Record<string, string>);

  const world: ShopWorld = {
    tenantId: tenantId.parse(raw.t1),
    scopeId: scopeId.parse(raw.s1),
    owner: principalId.parse(raw.astrid),
    t1: tenantId.parse(raw.t1), t2: tenantId.parse(raw.t2),
    s1: scopeId.parse(raw.s1), s2: scopeId.parse(raw.s2),
    astrid: principalId.parse(raw.astrid), gustav: principalId.parse(raw.gustav),
    elin: principalId.parse(raw.elin), otto: principalId.parse(raw.otto),
    guest: principalId.parse(raw.guest),
    // Tolerant of a cast.json written before `public` existed — anonymous browse
    // is stateless, so a fresh id per start is fine.
    public: principalId.parse(raw.public ?? ulid()),
    rurik: principalId.parse(raw.rurik),
    elinCustomerId: raw.elinCustomerId ?? '', ottoCustomerId: raw.ottoCustomerId ?? '',
    microLotVariantId: raw.microLotVariantId ?? '', chelbesaVariantId: raw.chelbesaVariantId ?? '',
  };

  const staff = platformActorId.parse(ulid());

  // The real instance — everything a customer would get, and nothing else.
  await provisionShop(host, {
    tenantId: world.t1,
    scopeId: world.s1,
    owner: world.astrid,
    slug: 'kallkalla',
    name: 'Kallkälla Kaffe AB',
  });

  // ---------------------------------------------------------------------------
  // DEMO ONLY, below. A second roastery and an admin nobody hired, so the
  // scenario can watch the tenant boundary turn them away (#31 blocker 4). Never
  // reachable from provisioning: instantiating the template would otherwise hand
  // a customer a company they do not own with an admin account they did not
  // create — and since #71 that account has a working login.
  // ---------------------------------------------------------------------------
  await provisionShop(host, {
    tenantId: world.t2,
    scopeId: world.s2,
    owner: world.rurik,
    slug: 'bonfeber',
    name: 'Bönfeber Rosteri AB',
  });

  // The demo cast's remaining roles; the tenant-level admins came from provisioning.
  await host.admin.assignRole(staff, { principalId: world.gustav, roleKey: 'warehouse', node: { tenantId: world.t1, scopeId: world.s1 } });
  await host.admin.assignRole(staff, { principalId: world.elin, roleKey: 'shopper', node: { tenantId: world.t1, scopeId: world.s1 } });
  await host.admin.assignRole(staff, { principalId: world.otto, roleKey: 'shopper', node: { tenantId: world.t1, scopeId: world.s1 } });
  await host.admin.assignRole(staff, { principalId: world.guest, roleKey: 'shopper', node: { tenantId: world.t1, scopeId: world.s1 } });
  await host.admin.assignRole(staff, { principalId: world.public, roleKey: 'public', node: { tenantId: world.t1, scopeId: world.s1 } });

  if (fresh) {
    const stub = await host.getScope(world.astrid, world.t1, world.s1);
    Object.assign(world, await stockTheShop((operation, input) => stub.invoke(operation, input)));
    writeFileSync(castPath, JSON.stringify(world, null, 2));
  }

  // Portal grants (idempotent): the declared `customer` shape on each person's own customer
  // record, with its holder marker (#2083). Re-granted on every boot, which is also what marks a
  // cast seeded before markers existed.
  for (const [principal, customerId] of [
    [world.elin, world.elinCustomerId],
    [world.otto, world.ottoCustomerId],
  ] as const) {
    if (!customerId) continue;
    await host.admin.grantEntityShape(staff, {
      principalId: principal,
      node: { tenantId: world.t1, scopeId: world.s1 },
      entity: { entityType: 'customer', entityId: customerId },
      permissions: portalPerms,
      grantedBy: world.astrid,
    });
  }
  // ...and topped up to the shape as it is now: what a deployed install's reconcile does (#2083).
  await host.admin.reconcileEntityGrantShapes(staff, { tenantId: world.t1, scopeId: world.s1 }, ENTITY_GRANTS);

  return world;
}

/**
 * Bind each dev persona's OIDC `sub` to the principal it already IS, so signing in as
 * Astrid lands on Astrid's seeded principal rather than minting a new shopper.
 *
 * Re-applied on every boot, not once: `seedShop` short-circuits when `cast.json` exists,
 * so a link written into a `.data` that was later cleared would never be rewritten. It is
 * idempotent, so running it every time costs nothing.
 */
export async function linkDevPersonas(host: SqliteScopeHost, world: ShopWorld): Promise<void> {
  const staff = platformActorId.parse(ulid());
  for (const [sub, key] of Object.entries(PERSONA_PRINCIPALS)) {
    await host.admin.linkIdentity(staff, {
      provider: shopProvider('kallkalla'),
      externalId: sub,
      principal: world[key],
      tenantId: world.t1,
      scopeId: world.s1,
    });
  }
}
