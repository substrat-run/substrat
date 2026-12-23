import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CONNECTOR_RECORDING_BYTES_MAX, connectionId, domainEvent, ENVIRONMENT_CHECKPOINT_REASON, ENVIRONMENT_SETTING_VALUE_MAX, platformActorId, principalId, scopeId, scrubPeerRecording, scrubRecording, tenantId, type ConnectorRecording, type PlatformActorId, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { previewScopeSlug, promoteReviewDigest, recordedStoreClasses, ulid, type ScopeHost } from '@substrat-run/kernel';
import { fixtureVersion } from './fixture-version.js';
import { heldVersion } from './held-migrations.js';

/** D-83 (#3530 step 3): what the environments suite needs of an adapter. */
export interface AppEnvironmentsFixture {
  host: ScopeHost;
  cleanup(): Promise<void>;
}

/**
 * An app's environments (D-83, #3530 step 3), on both adapters: production is what runs, with no
 * row and no step; a named environment is a name over the app's tagged, pinned preview.
 */
export function appEnvironmentsContractSuite(adapterName: string, makeFixture: () => Promise<AppEnvironmentsFixture>): void {
  describe(`an app's environments (D-83) [${adapterName}]`, () => {
    let fixture: AppEnvironmentsFixture;
    let host: ScopeHost;
    const staff: PlatformActorId = platformActorId.parse(ulid());
    const t: TenantId = tenantId.parse(ulid());
    const other: TenantId = tenantId.parse(ulid());
    const app = `env-${t.slice(-8).toLowerCase()}/crm`;
    const hostname = `crm-${t.toLowerCase()}.env.test.example`;
    let install: ScopeId;

    /** A scope provisioned the way an install or a preview is provisioned today. */
    const scope = async (tenant: TenantId, extra: Record<string, unknown> = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: app, ...extra });
      await host.admin.activateScope(staff, tenant, s);
      return s;
    };
    const preview = (tag: string, extra: Record<string, unknown> = {}) =>
      scope(t, { kind: 'preview', slug: previewScopeSlug(app, tag), forkedFrom: install, forkedAt: new Date().toISOString(), ...extra });
    const names = async (tenant: TenantId = t) => (await host.admin.listEnvironments(staff, tenant, app)).map((e) => [e.name, e.production, e.scopeIds]);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      for (const id of [t, other]) {
        await host.admin.createTenant(staff, { id, slug: `env-${id.slice(-10).toLowerCase()}`, name: 'Environments' });
      }
      install = await scope(t, { slug: 'crm' });
      await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: install, surface: 'app', region: null, canonical: true });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('an install provisioned as today reads as production, with no row and no step, and keeps serving', async () => {
      expect(await names()).toEqual([['prod', true, [install]]]);
      const [prod] = await host.admin.listEnvironments(staff, t, app);
      expect(prod).toMatchObject({ tenantId: t, vertical: app, createdAt: null, createdBy: null });
      // A tenant with no install of the app still has production, with no scopes.
      expect(await names(other)).toEqual([['prod', true, []]]);

      // Naming an environment beside it moves nothing production holds, and the install still serves.
      const staging = await preview('staging');
      await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'staging' });
      expect((await host.admin.listEnvironments(staff, t, app))[0]).toEqual(prod);
      expect((await host.admin.listHostnames(staff, { scopeId: install })).map((h) => h.hostname)).toEqual([hostname]);
      expect((await host.admin.getScopeRecord(staff, t, install))?.status).toBe('active');
      await host.getScope(principalId.parse(ulid()), t, install); // the K-3 gate a request passes still passes
      await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'staging' });
      await host.deleteSnapshot(staff, t, staging);
    });

    it('refuses a name over no preview, an expiring preview, and production', async () => {
      const define = (name: string) => host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name });
      await expect(define('nothing-here')).rejects.toMatchObject({ code: 'not_found' });
      const expiring = await preview('expiring', { expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
      await expect(define('expiring')).rejects.toMatchObject({ code: 'conflict' });
      await expect(define('prod')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(define('Not A Label')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'prod' })).rejects.toMatchObject({ code: 'conflict' });
      // Another tenant's preview of the same tag is not this tenant's to name.
      await scope(other, { kind: 'preview', slug: previewScopeSlug(app, 'theirs') });
      await expect(define('theirs')).rejects.toMatchObject({ code: 'not_found' });
      expect(await names()).toEqual([['prod', true, [install]]]);
      await host.deleteSnapshot(staff, t, expiring);
    });

    it("refuses a push's reap and an expiry on a named environment's preview in the write itself, and a name over a claimed preview", async () => {
      const named = await preview('held');
      await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'held' });
      const later = new Date(Date.now() + 3_600_000).toISOString();
      await expect(host.admin.setScopeExpiresAt(staff, t, named, later)).rejects.toMatchObject({ code: 'conflict' });
      await host.admin.setScopeExpiresAt(staff, t, named, null); // a pin is still a pin
      await expect(host.admin.beginScopeScriptReap(staff, t, named, { unlessEnvironment: true })).rejects.toMatchObject({ code: 'conflict' });
      const kept = await host.admin.getScopeRecord(staff, t, named);
      expect([kept?.status, kept?.expiresAt ?? null]).toEqual(['active', null]);
      expect(await names()).toEqual([['prod', true, [install]], ['held', false, [named]]]);

      // The other order: a preview a push has claimed takes no name.
      const claimed = await preview('claimed');
      await host.admin.beginScopeScriptReap(staff, t, claimed, { unlessEnvironment: true });
      await expect(host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'claimed' })).rejects.toMatchObject({ code: 'conflict' });
      expect(await names()).toEqual([['prod', true, [install]], ['held', false, [named]]]);

      await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'held' });
      for (const s of [named, claimed]) await host.deleteSnapshot(staff, t, s);
    });

    it('names a pinned preview, once, audits the scope and never the name, and follows the tag across a refresh', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const first = await preview('qa');
      const defined = await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' });
      expect(defined.created).toBe(true);
      expect(defined.environment).toMatchObject({ name: 'qa', production: false, scopeIds: [first], createdBy: staff });
      expect((await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' })).created).toBe(false);
      expect(await names()).toEqual([['prod', true, [install]], ['qa', false, [first]]]);
      expect(await names(other)).toEqual([['prod', true, []]]);

      // One row for the two defines: the repeat wrote nothing.
      const rows = (await host.admin.auditLog(staff, { action: ['defineEnvironment'], since })).filter((r) => r.scopeId === first);
      expect(rows.map((r) => [r.tenantId, r.actor, r.vertical])).toEqual([[t, staff, app]]);
      // The name is in no field of the row. Judged per value, not as a substring of the whole row: the
      // app's slug is built from a random id, which can itself contain the letters of the name.
      const after = (rows[0]!.after ?? {}) as Record<string, unknown>;
      expect(after).not.toHaveProperty('name');
      expect(Object.values(after)).not.toContain('qa');

      // A refresh reaps the old preview and mints a new scope under the same tag: the name follows.
      await host.deleteSnapshot(staff, t, first);
      expect(await names()).toEqual([['prod', true, [install]], ['qa', false, []]]);
      const second = await preview('qa');
      expect(await names()).toEqual([['prod', true, [install]], ['qa', false, [second]]]);

      // Removing the name leaves the preview, an ordinary pinned preview again.
      expect(await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' })).toEqual({ removed: true });
      expect(await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' })).toEqual({ removed: false });
      expect(await names()).toEqual([['prod', true, [install]]]);
      expect((await host.admin.getScopeRecord(staff, t, second))?.status).toBe('active');
      const removed = (await host.admin.auditLog(staff, { action: ['removeEnvironment'], since })).filter((r) => r.scopeId === second);
      expect(removed).toHaveLength(1);
    });

    it('serves a named environment from a script of its own, under its preview\'s version, and production moves nothing (#3530 step 4)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const slug = `envsrv-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const version = async (outbound: string): Promise<string> => {
        const id = ulid();
        // #3638: both versions hold the same migrations, so the environment's serve has none to acknowledge.
        await host.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: `${slug}-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({
            version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', outbound: [outbound],
            registry: { permissions: [], roles: [], entityGrants: [] }, digests: { manifest: 'm', permission: 'p', migration: 'g' },
          }),
        }));
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const v1 = await version('prod.example');
      const v2 = await version('staging.example');
      const prodRef = `${slug}-serving`;
      await host.admin.setVerticalServing(staff, slug, { ref: prodRef, versionId: v1, doClasses: ['ScopeDO'], migrationTag: 'v1' });
      // The install is provisioned as today, born on production's serving script.
      const live = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: live, vertical: slug, slug });
      await host.admin.activateScope(staff, t, live);
      await host.admin.bindScopeVersion(staff, t, live, v1);
      const liveHost = `${slug}.env.test.example`;
      await host.admin.bindHostname(staff, { hostname: liveHost, tenantId: t, scopeId: live, surface: 'app', region: null, canonical: true });
      await host.admin.setHostnameStatus(staff, liveHost, 'active');
      const stage = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging'),
        forkedFrom: live, forkedAt: new Date().toISOString(),
      });
      await host.admin.activateScope(staff, t, stage);
      await host.admin.bindScopeVersion(staff, t, stage, v1);
      const stageHost = `${slug}--staging.env.test.example`;
      await host.admin.bindHostname(staff, { hostname: stageHost, tenantId: t, scopeId: stage, surface: 'app', region: null, canonical: false });
      await host.admin.setHostnameStatus(staff, stageHost, 'active');
      const input = { tenantId: t, vertical: slug, name: 'staging' };
      await host.admin.defineEnvironment(staff, input);
      const liveBefore = await host.admin.resolveHostname(liveHost);
      expect(liveBefore).toMatchObject({ deploymentRef: prodRef, outboundHosts: ['prod.example'], primary: true });
      expect((await host.admin.listEnvironments(staff, t, slug)).find((e) => e.name === 'staging')?.serving).toBeNull();

      // The first serve: the record lands after the upload, then the route and the pointer move in one write.
      const ref = `${slug}_e${ulid().toLowerCase()}`;
      const record = { ref, versionId: v2, doClasses: ['ScopeDO'], migrationTag: 'v1' };
      await host.admin.setEnvironmentServing(staff, input, record, null);
      await host.admin.bindScopeVersion(staff, t, stage, v2, { servingRef: ref, expectedVersionId: v1 });
      expect(await host.admin.resolveHostname(stageHost)).toMatchObject({ deploymentRef: ref, outboundHosts: ['staging.example'], primary: false });
      expect(await host.admin.resolveHostname(liveHost)).toEqual(liveBefore);
      expect((await host.admin.listEnvironments(staff, t, slug)).find((e) => e.name === 'staging')?.serving).toEqual(record);

      // A record moved since the one a serve diffed from is refused, and the script is fixed for life.
      await expect(host.admin.setEnvironmentServing(staff, input, { ...record, versionId: v1 }, null))
        .rejects.toMatchObject({ code: 'precondition_failed' });
      await expect(host.admin.setEnvironmentServing(staff, input, { ...record, ref: `${slug}_e${ulid().toLowerCase()}` }, record))
        .rejects.toMatchObject({ code: 'conflict' });
      await expect(host.admin.setEnvironmentServing(staff, { ...input, name: 'nowhere' }, record, null))
        .rejects.toMatchObject({ code: 'not_found' });
      // One serve at a time: a second claim waits on a live one, the record lands only under the claim
      // held, a release is the holder's own, and a lapsed claim is taken over.
      const [a, b] = [ulid(), ulid()];
      const claimFor = (claim: string, leaseMs = 60_000) => host.admin.claimEnvironmentServe(staff, input, claim, leaseMs);
      expect(await claimFor(a)).toBe(true);
      expect(await claimFor(b)).toBe(false);
      await expect(host.admin.setEnvironmentServing(staff, input, { ...record, versionId: v1 }, record, b))
        .rejects.toMatchObject({ code: 'precondition_failed' });
      await host.admin.releaseEnvironmentServe(staff, input, b);
      expect(await claimFor(b)).toBe(false);
      await host.admin.releaseEnvironmentServe(staff, input, a);
      expect(await claimFor(b, -1)).toBe(true);
      expect(await claimFor(a)).toBe(true);
      await host.admin.releaseEnvironmentServe(staff, input, a);
      await expect(host.admin.claimEnvironmentServe(staff, { ...input, name: 'nowhere' }, a, 60_000)).rejects.toMatchObject({ code: 'not_found' });
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentServing'], since })).filter((r) => r.vertical === slug);
      expect(rows.map((r) => [r.scopeId, r.after])).toEqual([[stage, { vertical: slug, scopeId: stage, ref, versionId: v2 }]]);

      // D-83 with K-65: a listed app's newer major moves the environment onto a fresh script; the one it
      // left is kept as an earlier major until its caller has deleted it and the record forgets it.
      const ref2 = `${slug}_e${ulid().toLowerCase()}`;
      const at = new Date().toISOString();
      const staged = async () => (await host.admin.listEnvironments(staff, t, slug)).find((e) => e.name === 'staging');
      const supersede = { supersede: { earlierMajor: 1, at } };
      await expect(host.admin.setEnvironmentServing(staff, input, record, record, undefined, undefined, supersede))
        .rejects.toMatchObject({ code: 'validation_failed' });
      await host.admin.setEnvironmentServing(staff, input, { ...record, ref: ref2 }, record, undefined, undefined, supersede);
      expect(await staged()).toMatchObject({ serving: { ref: ref2 }, earlierMajors: [{ major: 1, ref, versionId: v2, supersededAt: at }] });
      // Never back onto a script it left.
      await expect(host.admin.setEnvironmentServing(staff, input, record, { ...record, ref: ref2 }, undefined, undefined, supersede))
        .rejects.toMatchObject({ code: 'validation_failed' });
      await host.admin.setEnvironmentServing(staff, input, { ...record, ref: ref2 }, { ...record, ref: ref2 }, undefined, undefined, { forget: [ref] });
      expect((await staged())?.earlierMajors).toEqual([]);
      const changed = (await host.admin.auditLog(staff, { action: ['setEnvironmentServing'], since })).filter((r) => r.vertical === slug).map((r) => r.after);
      expect(changed).toEqual(expect.arrayContaining([
        expect.objectContaining({ ref: ref2, supersededMajor: 1 }),
        expect.objectContaining({ ref: ref2, forgotten: [ref] }),
      ]));

      // The name stays while the data is on the script, and goes once the preview is reaped.
      await expect(host.admin.removeEnvironment(staff, input)).rejects.toMatchObject({ code: 'conflict' });
      // An archived preview keeps its data, and an unarchive would bring it back: the name still stays.
      await host.admin.archiveScope(staff, t, stage);
      await expect(host.admin.removeEnvironment(staff, input)).rejects.toMatchObject({ code: 'conflict' });
      await host.deleteSnapshot(staff, t, stage);
      expect(await host.admin.removeEnvironment(staff, input)).toEqual({ removed: true });
      expect(await host.admin.resolveHostname(liveHost)).toEqual(liveBefore);
    });

    it('judges a serve into an environment against what that environment serves, and an acknowledgement counts there alone (#3638)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const slug = `envchk-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const version = async (permissionDigest: string, migrationDigest: string): Promise<string> => {
        const id = ulid();
        await host.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: `m-${id}`, permissionDigest, migrationDigest,
          deploymentRef: `${slug}-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({
            version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
            registry: { permissions: [], roles: [], entityGrants: [] }, digests: { manifest: 'm', permission: permissionDigest, migration: migrationDigest },
          }),
        }));
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const v1 = await version('p1', 'g1');
      const v2 = await version('p2', 'g1'); // adds to the permission surface
      const v3 = await version('p2', 'g2'); // and then a migration
      const live = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: live, vertical: slug, slug });
      await host.admin.activateScope(staff, t, live);
      await host.admin.bindScopeVersion(staff, t, live, v1);
      const environment = async (name: string) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t, scopeId: s, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, name),
          forkedFrom: live, forkedAt: new Date().toISOString(),
        });
        await host.admin.activateScope(staff, t, s);
        await host.admin.bindScopeVersion(staff, t, s, v1);
        await host.admin.defineEnvironment(staff, { tenantId: t, vertical: slug, name });
        return { input: { tenantId: t, vertical: slug, name }, ref: `${slug}_e${ulid().toLowerCase()}` };
      };
      const staging = await environment('staging');
      const qa = await environment('qa');
      const record = (ref: string, versionId: string) => ({ ref, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });

      // Production acknowledges the same change on its promote, which is judged against prod alone.
      await host.admin.promoteVersion(staff, slug, 'prod', v1);
      const reviewed = async (id: string) => ({
        ...(await host.admin.getVersion(staff, id, slug))!, migrations: await host.admin.versionMigrations(staff, slug, id),
        doClasses: recordedStoreClasses(await host.admin.versionManifest(staff, slug, id)),
      });
      const digest = await promoteReviewDigest(await reviewed(v1), await reviewed(v2));
      await host.admin.promoteVersion(staff, slug, 'prod', v2, { permissionChange: true, review: { base: v1, digest } });

      // An environment acknowledges it for itself, against the version its preview serves (a first serve).
      await host.admin.setEnvironmentServing(staff, qa.input, record(qa.ref, v2), null, undefined, { permissionChange: true });
      // Neither production's acknowledgement nor qa's reaches staging, which serves v1.
      await expect(host.admin.setEnvironmentServing(staff, staging.input, record(staging.ref, v2), null)).rejects.toMatchObject({
        code: 'conflict',
        extensions: { reason: ENVIRONMENT_CHECKPOINT_REASON, environment: 'staging', base: v1, checkpoints: ['permissions'] },
      });
      expect((await host.admin.listEnvironments(staff, t, slug)).find((e) => e.name === 'staging')?.serving).toBeNull();
      // Judged against qa's own script now (v2): a migration is a new change, which a permission acknowledgement does not answer.
      const qaServing = record(qa.ref, v2);
      await expect(host.admin.setEnvironmentServing(staff, qa.input, record(qa.ref, v3), qaServing, undefined, { permissionChange: true }))
        .rejects.toMatchObject({ code: 'conflict', extensions: { environment: 'qa', base: v2, checkpoints: ['migrations'] } });
      await host.admin.setEnvironmentServing(staff, qa.input, record(qa.ref, v3), qaServing, undefined, { migrationChange: true });

      // Each acknowledgement is recorded with its environment's serve.
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentServing'], since })).filter((r) => r.vertical === slug);
      expect(rows.map((r) => (r.after as { versionId: string; acknowledged?: unknown }))).toEqual(expect.arrayContaining([
        expect.objectContaining({ versionId: v2, acknowledged: { permissionChange: true } }),
        expect.objectContaining({ versionId: v3, acknowledged: { migrationChange: true } }),
      ]));
      expect(rows).toHaveLength(2);
    });

    it('judges a push carried onto an environment before its first own-script serve against its preview\'s version, in the bind (#3638)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const slug = `envbind-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const version = async (permissionDigest: string, migrationDigest: string): Promise<string> => {
        const id = ulid();
        await host.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: `m-${id}`, permissionDigest, migrationDigest,
          deploymentRef: `${slug}-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({
            version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
            registry: { permissions: [], roles: [], entityGrants: [] }, digests: { manifest: 'm', permission: permissionDigest, migration: migrationDigest },
          }),
        }));
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const v1 = await version('p1', 'g1');
      const v2 = await version('p2', 'g1'); // adds to the permission surface
      const v3 = await version('p2', 'g2'); // and then a migration
      const live = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: live, vertical: slug, slug });
      await host.admin.activateScope(staff, t, live);
      await host.admin.bindScopeVersion(staff, t, live, v1);
      const previewOf = async (tag: string) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t, scopeId: s, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, tag),
          forkedFrom: live, forkedAt: new Date().toISOString(),
        });
        await host.admin.activateScope(staff, t, s);
        await host.admin.bindScopeVersion(staff, t, s, v1);
        return s;
      };
      const staging = await previewOf('staging');
      await host.admin.defineEnvironment(staff, { tenantId: t, vertical: slug, name: 'staging' });
      const pr = await previewOf('pr-7');
      const boundTo = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.verticalVersionId;

      // An ordinary preview and production's install bind as they always did: neither is an environment's preview.
      await host.admin.bindScopeVersion(staff, t, pr, v3);
      await host.admin.bindScopeVersion(staff, t, live, v2);
      // The environment's preview is judged against the version it is bound to, which nothing acknowledged.
      await expect(host.admin.bindScopeVersion(staff, t, staging, v2, { expectedVersionId: v1 })).rejects.toMatchObject({
        code: 'conflict',
        extensions: { reason: ENVIRONMENT_CHECKPOINT_REASON, environment: 'staging', base: v1, checkpoints: ['permissions'] },
      });
      expect(await boundTo(staging)).toBe(v1);
      await host.admin.bindScopeVersion(staff, t, staging, v2, { expectedVersionId: v1, environmentAcknowledge: { permissionChange: true } });
      // Judged against what it serves now (v2): a migration is a new change, which a permission acknowledgement does not answer.
      await expect(host.admin.bindScopeVersion(staff, t, staging, v3, { environmentAcknowledge: { permissionChange: true } }))
        .rejects.toMatchObject({ code: 'conflict', extensions: { environment: 'staging', base: v2, checkpoints: ['migrations'] } });
      expect(await boundTo(staging)).toBe(v2);

      // The acknowledgement is recorded with that environment's bind alone.
      const rows = (await host.admin.auditLog(staff, { action: ['bindScopeVersion'], since })).filter((r) => (r.after as { vertical?: string } | null)?.vertical === slug);
      expect(rows.filter((r) => (r.after as { acknowledged?: unknown }).acknowledged !== undefined).map((r) => [r.scopeId, r.after]))
        .toEqual([[staging, expect.objectContaining({ versionId: v2, acknowledged: { permissionChange: true } })]]);
    });

    it('reaches no connection from an environment until a person gives it its own, and then its own alone; production moves nothing (#3530 step 6)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const reach = (tenant: TenantId, s: ScopeId) => host.admin.connectionReach(staff, tenant, s);
      const input = { tenantId: t, vertical: app, name: 'sandbox' };
      const installBefore = await host.admin.getScopeRecord(staff, t, install);
      const sandbox = await preview('sandbox');
      await host.admin.defineEnvironment(staff, input);

      // Today's answers, with no step by anyone: an install reaches every connection, the
      // environment none, and a row from before the choice existed reads `none`.
      expect(await reach(t, install)).toBe('all');
      expect(await reach(t, sandbox)).toBe('none');
      expect((await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'sandbox')?.effects).toBe('none');

      // A person's choice, audited with the scope and never the name; a repeat writes nothing.
      expect(await host.admin.setEnvironmentEffects(staff, input, 'own-connections')).toEqual({ changed: true, before: 'none' });
      expect(await host.admin.setEnvironmentEffects(staff, input, 'own-connections')).toEqual({ changed: false, before: 'own-connections' });
      expect(await reach(t, sandbox)).toBe('own');
      expect((await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'sandbox')?.effects).toBe('own-connections');
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentEffects'], since })).filter((r) => r.scopeId === sandbox);
      expect(rows.map((r) => [r.tenantId, r.vertical, r.after])).toEqual([[t, app, { vertical: app, scopeId: sandbox, effects: 'own-connections' }]]);
      expect(JSON.stringify(rows[0])).not.toContain('sandbox');

      // Only the scope the name resolves to: a preview under a tag the name is a prefix of, a snapshot
      // of the environment, another tenant asking and a scope not on record all reach nothing. (Two
      // live scopes cannot share the tag: a slug is unique within a tenant.)
      const twin = await preview('sandbox-2');
      const snapshot = await scope(t, { kind: 'archive', slug: `${previewScopeSlug(app, 'sandbox')}-snap`, forkedFrom: sandbox, forkedAt: new Date().toISOString() });
      expect((await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'sandbox')?.scopeIds).toEqual([sandbox]);
      expect(await reach(t, twin)).toBe('none');
      expect(await reach(t, snapshot)).toBe('none');
      expect(await reach(other, sandbox)).toBe('none');
      expect(await reach(t, scopeId.parse(ulid()))).toBe('none');

      // Production's effects are not a choice, and an unknown name is no environment.
      await expect(host.admin.setEnvironmentEffects(staff, { ...input, name: 'prod' }, 'none')).rejects.toMatchObject({ code: 'not_found' });
      await expect(host.admin.setEnvironmentEffects(staff, { ...input, name: 'nowhere' }, 'own-connections')).rejects.toMatchObject({ code: 'not_found' });

      // An archived environment reaches nothing; a choice taken back reaches nothing.
      await host.admin.archiveScope(staff, t, sandbox);
      expect(await reach(t, sandbox)).toBe('none');
      await host.admin.unarchiveScope(staff, t, sandbox);
      expect(await reach(t, sandbox)).toBe('own');
      expect(await host.admin.setEnvironmentEffects(staff, input, 'none')).toEqual({ changed: true, before: 'own-connections' });
      expect(await reach(t, sandbox)).toBe('none');

      // Nothing production holds moved.
      expect(await reach(t, install)).toBe('all');
      expect(await host.admin.getScopeRecord(staff, t, install)).toEqual(installBefore);
      expect((await host.admin.listEnvironments(staff, t, app))[0]).toMatchObject({ name: 'prod', production: true, scopeIds: [install] });
      expect((await host.admin.listEnvironments(staff, t, app))[0]?.effects).toBeUndefined();

      await host.admin.removeEnvironment(staff, input);
      for (const s of [twin, snapshot, sandbox]) await host.deleteSnapshot(staff, t, s);
    });

    it('holds a scrubbed connector recording per environment and provider, audits the provider and never the recording, and production none (D-93 Q3)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const input = { tenantId: t, vertical: app, name: 'mocked' };
      const raw = {
        version: 1 as const, scrubbed: true,
        calls: [{
          request: { method: 'GET', url: 'https://box.example/me?token=t0k', headers: { authorization: 'Bearer t0k' }, body: null },
          response: { status: 200, headers: {}, body: { encoding: 'utf8' as const, data: '{"owner":"ada@example.com"}' } },
        }],
      };
      const set = (recording: ConnectorRecording | null, provider = 'acme.box', name = 'mocked') =>
        host.admin.setEnvironmentConnectorRecording(staff, { ...input, name }, provider, recording);
      const list = async () => (await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'mocked');
      const scope = await preview('mocked');
      await host.admin.defineEnvironment(staff, input);
      expect(await list()).not.toHaveProperty('connectorRecordings');

      // Refused: one not scrubbed, one over the limit, a name that is no provider, production and no environment.
      const big = { ...raw, calls: [{ ...raw.calls[0]!, response: { status: 200, headers: {}, body: { encoding: 'utf8' as const, data: 'x'.repeat(CONNECTOR_RECORDING_BYTES_MAX) } } }] };
      await expect(set({ ...raw, scrubbed: false })).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(set(big)).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(set(raw, 'Not A Provider')).rejects.toMatchObject({ code: 'validation_failed' });
      for (const name of ['prod', 'nowhere']) await expect(set(raw, 'acme.box', name)).rejects.toMatchObject({ code: 'not_found' });

      // Stored as the scrub writes it, whatever its mark said: the scrubbed copy afterwards changes nothing.
      expect(await set(raw)).toEqual({ changed: true, had: false });
      expect(await set(scrubRecording(raw))).toEqual({ changed: false, had: true });
      expect((await list())?.connectorRecordings).toEqual(['acme.box']);
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentConnectorRecording'], since })).filter((r) => r.scopeId === scope);
      expect(rows.map((r) => [r.tenantId, r.vertical, r.before, r.after]))
        .toEqual([[t, app, { recorded: false }, { vertical: app, scopeId: scope, provider: 'acme.box', recorded: true }]]);

      expect(await set(null)).toEqual({ changed: true, had: true });
      expect(await set(null)).toEqual({ changed: false, had: false });
      expect(await list()).not.toHaveProperty('connectorRecordings');

      await host.admin.removeEnvironment(staff, input);
      await host.deleteSnapshot(staff, t, scope);
    });

    it("answers an environment's own connection from its recording, hands it to nothing that did not say it would, and sends nothing (D-93 Q4)", async () => {
      const input = { tenantId: t, vertical: app, name: 'replayed' };
      const provider = 'acme.box';
      const me = 'https://box.example/me';
      const recording: ConnectorRecording = {
        version: 1, scrubbed: true,
        calls: ['first', 'second'].map((data) => ({
          request: { method: 'GET', url: me, headers: {}, body: null }, response: { status: 200, headers: {}, body: { encoding: 'utf8' as const, data } },
        })),
      };
      const replayed = await preview('replayed');
      await host.admin.defineEnvironment(staff, input);
      const connect = async (provider: string, ownerScopeId?: ScopeId) => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, { id, tenantId: t, vertical: app, provider, label: provider, secret: { token: 'any' }, ...(ownerScopeId ? { ownerScopeId } : {}) });
        return id;
      };
      const own = await connect(provider, replayed);
      await connect('acme.mail', replayed);
      await connect(provider, install);
      const open = (owner: ScopeId, options?: { recorded: true }) => host.admin.openConnection(t, app, provider, undefined, owner, options);

      // Its own connections go to the provider until a person chooses otherwise, whatever it holds a recording for.
      // What the connector sent is not kept, so a credential in it is not stored either.
      const sent = { method: 'GET', url: me, headers: { 'x-acme': 'k1' }, body: { encoding: 'utf8' as const, data: '<login key="k1"/>' } };
      await host.admin.setEnvironmentConnectorRecording(staff, input, provider, { ...recording, calls: recording.calls.map((c) => ({ ...c, request: sent })) });
      await host.admin.setEnvironmentEffects(staff, input, 'own-connections');
      expect(await host.admin.recordedConnector(staff, t, replayed, provider)).toBeNull();
      expect(await open(replayed)).not.toHaveProperty('recorded');

      expect(await host.admin.setEnvironmentEffects(staff, input, 'recorded-connections')).toEqual({ changed: true, before: 'own-connections' });
      expect(await host.admin.connectionReach(staff, t, replayed)).toBe('own');
      await expect(open(replayed)).rejects.toThrow(/cannot answer from one: nothing was opened/);
      expect(await open(replayed, { recorded: true })).toMatchObject({ id: own, recorded: { environment: 'replayed', recording } });
      // An install's own connection, beside it, is opened as it always was.
      expect(await open(install)).toMatchObject({ secret: { token: 'any' } });
      expect(await open(install, { recorded: true })).not.toHaveProperty('recorded');

      // A delivery's connection answers from the recording in order, and refuses what it has no answer for.
      const event = domainEvent.parse({
        id: ulid(), type: 'box.requested', schemaVersion: 1, occurredAt: new Date().toISOString(), tenantId: t, scopeId: replayed,
        actor: principalId.parse(ulid()), entity: { entityType: 'box', entityId: 'b1' }, piiClass: 'none', payload: {},
      });
      const answers: string[] = [];
      await host.dispatchConnector(t, replayed, async (ctx) => {
        const conn = await ctx.connection(provider, { own: true });
        for (let i = 0; i < 2; i++) answers.push(await (await conn.fetch(me)).text());
        await conn.fetch('https://box.example/s/opaque-1/feed').catch((e: Error) => answers.push(e.message));
        await (await ctx.connection('acme.mail', { own: true })).fetch('https://mail.example/send', { method: 'post' }).catch((e: Error) => answers.push(e.message));
      }, event);
      expect(answers).toEqual([
        'first', 'second',
        expect.stringContaining("the environment 'replayed's recording for acme.box has no recorded answer for a GET to box.example. Give it"),
        expect.stringContaining("the environment 'replayed' holds no recording for acme.mail, so a POST to mail.example is not sent anywhere"),
      ]);

      // Archived, it reaches nothing, and its connection still does not go live.
      await host.admin.archiveScope(staff, t, replayed);
      await expect(open(replayed)).rejects.toThrow(/nothing was opened/);
      await host.admin.removeEnvironment(staff, input);
      await host.deleteSnapshot(staff, t, replayed);
    });

    it('holds a scrubbed recording per environment and target app, audits the target and never the recording, and production none (D-83, #3530)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const input = { tenantId: t, vertical: app, name: 'recorded' };
      const target = 'env-target/ledger';
      const recording = await scrubPeerRecording({
        version: 1, scrubbed: false,
        calls: [{ operation: 'invoice/list', input: { customer: 'ada@example.com' }, result: { invoices: [{ id: 'i1', to: 'ada@example.com' }] } }],
      });
      const list = async () => (await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'recorded');
      const rec = await preview('recorded');
      await host.admin.defineEnvironment(staff, input);
      expect(await list()).not.toHaveProperty('peerRecordings');

      // Refused: a raw recording, a name that is no app, production and a name that is no environment.
      await expect(host.admin.setEnvironmentPeerRecording(staff, input, target, { ...recording, scrubbed: false }))
        .rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.setEnvironmentPeerRecording(staff, input, 'Not An App', recording)).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.setEnvironmentPeerRecording(staff, { ...input, name: 'prod' }, target, recording)).rejects.toMatchObject({ code: 'not_found' });
      await expect(host.admin.setEnvironmentPeerRecording(staff, { ...input, name: 'nowhere' }, target, recording)).rejects.toMatchObject({ code: 'not_found' });

      // Given once, a repeat writes nothing, and the environment lists the app it holds one for.
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, recording)).toEqual({ changed: true, had: false });
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, recording)).toEqual({ changed: false, had: true });
      expect((await list())?.peerRecordings).toEqual([target]);
      expect((await host.admin.listEnvironments(staff, t, app))[0]).not.toHaveProperty('peerRecordings');
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentPeerRecording'], since })).filter((r) => r.scopeId === rec);
      expect(rows.map((r) => [r.tenantId, r.vertical, r.before, r.after])).toEqual([[t, app, { recorded: false }, { vertical: app, scopeId: rec, target, recorded: true }]]);
      expect(JSON.stringify(rows)).not.toContain('invoice');

      // Taken away, and taking away what is not there writes nothing.
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, null)).toEqual({ changed: true, had: true });
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, null)).toEqual({ changed: false, had: false });
      expect(await list()).not.toHaveProperty('peerRecordings');

      // Raw data marked scrubbed is not taken on its word: the directory scrubs it, so it is stored as the
      // scrub writes it, and giving the scrubbed copy afterwards changes nothing.
      const lying = {
        version: 1 as const, scrubbed: true,
        calls: [{ operation: 'invoice/list', input: { customer: 'ada@example.com' }, result: { invoices: [{ id: 'i1', to: 'ada@example.com' }] } }],
      };
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, lying)).toEqual({ changed: true, had: false });
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, recording)).toEqual({ changed: false, had: true });
      expect(await host.admin.setEnvironmentPeerRecording(staff, input, target, null)).toEqual({ changed: true, had: true });

      await host.admin.removeEnvironment(staff, input);
      await host.deleteSnapshot(staff, t, rec);
    });

    it('pairs an environment with another of a target app per target, audits it, and never with production (D-83, #3530)', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const input = { tenantId: t, vertical: app, name: 'paired' };
      const target = 'env-target/ledger';
      const list = async () => (await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'paired');
      const scope = await preview('paired');
      await host.admin.defineEnvironment(staff, input);
      expect(await list()).not.toHaveProperty('peerPairs');

      // Refused: production as the pair, a name that is no app, production and a name that is no environment.
      await expect(host.admin.setEnvironmentPeerPair(staff, input, target, 'prod')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.setEnvironmentPeerPair(staff, input, 'Not An App', 'staging')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.setEnvironmentPeerPair(staff, { ...input, name: 'prod' }, target, 'staging')).rejects.toMatchObject({ code: 'not_found' });
      await expect(host.admin.setEnvironmentPeerPair(staff, { ...input, name: 'nowhere' }, target, 'staging')).rejects.toMatchObject({ code: 'not_found' });

      // Paired, a repeat writes nothing, a move is one row, and the environment lists it; production lists none.
      expect(await host.admin.setEnvironmentPeerPair(staff, input, target, 'staging')).toEqual({ changed: true, before: null });
      expect(await host.admin.setEnvironmentPeerPair(staff, input, target, 'staging')).toEqual({ changed: false, before: 'staging' });
      expect(await host.admin.setEnvironmentPeerPair(staff, input, target, 'uat')).toEqual({ changed: true, before: 'staging' });
      expect((await list())?.peerPairs).toEqual({ [target]: 'uat' });
      expect((await host.admin.listEnvironments(staff, t, app))[0]).not.toHaveProperty('peerPairs');
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentPeerPair'], since })).filter((r) => r.scopeId === scope);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => [r.tenantId, r.vertical, r.before, r.after])).toEqual(expect.arrayContaining([
        [t, app, { paired: false, pair: null }, { vertical: app, scopeId: scope, target, paired: true, pair: 'staging' }],
        [t, app, { paired: true, pair: 'staging' }, { vertical: app, scopeId: scope, target, paired: true, pair: 'uat' }],
      ]));

      // Paired by name again, and again writes nothing.
      expect(await host.admin.setEnvironmentPeerPair(staff, input, target, null)).toEqual({ changed: true, before: 'uat' });
      expect(await host.admin.setEnvironmentPeerPair(staff, input, target, null)).toEqual({ changed: false, before: null });
      expect(await list()).not.toHaveProperty('peerPairs');

      await host.admin.removeEnvironment(staff, input);
      await host.deleteSnapshot(staff, t, scope);
    });

    it("holds an environment's own settings by key, audits the key and never the value, and never production's (D-83, #3530)", async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const input = { tenantId: t, vertical: app, name: 'settled' };
      const list = async () => (await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'settled');
      const scope = await preview('settled');
      await host.admin.defineEnvironment(staff, input);
      expect(await list()).not.toHaveProperty('settings');

      // Refused: a key no app could declare, a value past the cap, production and a name that is no environment.
      await expect(host.admin.setEnvironmentSetting(staff, input, 'support_email', 'a')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.setEnvironmentSetting(staff, input, 'SUPPORT_EMAIL', 'x'.repeat(ENVIRONMENT_SETTING_VALUE_MAX + 1)))
        .rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.setEnvironmentSetting(staff, { ...input, name: 'prod' }, 'SUPPORT_EMAIL', 'a')).rejects.toMatchObject({ code: 'not_found' });
      await expect(host.admin.setEnvironmentSetting(staff, { ...input, name: 'nowhere' }, 'SUPPORT_EMAIL', 'a')).rejects.toMatchObject({ code: 'not_found' });

      // Set, a repeat writes nothing, a change is one row, and the environment lists it; production lists none.
      expect(await host.admin.setEnvironmentSetting(staff, input, 'SUPPORT_EMAIL', 'qa@example.com')).toEqual({ changed: true, had: false, hadSecret: false, scopeId: scope });
      expect(await host.admin.setEnvironmentSetting(staff, input, 'SUPPORT_EMAIL', 'qa@example.com')).toEqual({ changed: false, had: true, hadSecret: false, scopeId: scope });
      expect(await host.admin.setEnvironmentSetting(staff, input, 'SUPPORT_EMAIL', 'uat@example.com')).toEqual({ changed: true, had: true, hadSecret: false, scopeId: scope });
      expect((await list())?.settings).toEqual({ SUPPORT_EMAIL: 'uat@example.com' });
      expect((await host.admin.listEnvironments(staff, t, app))[0]).not.toHaveProperty('settings');
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentSetting'], since })).filter((r) => r.scopeId === scope);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => [r.tenantId, r.vertical, r.before, r.after])).toEqual(expect.arrayContaining([
        [t, app, { key: 'SUPPORT_EMAIL', set: false }, { vertical: app, scopeId: scope, key: 'SUPPORT_EMAIL', set: true }],
        [t, app, { key: 'SUPPORT_EMAIL', set: true }, { vertical: app, scopeId: scope, key: 'SUPPORT_EMAIL', set: true }],
      ]));
      expect(JSON.stringify(rows)).not.toContain('example.com');

      // Taken away, and again writes nothing.
      expect(await host.admin.setEnvironmentSetting(staff, input, 'SUPPORT_EMAIL', null)).toEqual({ changed: true, had: true, hadSecret: false, scopeId: scope });
      expect(await host.admin.setEnvironmentSetting(staff, input, 'SUPPORT_EMAIL', null)).toEqual({ changed: false, had: false, hadSecret: false, scopeId: scope });
      expect(await list()).not.toHaveProperty('settings');

      await host.admin.removeEnvironment(staff, input);
      await host.deleteSnapshot(staff, t, scope);
    });

    it("holds an environment's own secrets by name only, one kind per key, opened for a delivery alone, and gone with the environment (D-83, #3530)", async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const input = { tenantId: t, vertical: app, name: 'sealed' };
      const list = async () => (await host.admin.listEnvironments(staff, t, app)).find((e) => e.name === 'sealed');
      const scope = await preview('sealed');
      await host.admin.defineEnvironment(staff, input);
      const set = (key: string, value: string, name = 'sealed') => host.admin.setEnvironmentSecret(staff, { ...input, name }, key, value);

      // Judged before anything is sealed, as a plain setting is.
      await expect(set('api_token', 'a')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(set('API_TOKEN', 'x'.repeat(ENVIRONMENT_SETTING_VALUE_MAX + 1))).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(set('API_TOKEN', 'a', 'prod')).rejects.toMatchObject({ code: 'not_found' });

      // Named and never shown; opened for the keys asked for, with a receipt that names them.
      expect(await set('API_TOKEN', 'token-value')).toEqual({ changed: true, had: false, hadSecret: false, scopeId: scope });
      await set('OTHER', 'other-value');
      expect(await list()).toMatchObject({ secrets: ['API_TOKEN', 'OTHER'] });
      expect(await list()).not.toHaveProperty('settings');
      const asker = platformActorId.parse(ulid());
      expect(await host.admin.openEnvironmentSecrets(asker, input, ['API_TOKEN', 'NOT_HELD'])).toEqual({ API_TOKEN: 'token-value' });
      const receipts = await host.admin.accessLog(staff, { actor: asker, method: 'openEnvironmentSecrets' });
      expect(receipts.map((r) => [r.tenantId, r.resultCount, JSON.parse(r.params!)])).toEqual([[t, 1, { vertical: app, keys: ['API_TOKEN'] }]]);

      // One key is held one way: a plain value takes a secret's place, and a secret a plain one's.
      expect(await host.admin.setEnvironmentSetting(staff, input, 'OTHER', 'plain')).toEqual({ changed: true, had: true, hadSecret: true, scopeId: scope });
      expect(await list()).toMatchObject({ settings: { OTHER: 'plain' }, secrets: ['API_TOKEN'] });
      await set('OTHER', 'other-value');
      expect(await list()).toMatchObject({ secrets: ['API_TOKEN', 'OTHER'] });
      expect(await list()).not.toHaveProperty('settings');
      expect(await host.admin.setEnvironmentSetting(staff, input, 'OTHER', null)).toEqual({ changed: true, had: true, hadSecret: true, scopeId: scope });

      // The admin rows say which kind was and is held; no read of either carries a value.
      const rows = (await host.admin.auditLog(staff, { action: ['setEnvironmentSetting'], since })).filter((r) => r.scopeId === scope);
      expect(rows).toHaveLength(5);
      expect(rows.map((r) => [r.before, r.after])).toEqual(expect.arrayContaining([
        [{ key: 'API_TOKEN', set: false }, { vertical: app, scopeId: scope, key: 'API_TOKEN', set: true, secret: true }],
        [{ key: 'OTHER', set: true, secret: true }, { vertical: app, scopeId: scope, key: 'OTHER', set: false }],
      ]));
      expect(JSON.stringify([rows, await list()])).not.toMatch(/token-value|other-value/);

      // Gone with the environment: the same name over the same preview starts with none.
      await host.admin.removeEnvironment(staff, input);
      await host.admin.defineEnvironment(staff, input);
      expect(await list()).not.toHaveProperty('secrets');

      await host.admin.removeEnvironment(staff, input);
      await host.deleteSnapshot(staff, t, scope);
    });
  });
}
