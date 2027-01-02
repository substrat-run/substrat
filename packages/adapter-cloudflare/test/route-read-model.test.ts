import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { RouteTarget } from '@substrat-run/contracts';
import { toRouteTarget, type RouteRowLike } from '../src/route-resolver.js';
import { readModelRouteReader, RouteMemoryCache, routeKvKey } from '../src/route-read-model.js';
import { ROUTE_LEDGER_MARKER_KEY, RouteReadModelPublisher, type RouteKvWriter } from '../src/route-read-model-publisher.js';
import { warmDurableObject } from './do-warmup.js';

/**
 * #3395: the routing read model. The control plane publishes every route to KV and the router
 * reads it there. The oracle throughout is the directory's own `readRoute`: whatever a change did,
 * the read model must assemble to exactly what the directory answers.
 */

interface Directory {
  readRegionRoute(hostname: string, tenantId: string): Promise<{ target: RouteTarget; release: string } | undefined>;
  readRoute(hostname: string, opts?: { publish?: boolean }): RouteRowLike | undefined;
  settleRouteReadModel(): Promise<void>;
  reconcileRouteReadModel(opts?: { limit?: number }): Promise<{ checked: number; queued: number } | null>;
  exportDump(): Promise<unknown[]>;
  importDump(tables: unknown[]): Promise<void>;
  upsertHostname(h: {
    hostname: string; tenantId: string; scopeId: string; verticalSlug: string | null;
    surface: string; region: string | null; canonical: boolean; createdAt: string;
  }): void;
  setHostnameStatus(hostname: string, status: string, note: string | null): boolean;
}

const AT = '2026-11-25T00:00:00.000Z';
const HELD = '2099-01-01T00:00:00.000Z';
const ns = () => env.ROUTES_CONTROL_PLANE;
/** The resolver names the directory by its singleton name, so the suite shares that one object. */
const stub = () => ns().get(ns().idFromName('control-plane'));

/** What the read model resolves, through the router's own reader with a cold memory. */
async function fromModel(hostname: string): Promise<RouteTarget | undefined> {
  const row = await readModelRouteReader({ kv: env.TEST_ROUTES, cache: new RouteMemoryCache() })(hostname);
  return row === 'miss' ? undefined : toRouteTarget(row);
}

interface World {
  tenant: string;
  scope: string;
  host: string;
  vertical: string;
}

