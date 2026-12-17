import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  instant,
  platformActorId,
  scopeId,
  tenantId,
  type SupportGrantEntry,
  type SupportGrantInput,
  type TenantId,
} from '@substrat-run/contracts';
import { SUPPORT_GRANT_LIVE_MAX, ulid, type ManualClock, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';

/**
 * Support grants (D-92 Q3) on every adapter: a tenant gives ONE app's developer team a time-bound
 * read of its traces. The grant is the tenant's to give and revoke, every move is an admin row in the
 * tenant's own log, and a read under it is opened only for the developer team, inside the grant's
 * window, with its own admin row written before anything is read.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

interface World {
  host: ScopeHost;
  staff: ReturnType<typeof platformActorId.parse>;
  /** The team that develops the app. */
  dev: TenantId;
  /** The team that installed it and gives the grant. */
  customer: TenantId;
  /** A third team with an app of its own. */
  other: TenantId;
  app: string;
}

async function seedWorld(host: ScopeHost): Promise<World> {
  const staff = platformActorId.parse(ulid());
  const [dev, customer, other] = [ulid(), ulid(), ulid()].map((id) => tenantId.parse(id)) as [TenantId, TenantId, TenantId];
  for (const [id, slug] of [[dev, 'dev'], [customer, 'customer'], [other, 'other']] as const) {
    await host.admin.createTenant(staff, { id, slug: `support-${slug}-${id.toLowerCase()}`, name: `Support ${slug}` });
  }
  const app = `support-app-${ulid().toLowerCase()}`;
  await host.admin.registerVertical(staff, { slug: app, name: 'Support app', source: 'cli', ownerTenant: dev });
  const installed = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: customer, scopeId: installed, vertical: app });
  await host.admin.activateScope(staff, customer, installed);
  return { host, staff, dev, customer, other, app };
}

const refusalOf = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    return errorCodeOf(e) ?? String(e);
  }
};

