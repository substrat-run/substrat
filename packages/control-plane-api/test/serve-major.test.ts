import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import {
  createWfpUploader,
  DEV_ACTOR_HEADER,
  majorServingRefFor,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * K-65 (#3539 part 2): a listed app's new major is served from a script of its own, beside the
 * major it supersedes, whose script, installs and data stay where they are. Driven through the
 * REAL uploader (`createWfpUploader`, Cloudflare stubbed at `fetch`), so what is asserted is what
 * the runtime would be sent: a fresh script with its full class set, then in-place uploads within
 * the new major, and nothing more to the earlier one.
 */
describe('a serving script per major (K-65, #3539 part 2)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const puts: { script: string; meta: Record<string, any> }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-serve-major-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
    });
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'majors', name: 'majors' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** A `Date` whose clock reads `from`, then a millisecond later on every read after. */
  function tickingDate(from: number): DateConstructor {
    const Real = Date;
    let at = from;
    const read = () => at++;
    return class extends Real {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(read());
        else super(...(args as [string | number | Date]));
      }
      static override now() {
        return read();
      }
    } as DateConstructor;
  }

  function stubCloudflare() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const script = decodeURIComponent(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length).split('/')[0]!);
          puts.push({ script, meta: JSON.parse(await (init.body.get('metadata') as File).text()) });
        }
        return new Response('{}', { status: 200 });
      }),
    );
  }

  const manifest = (version: string, migration = 'g1') => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: 'm1', permission: 'p1', migration },
    registry: { permissions: [], roles: [], entityGrants: [] },
  });
  /** Pushed, and admitted by staff: a listed app's prod takes no self-admitted version (#2565). */
  const release = async (version: string, migration = 'g1', name = 'shelf'): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(manifest(version, migration))));
    fd.set('tenant', 'majors');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    if ((await host.admin.getVersion(staff, v.id, v.verticalSlug))?.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
    return v;
  };
  const promote = (slug: string, versionId: string, extra: Record<string, unknown> = {}) =>
    app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId, ...extra }),
    });

  it('serves a new major from a script of its own, keeps the earlier one, and replaces only its own within the major', async () => {
    stubCloudflare();
    // Created private, then listed before its first release.
    const { verticalSlug: slug } = await release('0.0.1');
    await host.admin.setVerticalListed(staff, slug, true);
    const stem = stableDeploymentRefFor(slug);
    const m2 = majorServingRefFor(slug, 2);

    const one = await release('1.0.0');
    expect((await promote(slug, one.id)).status).toBe(200);
    expect(puts.at(-1)).toMatchObject({ script: stem, meta: { migrations: { new_tag: 'v1', new_sqlite_classes: ['ScopeDO'] } } });

    // The end date is judged before anything moves: too soon, or stated on a promote within the major.
    const two = await release('2.0.0');
    const tooSoon = await promote(slug, two.id, { earlierMajorEndsAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(tooSoon.status, await tooSoon.clone().text()).toBe(400);
    expect(await tooSoon.text()).toContain('earlier than K-65 allows');
    const within = await release('1.1.0');
    const stated = await promote(slug, within.id, { earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' });
    expect(stated.status).toBe(400);
    expect(await stated.text()).toContain('only on the promote that releases');
    expect((await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId).toBe(one.id);

    // The new major: a fresh script, every class declared, no binding carried from the earlier one.
    const putsBefore = puts.length;
    const endsAt = '2099-01-01T00:00:00.000Z';
    const res = await promote(slug, two.id, { earlierMajorEndsAt: endsAt });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(puts.slice(putsBefore).map((p) => p.script)).toEqual([m2]);
    expect(puts.at(-1)!.meta['migrations']).toEqual({ new_tag: 'v1', new_sqlite_classes: ['ScopeDO'] });
    expect(puts.at(-1)!.meta).not.toHaveProperty('keep_bindings');
    expect(await host.admin.verticalServing(staff, slug)).toMatchObject({
      ref: m2, versionId: two.id, migrationTag: 'v1', earlier: [{ ref: stem, versionId: one.id }],
    });
    const earlier = (await host.admin.listVerticals(staff)).find((v) => v.slug === slug)?.earlierMajors;
    expect(earlier).toEqual([expect.objectContaining({ major: 1, ref: stem, versionId: one.id, endsAt })]);

    // Within the new major, its own script is replaced in place, and the earlier one is left alone.
    const next = await release('2.1.0');
    expect((await promote(slug, next.id)).status).toBe(200);
    expect(puts.at(-1)).toMatchObject({ script: m2, meta: { keep_bindings: ['secret_text', 'secret_key'] } });
    expect(puts.at(-1)!.meta).not.toHaveProperty('migrations');
    expect(await host.admin.verticalServing(staff, slug)).toMatchObject({ ref: m2, versionId: next.id, earlier: [{ ref: stem, versionId: one.id }] });

    // A release into the earlier major that does not name it is refused, and names the door.
    const back = await release('1.2.0');
    const refused = await promote(slug, back.id);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('earlierMajor: 1');

    // Named (#3539): served on major 1's own script, in place, its secrets kept and no class migration;
    // prod and major 2 do not move. A version labelled in another major is refused before any upload.
    const putsBack = puts.length;
    const wrong = await promote(slug, next.id, { earlierMajor: 1 });
    expect(wrong.status).toBe(409);
    expect(await wrong.text()).toContain('2.1.0 is in major 2, not 1');
    expect(puts.length).toBe(putsBack);
    const into = await promote(slug, back.id, { earlierMajor: 1 });
    expect(into.status, await into.clone().text()).toBe(200);
    expect(await into.json()).toMatchObject({ versionId: next.id, earlierMajor: { major: 1, versionId: back.id } });
    expect(puts.slice(putsBack).map((p) => p.script)).toEqual([stem]);
    expect(puts.at(-1)).toMatchObject({ meta: { keep_bindings: ['secret_text', 'secret_key'] } });
    expect(puts.at(-1)!.meta).not.toHaveProperty('migrations');
    expect(await host.admin.verticalServing(staff, slug)).toMatchObject({
      ref: m2, versionId: next.id, earlier: [{ ref: stem, versionId: back.id }],
    });
    expect((await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId).toBe(next.id);

    // A third major with no stated end: major 2 is served 90 days from the new one's first serve,
    // measured from the instant recorded. The clock ticks a millisecond on every read, so an end
    // taken from a second read of it (#3539: one in the API, another in the adapter) comes up short.
    const three = await release('3.0.0');
    const before = Date.now();
    vi.stubGlobal('Date', tickingDate(before));
    expect((await promote(slug, three.id)).status).toBe(200);
    vi.unstubAllGlobals();
    expect(puts.at(-1)!.script).toBe(majorServingRefFor(slug, 3));
    const majors = (await host.admin.listVerticals(staff)).find((v) => v.slug === slug)?.earlierMajors ?? [];
    expect(majors.map((m) => [m.major, m.ref])).toEqual([[1, stem], [2, m2]]);
    const two90 = majors[1]!;
    expect((Date.parse(two90.endsAt) - Date.parse(two90.supersededAt)) / 86_400_000).toBe(90);
    expect(Date.parse(two90.supersededAt)).toBeGreaterThanOrEqual(before);
  });

  // K-79 (amended): a release into an earlier major takes no copy, so one that changes the database there
  // is refused until a person acknowledges how many installs in how many teams run on that major's script.
  it('a release into an earlier major that changes the database asks for the counts; one that does not is not asked', async () => {
    stubCloudflare();
    const { verticalSlug: slug } = await release('0.0.1', 'g1', 'ledger');
    await host.admin.setVerticalListed(staff, slug, true);
    const one = await release('1.0.0', 'g1', 'ledger');
    expect((await promote(slug, one.id)).status).toBe(200);
    const team = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: team, slug: 'ledger-team', name: 'ledger-team' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: team, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, team, s);
    await host.admin.bindScopeVersion(staff, team, s, one.id);
    await host.admin.setScopeServingRef(staff, team, s, stableDeploymentRefFor(slug));
    const two = await release('2.0.0', 'g1', 'ledger');
    expect((await promote(slug, two.id, { earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' })).status).toBe(200);

    const same = await release('1.1.0', 'g1', 'ledger');
    expect((await promote(slug, same.id, { earlierMajor: 1 })).status).toBe(200);
    const changed = await release('1.2.0', 'g2', 'ledger');
    const read = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${changed.id}/migrations?base=${same.id}`, { headers: auth });
    const review = ((await read.json()) as { review: object }).review;
    const refused = await promote(slug, changed.id, { earlierMajor: 1, acknowledge: { migrationChange: true, review } });
    expect(refused.status, await refused.clone().text()).toBe(412);
    expect(await refused.json()).toMatchObject({ reason: 'pre_promote_no_copy', noCopy: { installs: 1, teams: 1 } });
  });

  it('a promote of a private app moves the version of the installs on the script it serves, and of no other', async () => {
    stubCloudflare();
    const { verticalSlug: slug } = await release('0.0.1', 'g1', 'binder');
    await host.admin.setVerticalListed(staff, slug, true);
    const team = (await host.admin.listTenants(staff)).find((t) => t.slug === 'majors')!.id;
    /** An install of the app's own team, born on the script served now and bound to `versionId`. */
    const install = async (versionId: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: team, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, team, s);
      await host.admin.bindScopeVersion(staff, team, s, versionId);
      return s;
    };
    const one = await release('1.0.0', 'g1', 'binder');
    expect((await promote(slug, one.id)).status).toBe(200);
    const onOne = await install(one.id);
    const two = await release('2.0.0', 'g1', 'binder');
    expect((await promote(slug, two.id, { earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' })).status).toBe(200);
    const onTwo = await install(two.id);
    await host.admin.setVerticalListed(staff, slug, false);

    const next = await release('2.1.0', 'g1', 'binder');
    const res = await promote(slug, next.id);
    expect(res.status, await res.clone().text()).toBe(200);
    // It stays where it was, as it does when a listed app's new major is served, so nothing is named as not moved.
    expect(await res.json()).not.toHaveProperty('installsNotMoved');
    const record = (s: typeof onOne) => host.admin.getScopeRecord(staff, team, s);
    expect(await record(onTwo)).toMatchObject({ servingRef: majorServingRefFor(slug, 2), verticalVersionId: next.id });
    expect(await record(onOne)).toMatchObject({ servingRef: stableDeploymentRefFor(slug), verticalVersionId: one.id });
  });
});