/** A tenant, a vertical with two admitted versions (serving the first), a scope on its script. */
function seed(sql: SqlStorage, opts: { jurisdiction?: string | null; hostStatus?: string } = {}): World {
  const id = ulid().toLowerCase();
  const w: World = { tenant: ulid(), scope: ulid(), host: `app-${id}.example.com`, vertical: `rrm-${id}` };
  // D-86: only v2 declares a public read, so every step below says which version's policy a route took.
  const manifest = (host: string, store: string) =>
    JSON.stringify({
      outbound: [host], calls: [], scopeStores: [{ binding: store, driver: 'graph' }],
      ...(store === 'TWO' ? { publicRead: { maxBytes: 4096 } } : {}),
    });
  sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'T', ?)`, w.tenant, `t-${id}`, AT);
  for (const [n, host, store] of [['1', 'one.example', 'ONE'], ['2', 'two.example', 'TWO']] as const) {
    sql.exec(
      `INSERT INTO vertical_versions (id, vertical_slug, version, manifest_digest, permission_digest, migration_digest,
         admission, created_at, deployment_ref, manifest_json)
       VALUES (?, ?, ?, 'm', 'p', 'g', 'admitted', ?, ?, ?)`,
      `${w.vertical}-v${n}`, w.vertical, `1.0.${n}`, AT, `${w.vertical}-v${n}`, manifest(host, store),
    );
  }
  sql.exec(
    `INSERT INTO verticals (slug, name, source, created_at, serving_ref, serving_version_id) VALUES (?, ?, 'cli', ?, ?, ?)`,
    w.vertical, w.vertical, AT, `${w.vertical}-serving`, `${w.vertical}-v1`,
  );
  sql.exec(
    `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, jurisdiction, created_at)
     VALUES (?, ?, 'main', 'install', 'Main', ?, ?, ?, ?, ?)`,
    w.scope, w.tenant, w.vertical, `${w.vertical}-v1`, `${w.vertical}-serving`, opts.jurisdiction ?? null, AT,
  );
  sql.exec(
    `INSERT INTO hostnames (hostname, tenant_id, scope_id, vertical_slug, surface, region, status, created_at)
     VALUES (?, ?, ?, ?, 'app', NULL, ?, ?)`,
    w.host, w.tenant, w.scope, w.vertical, opts.hostStatus ?? 'active', AT,
  );
  return w;
}

describe('#3395: the routing read model', () => {
  beforeAll(async () => {
    await warmDurableObject(async () => (stub() as unknown as Directory).readRoute('warm.example.com'));
  });

  it('every kind of change moves the read model to what the directory answers', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql, { hostStatus: 'pending' });
      const sibling = `admin-${w.host}`;
      const steps: Array<{ name: string; change: () => void; expect: (t: RouteTarget | undefined) => void; kv?: unknown }> = [
        // A hostname not active itself has no entry: the directory answers it, so its activation is not held up.
        { name: 'a pending hostname routes nowhere', change: () => {}, expect: (t) => expect(t).toBeUndefined(), kv: null },
        {
          name: 'hostname activated',
          change: () => sql.exec(`UPDATE hostnames SET status = 'active' WHERE hostname = ?`, w.host),
          expect: (t) => expect(t).toMatchObject({ deploymentRef: `${w.vertical}-serving`, outboundHosts: ['one.example'], publicRead: null, primary: true }),
        },
        {
          name: 'a second hostname bound to the scope',
          change: () =>
            sql.exec(
              `INSERT INTO hostnames (hostname, tenant_id, scope_id, vertical_slug, surface, region, status, created_at)
               VALUES (?, ?, ?, ?, 'admin', NULL, 'active', ?)`,
              sibling, w.tenant, w.scope, w.vertical, AT,
            ),
          expect: (t) => expect(t?.hostnames).toEqual([sibling, w.host].sort()),
        },
        {
          // K-67: the sign-in recorded for the scope rides each of its routes, the sibling's too.
          name: 'a sign-in recorded for the scope',
          change: () =>
            sql.exec(`UPDATE scopes SET sign_in_issuer = 'https://auth.example.com', sign_in_client_id = 'app-client' WHERE scope_id = ?`, w.scope),
          expect: (t) => expect(t?.signIn).toEqual({ issuer: 'https://auth.example.com', clientId: 'app-client' }),
        },
        {
          name: 'the sign-in cleared',
          change: () => sql.exec(`UPDATE scopes SET sign_in_issuer = NULL, sign_in_client_id = NULL WHERE scope_id = ?`, w.scope),
          expect: (t) => expect(t?.signIn).toBeNull(),
        },
        {
          // D-88: the serving hold on the tenant's own row rides each of its routes, the sibling's too,
          // moved there by its own trigger.
          name: 'the tenant held',
          change: () => sql.exec(`UPDATE tenants SET serving_held_until = ? WHERE tenant_id = ?`, HELD, w.tenant),
          expect: (t) => expect(t?.servingHeldUntil).toBe(HELD),
          kv: expect.objectContaining({ held_until: HELD }),
        },
        {
          // Released, the entry is the one it was before the field, so no published digest moves.
          name: 'the hold released',
          change: () => sql.exec(`UPDATE tenants SET serving_held_until = NULL WHERE tenant_id = ?`, w.tenant),
          expect: (t) => expect(t?.servingHeldUntil).toBeNull(),
          kv: expect.not.objectContaining({ held_until: expect.anything() }),
        },
        {
          name: 'promote: the serving version moves, and no route is rewritten for it',
          change: () => sql.exec(`UPDATE verticals SET serving_version_id = ? WHERE slug = ?`, `${w.vertical}-v2`, w.vertical),
          expect: (t) => expect(t).toMatchObject({
            outboundHosts: ['two.example'], publicRead: { maxBytes: 4096 }, scopeStores: [{ binding: 'TWO', driver: 'graph' }],
          }),
        },
        {
          // K-65 (#3539 part 2): a new major is served from a script of its own; the scope stays on
          // the earlier major's, which still runs v1, and dispatches under v1's policy and stores.
          name: 'a new major supersedes the scope\'s script: it keeps its major\'s version, policy and stores',
          change: () =>
            sql.exec(
              `UPDATE verticals SET serving_ref = ?, earlier_majors = json_array(json_object('major', 1, 'ref', ?,
                 'versionId', ?, 'doClasses', json_array(), 'migrationTag', 'v1', 'supersededAt', ?, 'endsAt', ?))
               WHERE slug = ?`,
              `${w.vertical}_m2`, `${w.vertical}-serving`, `${w.vertical}-v1`, AT, AT, w.vertical,
            ),
          expect: (t) => expect(t).toMatchObject({
            deploymentRef: `${w.vertical}-serving`, outboundHosts: ['one.example'], publicRead: null, scopeStores: [{ binding: 'ONE', driver: 'graph' }],
          }),
        },
        {
          name: 'the scope moves to another serving script (no stores off the current one)',
          change: () => sql.exec(`UPDATE scopes SET serving_ref = 'elsewhere' WHERE scope_id = ?`, w.scope),
          expect: (t) => expect(t).toMatchObject({ deploymentRef: 'elsewhere', outboundHosts: ['two.example'], publicRead: { maxBytes: 4096 }, scopeStores: [] }),
        },
        {
          name: 'the scope runs its bound version on that version\'s own script',
          change: () => sql.exec(`UPDATE scopes SET serving_ref = NULL WHERE scope_id = ?`, w.scope),
          expect: (t) => expect(t).toMatchObject({ deploymentRef: `${w.vertical}-v1`, outboundHosts: ['one.example'] }),
          // D-86: a version that declares no public read publishes the entry it did before the field,
          // byte for byte, so nothing republishes for it.
          kv: expect.objectContaining({
            dispatch: {
              kind: 'version', ref: `${w.vertical}-v1`, outbound_json: '["one.example"]', calls_json: '[]',
              scope_stores_json: '[{"binding":"ONE","driver":"graph"}]',
            },
          }),
        },
        {
          name: 'the scope becomes a preview: inert, and still routed',
          change: () => sql.exec(`UPDATE scopes SET kind = 'preview' WHERE scope_id = ?`, w.scope),
          expect: (t) => expect(t).toMatchObject({ primary: false }),
        },
        {
          // #3530 step 4: a named environment serving from a script of its own runs the preview's
          // bound version there, so the route takes that version's policy and stores, inline.
          name: 'the preview moves onto its environment\'s own script, under its bound version',
          change: () => {
            sql.exec(
              `INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, serving_ref, serving_version_id,
                 serving_do_classes, serving_migration_tag) VALUES (?, ?, 'staging', ?, 'staff', 'env-script', ?, '[]', 'v1')`,
              w.tenant, w.vertical, AT, `${w.vertical}-v2`,
            );
            sql.exec(`UPDATE scopes SET serving_ref = 'env-script', vertical_version_id = ? WHERE scope_id = ?`, `${w.vertical}-v2`, w.scope);
          },
          expect: (t) => expect(t).toMatchObject({
            deploymentRef: 'env-script', outboundHosts: ['two.example'], publicRead: { maxBytes: 4096 }, scopeStores: [{ binding: 'TWO', driver: 'graph' }], primary: false,
          }),
        },
        {
          name: 'the environment\'s record deleted: its trigger re-publishes the scope, now on a script nothing names',
          change: () => sql.exec(`DELETE FROM app_environments WHERE tenant_id = ? AND vertical = ?`, w.tenant, w.vertical),
          expect: (t) => expect(t).toMatchObject({ deploymentRef: 'env-script', scopeStores: [] }),
        },
        {
          name: 'the preview back on its bound version\'s own script',
          change: () => sql.exec(`UPDATE scopes SET serving_ref = NULL, vertical_version_id = ? WHERE scope_id = ?`, `${w.vertical}-v1`, w.scope),
          expect: (t) => expect(t).toMatchObject({ deploymentRef: `${w.vertical}-v1`, outboundHosts: ['one.example'] }),
        },
        {
          name: 'the scope suspended',
          change: () => sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, w.scope),
          expect: (t) => expect(t).toBeUndefined(),
          // Refused at the edge: an entry that says so, not a miss the directory must answer.
          kv: { v: 1, refused: true },
        },
        {
          name: 'the scope live again, its tenant suspended',
          change: () => {
            sql.exec(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`, w.scope);
            sql.exec(`UPDATE tenants SET status = 'suspended' WHERE tenant_id = ?`, w.tenant);
          },
          expect: (t) => expect(t).toBeUndefined(),
          kv: { v: 1, refused: true },
        },
        {
          name: 'the tenant live again, the hostname removed',
          change: () => {
            sql.exec(`UPDATE tenants SET status = 'active' WHERE tenant_id = ?`, w.tenant);
            sql.exec(`DELETE FROM hostnames WHERE hostname = ?`, w.host);
          },
          expect: (t) => expect(t).toBeUndefined(),
          // Gone from the directory, gone from KV: no refusal lingers for a name nobody holds.
          kv: null,
        },
        {
          name: 'the scope reaped: its remaining hostname routes nowhere',
          change: () => sql.exec(`DELETE FROM scopes WHERE scope_id = ?`, w.scope),
          expect: () => {},
        },
      ];
      for (const step of steps) {
        step.change();
        await dir.settleRouteReadModel();
        const direct = toRouteTarget(dir.readRoute(w.host));
        const modelled = await fromModel(w.host);
        expect(modelled, step.name).toEqual(direct);
        step.expect(modelled);
        if (step.kv !== undefined) expect(await env.TEST_ROUTES.get(routeKvKey(w.host), 'json'), step.name).toEqual(step.kv);
        // The sibling's route moves with every scope-level change too.
        expect(await fromModel(sibling), `${step.name} (sibling)`).toEqual(toRouteTarget(dir.readRoute(sibling)));
      }
      // The sibling's row outlived its scope: an active name that routes nowhere is refused at the edge.
      expect(await env.TEST_ROUTES.get(routeKvKey(sibling), 'json')).toEqual({ v: 1, refused: true });
    });
  });

  it('holds every tenant its payer pays for, whichever is named, audits once under the payer, and a tenant provisioned under it is held and paused too (D-88)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory & {
        setServingHold(tenantId: string, until: string | null, audit?: unknown): { payer: string; tenants: string[]; changed?: string[] };
        setBackgroundPause(tenantId: string, until: string | null, audit?: unknown): { payer: string; tenants: string[]; changed?: string[] };
        createTenant(id: string, slug: string, name: string, createdAt: string, provisionedByTenant?: string | null): unknown;
      };
      const sql = state.storage.sql;
      const root = seed(sql);
      const managed = seed(sql);
      sql.exec(`UPDATE tenants SET provisioned_by_tenant = ? WHERE tenant_id = ?`, root.tenant, managed.tenant);
      const audit = (until: string | null) => ({
        id: ulid(), actor: 'staff', action: 'setServingHold', tenantId: managed.tenant, scopeId: null,
        vertical: null, before: null, after: { until }, at: AT,
      });
      const audited = () =>
        sql.exec(`SELECT tenant_id FROM _substrat_admin_log WHERE action = 'setServingHold' AND tenant_id IN (?, ?)`, root.tenant, managed.tenant).toArray();
      const held = (...ids: string[]) =>
        sql.exec(`SELECT COUNT(*) AS n FROM tenants WHERE serving_held_until IS NOT NULL AND tenant_id IN (${ids.map(() => '?').join(', ')})`, ...ids).one()['n'];

      const revs = () => sql.exec(`SELECT subject, revision FROM lifecycle_revisions WHERE subject IN (?, ?) ORDER BY subject`,
        `tenant:${root.tenant}`, `tenant:${managed.tenant}`).toArray().map((r) => Number(r['revision']));
      const unheld = revs();
      // Named through the managed tenant, the hold is the root's and covers both. Its change moves each
      // tenant's lifecycle revision, so their scopes are delivered it and hold their background work (#4280).
      expect(dir.setServingHold(managed.tenant, HELD, audit(HELD)))
        .toEqual({ payer: root.tenant, tenants: [root.tenant, managed.tenant].sort(), changed: [root.tenant, managed.tenant].sort() });
      expect(revs()).toEqual([1, 1].map((n, i) => (unheld[i] ?? 0) + n));
      expect(audited()).toEqual([{ tenant_id: root.tenant }]);
      await dir.settleRouteReadModel();
      for (const w of [root, managed]) {
        expect(await env.TEST_ROUTES.get(routeKvKey(w.host), 'json'), w.tenant).toMatchObject({ held_until: HELD });
        expect((await fromModel(w.host))?.servingHeldUntil, w.tenant).toBe(HELD);
      }
      const heldRevs = revs();
      expect(dir.setServingHold(root.tenant, HELD, audit(HELD)).changed).toEqual([]);
      expect(audited(), 'a repeat audits nothing').toHaveLength(1);
      expect(revs(), 'and moves no revision').toEqual(heldRevs);

      // The allowance's background pause rides the same rows.
      // A change of a tenant's pause moves its lifecycle revision, so its scopes are delivered it (#1713); a repeat moves nothing.
      const before = revs();
      const pause = () => dir.setBackgroundPause(managed.tenant, HELD, { ...audit(HELD), action: 'setBackgroundPause' });
      expect(pause()).toMatchObject({ tenants: [root.tenant, managed.tenant].sort(), changed: [root.tenant, managed.tenant].sort() });
      const after = revs();
      expect(after).toEqual([1, 1].map((n, i) => (before[i] ?? 0) + n));
      expect(pause().changed).toEqual([]);
      expect(revs()).toEqual(after);

      const later = ulid();
      dir.createTenant(later, `t-${later.toLowerCase()}`, 'Later', AT, managed.tenant);
      expect(held(later), 'provisioned under the held team').toBe(1);
      expect(sql.exec('SELECT background_paused_until AS p FROM tenants WHERE tenant_id = ?', later).one()['p'], 'and under the paused team').toBe(HELD);

      // Released through the root, no tenant it pays for stays held, the one provisioned since included.
      expect(dir.setServingHold(root.tenant, null, audit(null)).tenants).toHaveLength(3);
      expect(held(root.tenant, managed.tenant, later)).toBe(0);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(managed.host), 'json')).not.toHaveProperty('held_until');
    });
  });

  it("records a scope's sign-in for its own tenant, publishes it only while recorded, and a reap clears it (K-67)", async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory & {
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: { issuer: string; clientId: string } | null, audit: unknown): boolean;
        transitionScope(tenantId: string, scopeId: string, from: string[], to: string, action: string): unknown;
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const signIn = { issuer: 'https://auth.example.com', clientId: 'app-client' };
      const audit = () => ({
        id: ulid(), actor: 'staff', action: 'recordScopeSignIn', tenantId: w.tenant, scopeId: w.scope,
        vertical: null, before: { signIn: null }, after: { signIn }, at: AT,
      });
      const entry = async () => (await env.TEST_ROUTES.get(routeKvKey(w.host), 'json')) as Record<string, unknown>;
      const audited = () => sql.exec(`SELECT COUNT(*) AS n FROM _substrat_admin_log WHERE action = 'recordScopeSignIn' AND scope_id = ?`, w.scope).one()['n'];
      await dir.settleRouteReadModel();
      // None recorded: the entry a route has always had, so no published digest moves.
      expect(await entry()).not.toHaveProperty('sign_in');

      expect(dir.recordScopeSignIn(ulid(), w.scope, signIn, audit()), 'another tenant').toBe(false);
      expect(audited()).toBe(0);
      expect(dir.recordScopeSignIn(w.tenant, w.scope, signIn, audit())).toBe(true);
      expect(audited()).toBe(1);
      await dir.settleRouteReadModel();
      expect(await entry()).toMatchObject({ sign_in: { issuer: 'https://auth.example.com', client_id: 'app-client' } });

      sql.exec(`UPDATE scopes SET status = 'archived' WHERE scope_id = ?`, w.scope);
      dir.transitionScope(w.tenant, w.scope, ['archived'], 'reaped', 'reapScope');
      expect(sql.exec(`SELECT sign_in_issuer, sign_in_client_id FROM scopes WHERE scope_id = ?`, w.scope).one()).toEqual({
        sign_in_issuer: null, sign_in_client_id: null,
      });
      expect(dir.recordScopeSignIn(w.tenant, w.scope, signIn, audit()), 'a reaped scope').toBe(false);
    });
  });

  it('an unrecorded hold (W5b adoption) is refused, clearing nothing, while the scope has a record, and released by none over none leaves no taint (K-67)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      type SignIn = { issuer: string; clientId: string };
      const dir = instance as unknown as Directory & {
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, hold?: string): boolean;
        beginScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, versionId?: string, unrecorded?: boolean):
          { hold: string } | { refused: 'busy' | 'not_found' | 'recorded' };
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const A = { issuer: 'https://a.example.com', clientId: 'a' };
      const B = { issuer: 'https://b.example.com', clientId: 'b' };
      const audit = () => ({ id: ulid(), actor: 'staff', action: 'recordScopeSignIn', tenantId: w.tenant, scopeId: w.scope, vertical: null, before: null, after: null, at: AT });
      const hold = (signIn: SignIn, unrecorded?: boolean) => {
        const begun = dir.beginScopeSignIn(w.tenant, w.scope, signIn, audit(), undefined, unrecorded);
        if (!('hold' in begun)) throw new Error(`refused: ${begun.refused}`);
        return begun.hold;
      };
      const recorded = () => {
        const row = sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, w.scope).one();
        return row['issuer'] === null ? null : row;
      };

      // Adoption let go of its hold (its second read differed): none over none, no taint, so the next delivery records.
      expect(dir.recordScopeSignIn(w.tenant, w.scope, null, audit(), hold(A, true))).toBe(true);
      expect(dir.recordScopeSignIn(w.tenant, w.scope, A, audit(), hold(A))).toBe(true);
      expect(recorded()).toEqual(A);
      // A record exists: refused, and A is not cleared, as a plain hold of B would clear it.
      expect(dir.beginScopeSignIn(w.tenant, w.scope, B, audit(), undefined, true)).toEqual({ refused: 'recorded' });
      expect(recorded()).toEqual(A);
    });
  });

  it('shares a scope between settings deliveries and gives it to one move alone, each judged at the directory’s own time', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      type Marked = { mark: string } | { refused: string };
      const dir = instance as unknown as Directory & {
        markScopeSettings(tenantId: string, scopeId: string): Marked;
        markScopeMove(tenantId: string, scopeId: string, moveId: string): Marked;
        releaseScopeMark(tenantId: string, scopeId: string, mark: string): void;
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      sql.exec(`UPDATE scopes SET vertical_version_id = 'v-now', serving_ref = 'ref-now' WHERE scope_id = ?`, w.scope);
      const marks = () => sql.exec(`SELECT token FROM scope_sign_in_detached WHERE scope_id = ? ORDER BY token`, w.scope).toArray().map((r) => String(r['token']));
      const given = (marked: Marked) => {
        if (!('mark' in marked)) throw new Error(`refused: ${marked.refused}`);
        return marked.mark;
      };
      const settings = () => dir.markScopeSettings(w.tenant, w.scope);
      const move = (moveId = ulid()) => dir.markScopeMove(w.tenant, w.scope, moveId);
      const release = (mark: string) => dir.releaseScopeMark(w.tenant, w.scope, mark);
      const lapse = () => sql.exec(`UPDATE scope_sign_in_detached SET taint_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 second') WHERE scope_id = ?`, w.scope);
      const logged = () => sql.exec(`SELECT COUNT(*) AS n FROM _substrat_admin_log`).one()['n'];
      const before = logged();

      expect(settings()).toEqual({ mark: expect.stringMatching(/^settings:/), versionId: 'v-now', servingRef: 'ref-now' });
      const [first] = marks();
      const second = given(settings());
      expect(marks()).toHaveLength(2);
      // Its end is the directory's: 90 seconds from when it was given here.
      const until = Date.parse(String(sql.exec(`SELECT taint_until FROM scope_sign_in_detached WHERE token = ?`, second).one()['taint_until']));
      expect(Math.abs(until - Date.now() - 90_000)).toBeLessThan(5_000);

      // A move waits for the last of them, and then nothing else is given.
      expect(move()).toEqual({ refused: 'delivering' });
      release(first!);
      expect(move()).toEqual({ refused: 'delivering' });
      release(second);
      const moving = given(move());
      expect([settings(), move()]).toEqual([{ refused: 'moving' }, { refused: 'moving' }]);
      dir.releaseScopeMark(ulid(), w.scope, moving);
      expect(marks(), 'another tenant releases nothing').toEqual([moving]);
      release(moving);
      expect(marks()).toEqual([]);

      // Either left behind ends by itself, and goes as the next is written.
      settings();
      lapse();
      const next = given(move());
      expect(marks()).toEqual([next]);
      lapse();
      expect(marks()).not.toEqual([given(settings())]);
      expect(marks()).toHaveLength(1);

      expect(logged(), 'a mark is no admin row').toBe(before);
      expect([dir.markScopeSettings(ulid(), w.scope), dir.markScopeMove(ulid(), w.scope, ulid())]).toEqual([{ refused: 'not_found' }, { refused: 'not_found' }]);
      sql.exec(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`, w.scope);
      expect([settings(), move()]).toEqual([{ refused: 'not_found' }, { refused: 'not_found' }]);
    });
  });

  it.each(['settings', 'move'] as const)('a %s mark, live or left behind, changes no sign-in: one is recorded beside it, and a bind keeps it', async (kind) => {
    await runInDurableObject(stub(), async (instance, state) => {
      type SignIn = { issuer: string; clientId: string };
      const dir = instance as unknown as Directory & {
        markScopeSettings(tenantId: string, scopeId: string): { mark: string };
        markScopeMove(tenantId: string, scopeId: string, moveId: string): { mark: string };
        beginScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn, audit: unknown, versionId?: string): { hold: string };
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn, audit: unknown, hold: string, versionId?: string): boolean;
        bindScopeVersion(scopeId: string, versionId: string, verticalSlug: string): Promise<unknown>;
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const audit = () => ({ id: ulid(), actor: 'staff', action: 'recordScopeSignIn', tenantId: w.tenant, scopeId: w.scope, vertical: null, before: null, after: null, at: AT });
      const deliver = (clientId: string) => {
        const signIn = { issuer: 'https://issuer.example.com', clientId };
        return dir.recordScopeSignIn(w.tenant, w.scope, signIn, audit(), dir.beginScopeSignIn(w.tenant, w.scope, signIn, audit()).hold);
      };
      const recorded = () => sql.exec(`SELECT sign_in_client_id AS c FROM scopes WHERE scope_id = ?`, w.scope).one()['c'];
      expect((kind === 'settings' ? dir.markScopeSettings(w.tenant, w.scope) : dir.markScopeMove(w.tenant, w.scope, ulid())).mark).toMatch(new RegExp(`^${kind}:`));
      expect(deliver('a')).toBe(true);
      expect(recorded()).toBe('a');
      expect(await dir.bindScopeVersion(w.scope, `${w.vertical}-v2`, w.vertical)).toBe('judged');
      expect(recorded()).toBe('a');
      sql.exec(`UPDATE scope_sign_in_detached SET taint_until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);
      expect(deliver('b')).toBe(true);
      expect(recorded()).toBe('b');
      // A sign-in hold left behind opens its window for the next sign-in, whatever was marked in between.
      dir.beginScopeSignIn(w.tenant, w.scope, { issuer: 'https://issuer.example.com', clientId: 'b' }, audit());
      sql.exec(`UPDATE scope_sign_in_holds SET until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);
      expect((kind === 'settings' ? dir.markScopeSettings(w.tenant, w.scope) : dir.markScopeMove(w.tenant, w.scope, ulid())).mark).toMatch(new RegExp(`^${kind}:`));
      expect(deliver('b')).toBe(true);
      expect(recorded()).toBeNull();
      // The tests after this one count the whole table.
      sql.exec(`DELETE FROM scope_sign_in_holds WHERE scope_id = ?`, w.scope);
    });
  });

  it('records one sign-in delivery at a time, clears a changing one as it begins, and records null after a hold lapsed, was taken over, was abandoned or was overtaken by an unheld clear (K-67)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      type SignIn = { issuer: string; clientId: string };
      const dir = instance as unknown as Directory & {
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, hold?: string): boolean;
        beginScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown): { hold: string } | { refused: 'busy' | 'not_found' };
        abandonScopeSignIn(tenantId: string, scopeId: string, hold: string): void;
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const A = { issuer: 'https://a.example.com', clientId: 'a' };
      const B = { issuer: 'https://b.example.com', clientId: 'b' };
      const audit = (signIn: SignIn | null) => ({
        id: ulid(), actor: 'staff', action: 'recordScopeSignIn', tenantId: w.tenant, scopeId: w.scope,
        vertical: null, before: null, after: { signIn }, at: AT,
      });
      const tryBegin = (signIn: SignIn) => dir.beginScopeSignIn(w.tenant, w.scope, signIn, audit(null));
      const begin = (signIn: SignIn) => {
        const begun = tryBegin(signIn);
        if (!('hold' in begun)) throw new Error(`refused: ${begun.refused}`);
        return begun.hold;
      };
      const record = (signIn: SignIn, hold: string) => dir.recordScopeSignIn(w.tenant, w.scope, signIn, audit(signIn), hold);
      const deliver = (signIn: SignIn) => record(signIn, begin(signIn));
      const recorded = () => {
        const row = sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, w.scope).one();
        return row['issuer'] === null ? null : row;
      };
      const lastAudit = () => {
        const rows = sql.exec(`SELECT before, after FROM _substrat_admin_log WHERE action = 'recordScopeSignIn' AND scope_id = ? ORDER BY rowid`, w.scope).toArray();
        const last = rows.at(-1)!;
        return { count: rows.length, before: JSON.parse(String(last['before'])), after: JSON.parse(String(last['after'])) };
      };
      // The hold's minute, and the taint window's ten, passed.
      const lapse = () => sql.exec(`UPDATE scope_sign_in_holds SET until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);
      const windowEnds = () => sql.exec(`UPDATE scope_sign_in_holds SET taint_until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);

      expect(dir.beginScopeSignIn(ulid(), w.scope, A, audit(null)), 'another tenant').toEqual({ refused: 'not_found' });
      // A holds the scope: B is refused until A's record, which releases it.
      const a = begin(A);
      expect(tryBegin(B)).toEqual({ refused: 'busy' });
      expect(record(A, a)).toBe(true);
      expect(recorded()).toEqual(A);
      // B changes it: cleared as it begins (audited), recorded once delivered. The same again writes nothing.
      const b = begin(B);
      expect(recorded()).toBeNull();
      expect(lastAudit()).toEqual({ count: 2, before: { signIn: A }, after: { signIn: null } });
      expect(record(B, b)).toBe(true);
      expect(recorded()).toEqual(B);
      expect(deliver(B)).toBe(true);
      expect(lastAudit()).toEqual({ count: 3, before: { signIn: null }, after: { signIn: B } });

      // A changing delivery whose record never comes leaves null, not the sign-in it replaced. Its
      // hold lapses unreleased, so for the window every delivery records null; then one records.
      begin(A);
      expect(recorded()).toBeNull();
      lapse();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toBeNull();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toBeNull();
      windowEnds();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toEqual(A);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM scope_sign_in_holds`).one()['n']).toBe(0);

      // A's hold lapses and B takes it over: either may land at the instance last, so neither is recorded.
      const a2 = begin(A);
      lapse();
      const b2 = begin(B);
      expect(record(A, a2)).toBe(true);
      expect(record(B, b2)).toBe(true);
      expect(recorded()).toBeNull();
      windowEnds();

      // An abandoned delivery frees the scope at once, and opens the window.
      dir.abandonScopeSignIn(w.tenant, w.scope, begin(A));
      expect(deliver(A)).toBe(true);
      expect(recorded()).toBeNull();
      windowEnds();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toEqual(A);

      // A record after its hold's time, though nobody took the hold over, records null and opens the window.
      const late = begin(A);
      lapse();
      expect(record(A, late)).toBe(true);
      expect(recorded()).toBeNull();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toBeNull();
      windowEnds();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toEqual(A);

      // A delivery made with recording off, while a held one is in flight, clears the record and
      // taints the hold, so the held one records null too; with nothing recorded, the clear writes
      // nothing and still taints.
      const unheldClear = () => dir.recordScopeSignIn(w.tenant, w.scope, null, audit(null));
      const d = begin(A);
      expect(unheldClear()).toBe(true);
      expect(record(A, d)).toBe(true);
      expect(recorded()).toBeNull();
      const e = begin(A);
      expect(unheldClear()).toBe(true);
      expect(record(A, e)).toBe(true);
      expect(recorded()).toBeNull();
      expect(deliver(A)).toBe(true);
      expect(recorded()).toEqual(A);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM scope_sign_in_holds`).one()['n']).toBe(0);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(w.host), 'json')).toMatchObject({ sign_in: { issuer: A.issuer, client_id: 'a' } });
    });
  });

  it("records a delivery's sign-in only while the scope serves the version it went into, so an older push never overwrites a newer one's (#4134)", async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      type SignIn = { issuer: string; clientId: string };
      const dir = instance as unknown as Directory & {
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, hold?: string, versionId?: string): boolean;
        beginScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, versionId?: string): { hold: string } | { refused: 'busy' | 'not_found' };
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const [v1, v2] = [`${w.vertical}-v1`, `${w.vertical}-v2`];
      const A = { issuer: 'https://issuer.example.com', clientId: 'a' };
      const B = { ...A, clientId: 'b' };
      const audit = (signIn: SignIn | null) => ({
        id: ulid(), actor: 'staff', action: 'recordScopeSignIn', tenantId: w.tenant, scopeId: w.scope,
        vertical: null, before: null, after: { signIn }, at: AT,
      });
      const begin = (signIn: SignIn, version: string) => {
        const begun = dir.beginScopeSignIn(w.tenant, w.scope, signIn, audit(null), version);
        if (!('hold' in begun)) throw new Error(`refused: ${begun.refused}`);
        return begun.hold;
      };
      const record = (signIn: SignIn, hold: string, version: string) => dir.recordScopeSignIn(w.tenant, w.scope, signIn, audit(signIn), hold, version);
      const bind = (version: string) => sql.exec(`UPDATE scopes SET vertical_version_id = ? WHERE scope_id = ?`, version, w.scope);
      const recorded = () => {
        const row = sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, w.scope).one();
        return row['issuer'] === null ? null : row;
      };
      const audits = () => sql.exec(`SELECT COUNT(*) AS n FROM _substrat_admin_log WHERE action = 'recordScopeSignIn' AND scope_id = ?`, w.scope).one()['n'];
      const holds = () => sql.exec(`SELECT COUNT(*) AS n FROM scope_sign_in_holds WHERE scope_id = ?`, w.scope).one()['n'];
      const detached = () => sql.exec(`SELECT COUNT(*) AS n FROM scope_sign_in_detached WHERE scope_id = ?`, w.scope).one()['n'];

      // The issue's race: push A (v1) stalls, push B binds v2 and records B, then A delivers into v1's
      // deployment. A's hold is detached: it clears nothing, holds nobody back, and its record writes nothing.
      bind(v2);
      expect(record(B, begin(B, v2), v2)).toBe(true);
      expect(recorded()).toEqual(B);
      const before = audits();
      const stale = begin(A, v1);
      expect(recorded()).toEqual(B);
      expect(holds()).toBe(0);
      expect(record(B, begin(B, v2), v2), 'a delivery for the served version is not held back').toBe(true);
      expect(record(A, stale, v1)).toBe(true);
      expect(recorded()).toEqual(B);
      expect(audits()).toBe(before);

      // A held delivery whose scope is rebound away before its record writes nothing more (its begin
      // already cleared the sign-in it was replacing), and releases its hold.
      const moved = begin(A, v2);
      expect(recorded()).toBeNull();
      bind(v1);
      expect(record(A, moved, v2)).toBe(true);
      expect(recorded()).toBeNull();
      expect(holds()).toBe(0);

      // A detached delivery whose version the scope is rebound to before its record records null: which
      // delivery that version's instance applied last is not known.
      expect(record(A, begin(A, v1), v1)).toBe(true);
      expect(recorded()).toEqual(A);
      const late = begin(B, v2);
      bind(v2);
      expect(record(B, late, v2)).toBe(true);
      expect(recorded()).toBeNull();
      expect(detached()).toBe(0);
    });
  });

  it('records null for a version while a detached delivery into it may still land, and lets other versions record meanwhile (#4134)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      type SignIn = { issuer: string; clientId: string };
      const dir = instance as unknown as Directory & {
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, hold?: string, versionId?: string): boolean;
        beginScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, versionId?: string): { hold: string } | { refused: 'busy' | 'not_found' };
        abandonScopeSignIn(tenantId: string, scopeId: string, hold: string): void;
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const [v1, v2] = [`${w.vertical}-v1`, `${w.vertical}-v2`];
      const A = { issuer: 'https://issuer.example.com', clientId: 'a' };
      const B = { ...A, clientId: 'b' };
      const audit = (signIn: SignIn | null) => ({
        id: ulid(), actor: 'staff', action: 'recordScopeSignIn', tenantId: w.tenant, scopeId: w.scope,
        vertical: null, before: null, after: { signIn }, at: AT,
      });
      const begin = (signIn: SignIn, version: string) => {
        const begun = dir.beginScopeSignIn(w.tenant, w.scope, signIn, audit(null), version);
        if (!('hold' in begun)) throw new Error(`refused: ${begun.refused}`);
        return begun.hold;
      };
      const record = (signIn: SignIn, hold: string, version: string) => dir.recordScopeSignIn(w.tenant, w.scope, signIn, audit(signIn), hold, version);
      const deliver = (signIn: SignIn, version: string) => record(signIn, begin(signIn, version), version);
      const bind = (version: string) => sql.exec(`UPDATE scopes SET vertical_version_id = ? WHERE scope_id = ?`, version, w.scope);
      const recorded = () => {
        const row = sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, w.scope).one();
        return row['issuer'] === null ? null : row;
      };
      const windowEnds = () => sql.exec(`UPDATE scope_sign_in_detached SET taint_until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);

      // The review's interleaving: a delivery into v1 starts detached while v2 serves, the scope is bound
      // back to v1, and a second delivery into v1 records; the detached one times out and is abandoned,
      // and may still land after it. The second records null, and so does every v1 delivery in the window.
      bind(v2);
      const lost = begin(A, v1);
      expect(deliver(B, v2), 'another version records meanwhile').toBe(true);
      expect(recorded()).toEqual(B);
      bind(v1);
      expect(deliver(B, v1)).toBe(true);
      expect(recorded()).toBeNull();
      dir.abandonScopeSignIn(w.tenant, w.scope, lost);
      expect(deliver(B, v1)).toBe(true);
      expect(recorded()).toBeNull();
      windowEnds();
      expect(deliver(B, v1)).toBe(true);
      expect(recorded()).toEqual(B);

      // Judged at the record too: a held delivery of what v1 records (so its begin cleared nothing),
      // overtaken by a detached one into v1 begun while v2 served, records null; the detached one's
      // record ends it, and v1 records again.
      const held = begin(B, v1);
      expect(recorded()).toEqual(B);
      bind(v2);
      const overtaking = begin(A, v1);
      bind(v1);
      expect(record(B, held, v1)).toBe(true);
      expect(recorded()).toBeNull();
      expect(record(A, overtaking, v1)).toBe(true);
      expect(deliver(A, v1)).toBe(true);
      expect(recorded()).toEqual(A);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM scope_sign_in_detached WHERE scope_id = ?`, w.scope).one()['n']).toBe(0);
    });
  });

  it('clears the recorded sign-in when a bind serves a version a detached delivery may still land in, with no later record needed (#4134)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      type SignIn = { issuer: string; clientId: string };
      const dir = instance as unknown as Directory & {
        recordScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, hold?: string, versionId?: string): boolean;
        beginScopeSignIn(tenantId: string, scopeId: string, signIn: SignIn | null, audit: unknown, versionId?: string): { hold: string } | { refused: 'busy' | 'not_found' };
        abandonScopeSignIn(tenantId: string, scopeId: string, hold: string): void;
        bindScopeVersion(scopeId: string, versionId: string, verticalSlug: string, expectedVersionId?: string | null,
          expectedErasureEpoch?: number, confirmMove?: unknown, servingRef?: string, expectedServing?: unknown, audit?: unknown): Promise<unknown>;
      };
      const sql = state.storage.sql;
      const w = seed(sql);
      const [v1, v2] = [`${w.vertical}-v1`, `${w.vertical}-v2`];
      const A = { issuer: 'https://issuer.example.com', clientId: 'a' };
      const B = { ...A, clientId: 'b' };
      const audit = (action: string, signIn: SignIn | null) => ({
        id: ulid(), actor: 'staff', action, tenantId: w.tenant, scopeId: w.scope,
        vertical: null, before: null, after: { signIn }, at: AT,
      });
      const begin = (signIn: SignIn, version: string) => {
        const begun = dir.beginScopeSignIn(w.tenant, w.scope, signIn, audit('recordScopeSignIn', null), version);
        if (!('hold' in begun)) throw new Error(`refused: ${begun.refused}`);
        return begun.hold;
      };
      const recorded = () => {
        const row = sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, w.scope).one();
        return row['issuer'] === null ? null : row;
      };
      const lastSignInAudit = () => {
        const row = sql.exec(`SELECT before, after FROM _substrat_admin_log WHERE action = 'recordScopeSignIn' AND scope_id = ? ORDER BY rowid DESC LIMIT 1`, w.scope).one();
        return { before: JSON.parse(String(row['before'])), after: JSON.parse(String(row['after'])) };
      };

      // B is recorded while v2 serves; a delivery of A into v1 begins detached.
      sql.exec(`UPDATE scopes SET vertical_version_id = ? WHERE scope_id = ?`, v2, w.scope);
      expect(dir.recordScopeSignIn(w.tenant, w.scope, B, audit('recordScopeSignIn', B), begin(B, v2), v2)).toBe(true);
      expect(recorded()).toEqual(B);
      const lost = begin(A, v1);
      // The scope is bound back to v1 before A times out: B is cleared in the bind, audited, since A may land in v1 late.
      expect(await dir.bindScopeVersion(w.scope, v1, w.vertical, undefined, undefined, undefined, undefined, undefined, audit('bindScopeVersion', null))).toBe('judged');
      expect(recorded()).toBeNull();
      expect(lastSignInAudit()).toEqual({ before: { signIn: B }, after: { signIn: null } });
      // A times out and is abandoned, and a follow-up delivery of B fails before its record: B is not trusted again.
      dir.abandonScopeSignIn(w.tenant, w.scope, lost);
      dir.abandonScopeSignIn(w.tenant, w.scope, begin(B, v1));
      expect(recorded()).toBeNull();
      // A bind onto a version with no detached delivery in flight leaves the record alone. The windows end;
      // the abandoned hold still opens one at the next begin, so that delivery records null, and the one after B.
      const windowsEnd = () => {
        sql.exec(`UPDATE scope_sign_in_detached SET taint_until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);
        sql.exec(`UPDATE scope_sign_in_holds SET taint_until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, w.scope);
      };
      windowsEnd();
      expect(dir.recordScopeSignIn(w.tenant, w.scope, B, audit('recordScopeSignIn', B), begin(B, v1), v1)).toBe(true);
      expect(recorded()).toBeNull();
      windowsEnd();
      expect(dir.recordScopeSignIn(w.tenant, w.scope, B, audit('recordScopeSignIn', B), begin(B, v1), v1)).toBe(true);
      expect(recorded()).toEqual(B);
      expect(await dir.bindScopeVersion(w.scope, v2, w.vertical, undefined, undefined, undefined, undefined, undefined, audit('bindScopeVersion', null))).toBe('judged');
      expect(recorded()).toEqual(B);
    });
  });

  it('never publishes a residency-pinned route, and the directory still answers it (K-36)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql, { jurisdiction: 'eu' });
      // The router's miss asks to publish; a pinned route is not even queued.
      expect(dir.readRoute(w.host, { publish: true })).toMatchObject({ scope_id: w.scope });
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(w.host))).toBeNull();
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM route_read_model_outbox`).one()).toEqual({ n: 0 });
    });
  });

  it('reads regional policy and release together across an in-place serve and excludes pinned routes', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      expect(await dir.readRegionRoute(w.host, w.tenant)).toMatchObject({
        release: w.vertical + '-v1', target: { outboundHosts: ['one.example'] },
      });
      sql.exec('UPDATE verticals SET serving_version_id = ? WHERE slug = ?', w.vertical + '-v2', w.vertical);
      expect(await dir.readRegionRoute(w.host, w.tenant)).toMatchObject({
        release: w.vertical + '-v2', target: { outboundHosts: ['two.example'] },
      });
      sql.exec("UPDATE hostnames SET region = 'eu' WHERE hostname = ?", w.host);
      expect(await dir.readRegionRoute(w.host, w.tenant)).toBeUndefined();
      const pinned = seed(sql, { jurisdiction: 'us' });
      expect(await dir.readRegionRoute(pinned.host, pinned.tenant)).toBeUndefined();
    });
  });

  it('names no pinned hostname in any KV value: a scope holding one publishes no route at all', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(w.host))).not.toBeNull();
      // A pinned sibling joins the scope: the unpinned route would list its name, so it goes.
      const pinned = `eu-${w.host}`;
      state.storage.sql.exec(
        `INSERT INTO hostnames (hostname, tenant_id, scope_id, vertical_slug, surface, region, status, created_at)
         VALUES (?, ?, ?, ?, 'eu', 'eu', 'active', ?)`,
        pinned, w.tenant, w.scope, w.vertical, AT,
      );
      const before = (dir as unknown as { routeReadModelStatus(): Record<string, number> }).routeReadModelStatus();
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(w.host))).toBeNull();
      expect(dir.readRoute(w.host)).toMatchObject({ scope_hostnames: [pinned, w.host].sort() });
      // The dry run counts by the same rule: both names are now left to the directory, none routable.
      state.storage.sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, w.scope);
      const after = (dir as unknown as { routeReadModelStatus(): Record<string, number> }).routeReadModelStatus();
      expect({ routable: after['routable']! - before['routable']!, refused: after['refused']! - before['refused']! })
        .toEqual({ routable: 0, refused: 1 });
    });
  });

  it('a write KV took and the ledger never confirmed is undone when the route goes', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      // The object stopped between KV accepting the put and the ledger confirming it.
      state.storage.sql.exec(`UPDATE route_read_model_published SET digest = 'uncertain' WHERE key = ?`, `h:${w.host}`);
      state.storage.sql.exec(`DELETE FROM hostnames WHERE hostname = ?`, w.host);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(w.host))).toBeNull();
    });
  });

  it('a route the directory holds and KV does not is published when the router misses it', async () => {
    const w = await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const world = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      // As before a backfill: in the directory, nowhere in KV.
      await env.TEST_ROUTES.delete(routeKvKey(world.host));
      state.storage.sql.exec(`DELETE FROM route_read_model_published WHERE key = ?`, `h:${world.host}`);
      return world;
    });
    // Three real requests through the router's resolver: the first misses and asks the directory,
    // and none of them meets a stub an earlier request created ("Cannot perform I/O…").
    for (let i = 0; i < 3; i++) {
      const res = await SELF.fetch(`https://router.test/route-read-model?host=${w.host}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ tenantId: w.tenant, scopeId: w.scope });
    }
    await runInDurableObject(stub(), async (instance) => (instance as unknown as Directory).settleRouteReadModel());
    expect(await env.TEST_ROUTES.get(routeKvKey(w.host), 'json')).toMatchObject({ scope_id: w.scope });
  });

  it('a directory method publishes its own writes, with nobody asking', async () => {
    const w = await runInDurableObject(stub(), async (instance, state) => {
      const world = seed(state.storage.sql);
      await (instance as unknown as Directory).settleRouteReadModel();
      return world;
    });
    const added = `rpc-${w.host}`;
    // Over RPC, the way the control plane's coordinator calls it: the publish follows the call.
    const directory = stub() as unknown as Directory;
    await directory.upsertHostname({
      hostname: added, tenantId: w.tenant, scopeId: w.scope, verticalSlug: w.vertical,
      surface: 'rpc', region: null, canonical: false, createdAt: AT,
    });
    await directory.setHostnameStatus(added, 'active', null);
    await expect.poll(() => env.TEST_ROUTES.get(routeKvKey(w.host), 'json'), { timeout: 2_000 }).toMatchObject({
      scope_hostnames: [added, w.host].sort(),
    });
  });

  it('a restore re-publishes the restored directory and deletes what it no longer routes', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const kept = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      const dump = await dir.exportDump();
      expect((dump as Array<{ name: string }>).map((t) => t.name).filter((n) => n.startsWith('route_read_model'))).toEqual([]);
      const later = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(later.host))).not.toBeNull();

      await dir.importDump(dump);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(routeKvKey(later.host))).toBeNull();
      expect(await fromModel(kept.host)).toEqual(toRouteTarget(dir.readRoute(kept.host)));
      expect(await fromModel(kept.host)).toMatchObject({ scopeId: kept.scope });
    });
  });

  it('refuses a restore whose dump names a read-model table, in any case, before touching anything', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      const name = 'Route_Read_Model_Published';
      const crafted = {
        name,
        ddl: `CREATE TABLE ${name} (key TEXT PRIMARY KEY, digest TEXT NOT NULL, at TEXT NOT NULL)`,
        columns: ['key', 'digest', 'at'],
        rows: [[`h:${w.host}`, 'forged', AT]],
      };
      await expect(dir.importDump([...(await dir.exportDump()), crafted])).rejects.toThrow(/route_read_model_published/i);
      // Nothing was dropped or loaded: the ledger still holds the real digest.
      const row = state.storage.sql.exec(`SELECT digest FROM route_read_model_published WHERE key = ?`, `h:${w.host}`).one();
      expect(row['digest']).not.toBe('forged');
      expect(await fromModel(w.host)).toEqual(toRouteTarget(dir.readRoute(w.host)));
    });
  });

  it('a key KV keeps refusing goes to the back and does not hold back the one queued behind it', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const stuck = seed(state.storage.sql);
      const healthy = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      const sql = state.storage.sql;
      // Both re-dirtied, the refused one first in the queue.
      sql.exec(`UPDATE route_read_model_published SET digest = 'uncertain' WHERE key IN (?, ?)`, `h:${stuck.host}`, `h:${healthy.host}`);
      await env.TEST_ROUTES.delete(routeKvKey(healthy.host));
      sql.exec(`INSERT INTO route_read_model_outbox (key) VALUES (?), (?)`, `h:${stuck.host}`, `h:${healthy.host}`);
      const refusing: RouteKvWriter = {
        get: (k) => env.TEST_ROUTES.get(k),
        put: async (k, v) => {
          if (k === routeKvKey(stuck.host)) throw new Error('KV refused');
          await env.TEST_ROUTES.put(k, v);
        },
        delete: (k) => env.TEST_ROUTES.delete(k),
      };
      await expect(new RouteReadModelPublisher(sql, refusing).flush()).rejects.toThrow(/refused 1 key/);
      expect(await fromModel(healthy.host)).toEqual(toRouteTarget(dir.readRoute(healthy.host)));
      // The refused key is still queued, for the alarm's retry.
      expect(sql.exec(`SELECT COUNT(*) AS n FROM route_read_model_outbox WHERE key = ?`, `h:${stuck.host}`).one()).toEqual({ n: 1 });
    });
  });

  it('a namespace that is not the ledger’s (marker gone) has every entry published into it again', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      // As if ROUTES were pointed at an empty namespace: the entry and the marker are gone.
      await env.TEST_ROUTES.delete(routeKvKey(w.host));
      await env.TEST_ROUTES.delete(ROUTE_LEDGER_MARKER_KEY);
      // What a restart (or the alarm, when the check had failed) runs.
      const reset = await new RouteReadModelPublisher(state.storage.sql, env.TEST_ROUTES as unknown as RouteKvWriter).verifyNamespace();
      expect(reset).toBe(true);
      await dir.settleRouteReadModel();
      expect(await fromModel(w.host)).toEqual(toRouteTarget(dir.readRoute(w.host)));
      expect(await env.TEST_ROUTES.get(ROUTE_LEDGER_MARKER_KEY)).not.toBeNull();
    });
  });

  it('the scheduled reconcile repairs an entry that drifted from the directory', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql);
      await dir.settleRouteReadModel();
      // A write that reached KV but not the ledger, or the reverse: the two disagree.
      await env.TEST_ROUTES.put(routeKvKey(w.host), JSON.stringify({ v: 1, drifted: true }));
      state.storage.sql.exec(`UPDATE route_read_model_published SET digest = 'drifted' WHERE key = ?`, `h:${w.host}`);
      // Every source, whole: the suite's directory is small.
      let queued = 0;
      for (let pass = 0; pass < 3; pass++) queued += (await dir.reconcileRouteReadModel({ limit: 1_000 }))?.queued ?? 0;
      expect(queued).toBeGreaterThan(0);
      // The reconcile starts the publish and does not wait for it; settling is the caller's choice.
      await dir.settleRouteReadModel();
      expect(await fromModel(w.host)).toEqual(toRouteTarget(dir.readRoute(w.host)));
    });
  });
});