export function supportGrantContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`support grants (D-92 Q3): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let w: World;
    const at = (offsetMs: number) => instant.parse(new Date(Date.now() + offsetMs).toISOString());
    const input = (over: Partial<SupportGrantInput> = {}): SupportGrantInput => ({
      vertical: w.app,
      readsFrom: at(-DAY),
      expiresAt: at(DAY),
      reason: 'case 42: checkout fails',
      ...over,
    });
    const give = (over: Partial<SupportGrantInput> = {}) => w.host.admin.giveSupportGrant!(w.staff, w.customer, input(over));
    const open = (grant: SupportGrantEntry, over: { tenantId?: TenantId; granteeTenantId?: TenantId; at?: string } = {}) =>
      w.host.admin.openSupportRead!(w.staff, {
        tenantId: over.tenantId ?? grant.tenantId,
        grantId: grant.id,
        granteeTenantId: over.granteeTenantId ?? w.dev,
        traceId: TRACE,
        at: instant.parse(over.at ?? at(-HOUR)),
      });
    const lastRow = async (tenant: TenantId, action: 'giveSupportGrant' | 'revokeSupportGrant' | 'readUnderSupportGrant') =>
      (await w.host.admin.auditLog(w.staff, { tenantId: tenant, action, order: 'desc', limit: 100 }));

    beforeAll(async () => {
      fixture = await makeFixture();
      w = await seedWorld(fixture.host);
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    it('gives a grant to the team that develops the app, lists it, and records it in the tenant’s admin log', async () => {
      const grant = await give();
      expect(grant).toMatchObject({ tenantId: w.customer, vertical: w.app, granteeTenantId: w.dev, revokedAt: null });
      expect((await w.host.admin.listSupportGrants!(w.staff, w.customer, { active: true })).map((g) => g.id)).toContain(grant.id);
      expect(await w.host.admin.listSupportGrants!(w.staff, w.dev)).toEqual([]);
      const [row] = await lastRow(w.customer, 'giveSupportGrant');
      expect(row).toMatchObject({ tenantId: w.customer, vertical: w.app, after: expect.objectContaining({ id: grant.id, granteeTenantId: w.dev }) });
    });

    it('refuses an app the tenant has not installed, its own app, and a window out of bounds', async () => {
      const own = `support-own-${ulid().toLowerCase()}`;
      await w.host.admin.registerVertical(w.staff, { slug: own, name: 'Own', source: 'cli', ownerTenant: w.customer });
      const s = scopeId.parse(ulid());
      await w.host.provisionScope(w.staff, { tenantId: w.customer, scopeId: s, vertical: own });
      expect({
        notInstalled: await refusalOf(w.host.admin.giveSupportGrant!(w.staff, w.other, input())),
        ownApp: await refusalOf(give({ vertical: own })),
        tooLong: await refusalOf(give({ expiresAt: at(8 * DAY) })),
        tooFarBack: await refusalOf(give({ readsFrom: at(-8 * DAY) })),
        ended: await refusalOf(give({ readsFrom: at(-2 * DAY), expiresAt: at(-HOUR) })),
      }).toEqual({ notInstalled: 'not_found', ownApp: 'validation_failed', tooLong: 'validation_failed', tooFarBack: 'validation_failed', ended: 'validation_failed' });
    });

    it('opens a read for the developer team inside the window, and writes its row in the granting tenant first', async () => {
      const grant = await give();
      const opened = await open(grant);
      expect(opened).toMatchObject({ ok: true, grant: { id: grant.id } });
      const [row] = await lastRow(w.customer, 'readUnderSupportGrant');
      expect(row).toMatchObject({
        tenantId: w.customer,
        vertical: w.app,
        after: { grantId: grant.id, granteeTenantId: w.dev, traceId: TRACE },
      });
    });

    it('refuses another team, another tenant, and a trace outside the window, writing no row', async () => {
      const grant = await give({ readsFrom: at(-2 * HOUR) });
      const before = (await lastRow(w.customer, 'readUnderSupportGrant')).length;
      expect({
        otherTeam: await open(grant, { granteeTenantId: w.other }),
        otherTenant: await open(grant, { tenantId: w.other }),
        tooEarly: await open(grant, { at: at(-3 * HOUR) }),
      }).toEqual({
        otherTeam: { ok: false, refusal: 'unknown' },
        otherTenant: { ok: false, refusal: 'unknown' },
        tooEarly: { ok: false, refusal: 'outside-window' },
      });
      expect((await lastRow(w.customer, 'readUnderSupportGrant')).length).toBe(before);
    });

    it('a revoked grant opens nothing, and the revoke is in the admin log', async () => {
      const grant = await give();
      const revoked = await w.host.admin.revokeSupportGrant!(w.staff, w.customer, grant.id);
      expect(revoked).toMatchObject({ id: grant.id, revokedBy: w.staff });
      expect(await w.host.admin.revokeSupportGrant!(w.staff, w.other, grant.id)).toBeUndefined();
      expect(await open(grant)).toEqual({ ok: false, refusal: 'revoked' });
      expect((await w.host.admin.listSupportGrants!(w.staff, w.customer, { active: true })).map((g) => g.id)).not.toContain(grant.id);
      const [row] = await lastRow(w.customer, 'revokeSupportGrant');
      expect(row).toMatchObject({ after: { id: grant.id } });
    });

    it(`holds a tenant to ${SUPPORT_GRANT_LIVE_MAX} live grants`, async () => {
      const live = (await w.host.admin.listSupportGrants!(w.staff, w.customer, { active: true })).length;
      for (let i = live; i < SUPPORT_GRANT_LIVE_MAX; i += 1) await give();
      expect(await refusalOf(give())).toBe('conflict');
    });
  });
}

export interface SupportGrantClockFixture {
  host: ScopeHost;
  clock: ManualClock;
  cleanup: () => Promise<void>;
}

/**
 * The half the wall clock cannot show: a grant ends on its own, judged against the host's clock, and
 * an ended grant leaves the table once its keep window has passed. SQLite only: the Durable-Object
 * host reads the wall clock, which no option reaches (`grant-expiry-suite.ts` says why).
 */
export function supportGrantExpirySuite(adapterName: string, makeFixture: () => Promise<SupportGrantClockFixture>): void {
  describe(`support grant expiry under an injected clock (D-92 Q3): ${adapterName}`, () => {
    const START = Date.parse('2026-03-01T09:00:00.000Z');
    const at = (ms: number) => instant.parse(new Date(START + ms).toISOString());
    let fixture: SupportGrantClockFixture;
    let w: World;

    beforeAll(async () => {
      fixture = await makeFixture();
      fixture.clock.set(at(0));
      w = await seedWorld(fixture.host);
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    it('ends on its own at expiresAt, and is gone from the table once its keep window passed', async () => {
      const grant = await w.host.admin.giveSupportGrant!(w.staff, w.customer, {
        vertical: w.app, readsFrom: at(-HOUR), expiresAt: at(HOUR), reason: 'case 7',
      });
      const read = () =>
        w.host.admin.openSupportRead!(w.staff, { tenantId: w.customer, grantId: grant.id, granteeTenantId: w.dev, traceId: TRACE, at: at(0) });
      expect(await read()).toMatchObject({ ok: true });
      fixture.clock.set(at(2 * HOUR));
      expect(await read()).toEqual({ ok: false, refusal: 'expired' });
      expect(await w.host.admin.listSupportGrants!(w.staff, w.customer, { active: true })).toEqual([]);

      fixture.clock.set(at(31 * DAY + HOUR));
      const next = await w.host.admin.giveSupportGrant!(w.staff, w.customer, {
        vertical: w.app, readsFrom: at(31 * DAY), expiresAt: at(32 * DAY), reason: 'case 8',
      });
      expect((await w.host.admin.listSupportGrants!(w.staff, w.customer)).map((g) => g.id)).toEqual([next.id]);
    });
  });
}
