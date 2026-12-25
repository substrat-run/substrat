import { describe, it, expect } from 'vitest';
import { errorCodeOf, platformActorId, scopeId, tenantId, type PlatformActorId, type ReleaseArtifacts } from '@substrat-run/contracts';
import {
  BREAKING_WITHIN_MAJOR_REASON,
  EARLIER_MAJOR_RELEASE_REASON,
  NEW_MAJOR_UNSERVED_REASON,
  promoteReviewDigest,
  recordedStoreClasses,
  ulid,
  type ScopeHost,
} from '@substrat-run/kernel';
import type { DirectoryAuditFixture } from './directory-audit-suite.js';
import { heldMigrations } from './held-migrations.js';

/**
 * #3539 (K-65): a promote of a LISTED app is ranked by the classifier `substrat changeset` writes
 * with, over the artifacts each version recorded, and one ranked major is refused within its major.
 * A private app's promote is not judged. The rule's every branch is the kernel's unit test
 * (`release-within-major.test.ts`); this holds each host to calling it, with the real classifier,
 * where the listing is read.
 */

/** An `openapi.json` with one GET per name: dropping a name removes an operation, which ranks major. */
const api = (...ops: string[]): string =>
  JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'listed release', version: '1' },
    paths: Object.fromEntries(ops.map((op) => [`/api/${op}`, { get: { operationId: op, responses: { '200': { description: 'ok' } } } }])),
  });
const artifacts = (...ops: string[]): ReleaseArtifacts => ({ model: null, openapi: api(...ops), permissions: null });

export function listedReleaseContractSuite(adapterName: string, makeFixture: () => Promise<DirectoryAuditFixture>): void {
  describe(`K-65: a listed app takes no breaking promote within its major: ${adapterName}`, () => {
    const withVertical = async (
      listed: boolean,
      body: (ctx: {
        fixture: DirectoryAuditFixture;
        host: ScopeHost;
        staff: PlatformActorId;
        slug: string;
        release: (version: string, recorded: ReleaseArtifacts | null, script?: { deploymentRef: string; outbound?: string[]; permissionDigest?: string; manifest?: Record<string, unknown> }) => Promise<string>;
        prod: () => Promise<string | undefined>;
      }) => Promise<void>,
    ) => {
      const fixture = await makeFixture();
      const { host } = fixture;
      const staff = platformActorId.parse(ulid());
      const slug = `listed-release-${ulid().toLowerCase()}`;
      try {
        await host.admin.registerVertical(staff, { slug, name: 'Listed release', source: 'builtin' });
        if (listed) await fixture.directorySql(`UPDATE verticals SET listed = 1 WHERE slug = '${slug}'`);
        const release = async (version: string, recorded: ReleaseArtifacts | null, script?: { deploymentRef: string; outbound?: string[]; permissionDigest?: string; manifest?: Record<string, unknown> }) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id, verticalSlug: slug, version, manifestDigest: `m-${id}`, permissionDigest: script?.permissionDigest ?? 'p',
            deploymentRef: script?.deploymentRef ?? null,
            ...(await heldMigrations('g', {
              ...(recorded ? { artifacts: recorded } : {}),
              ...(script?.outbound ? { outbound: script.outbound } : {}),
              ...script?.manifest,
            })),
          });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        const prod = async () => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
        await body({ fixture, host, staff, slug, release, prod });
      } finally {
        await fixture.cleanup();
      }
    };
    const refusalOf = async (p: Promise<unknown>): Promise<Error> => {
      try {
        await p;
      } catch (err) {
        return err as Error;
      }
      throw new Error('expected the promote to be refused');
    };
    const expectRefused = (reason: string) => (err: Error, ...phrases: string[]) => {
      expect(errorCodeOf(err)).toBe('conflict');
      expect((err as { extensions?: { reason?: string } }).extensions?.reason).toBe(reason);
      for (const phrase of phrases) expect(err.message).toContain(phrase);
    };
    const expectBreaking = expectRefused(BREAKING_WITHIN_MAJOR_REASON);
    const expectNewMajor = expectRefused(NEW_MAJOR_UNSERVED_REASON);
    const expectEarlierMajor = expectRefused(EARLIER_MAJOR_RELEASE_REASON);

    // #3539 part 2: where the caller serves each major from a script of its own (`servesMajors`, the
    // control-plane API's in-place serve), a new major is promoted unranked. A version with no
    // archive script cannot be served that way, so it is refused as before; a release into an
    // earlier major is refused, since the channel serves the newest.
    it('promotes a new major unranked where majors are served, and refuses one with no script and one into an earlier major', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', artifacts('items', 'orders'), { deploymentRef: 'a-1' }));
        const serves = { servesMajors: true };
        const scriptless = await release('2.0.0', artifacts('orders'));
        expectNewMajor(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', scriptless, undefined, serves)), 'is a new major');
        const next = await release('2.0.1', artifacts('orders'), { deploymentRef: 'a-2' });
        await host.admin.promoteVersion(staff, slug, 'prod', next, undefined, serves);
        expect(await prod()).toBe(next);
        const earlier = await release('1.1.0', artifacts('items', 'orders'), { deploymentRef: 'a-3' });
        expectEarlierMajor(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', earlier, undefined, serves)), 'earlier than major 2');
        expect(await prod()).toBe(next);
      });
    });

    // #3539 part 2: the first serve of a new major supersedes the script the app was served from.
    // Its installs stay there, with their data, and route under the version that script runs.
    it('keeps an earlier major served beside the new one: its installs, its version and its policy', async () => {
      await withVertical(true, async ({ host, staff, slug, release }) => {
        const one = await release('1.2.0', artifacts('items'), { deploymentRef: 'a-1', outbound: ['api.one.example'] });
        const two = await release('2.0.0', artifacts('orders'), { deploymentRef: 'a-2', outbound: ['api.two.example'] });
        const first = { ref: `${slug}-serving`, versionId: one, doClasses: ['ScopeDO'], migrationTag: 'v1' };
        await host.admin.setVerticalServing(staff, slug, first, null);
        const tenant = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tenant, slug: `major-${ulid().toLowerCase()}`, name: 'Major' });
        const install = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: install, vertical: slug });
        await host.admin.activateScope(staff, tenant, install);
        await host.admin.bindScopeVersion(staff, tenant, install, one);
        const hostname = `${install.toLowerCase()}.major.example`;
        await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: install, surface: 'app', region: null, canonical: true });
        await host.admin.setHostnameStatus(staff, hostname, 'active');

        const second = { ref: `${slug}_m2`, versionId: two, doClasses: ['ScopeDO'], migrationTag: 'v1' };
        const supersededAt = '2026-12-01T00:00:00.000Z';
        const endsAt = '2027-06-30T00:00:00.000Z';
        // A supersede is judged against the state the caller read, and only that.
        await expect(host.admin.setVerticalServing(staff, slug, second, null, { supersede: { major: 1, supersededAt, endsAt } }))
          .rejects.toMatchObject({ code: 'precondition_failed' });
        await expect(host.admin.setVerticalServing(staff, slug, { ...second, ref: first.ref }, await host.admin.verticalServing(staff, slug), { supersede: { major: 1, supersededAt, endsAt } }))
          .rejects.toMatchObject({ code: 'precondition_failed' });
        // The end is at least 90 days from the instant recorded, not one millisecond short of it.
        await expect(host.admin.setVerticalServing(staff, slug, second, await host.admin.verticalServing(staff, slug), { supersede: { major: 1, supersededAt, endsAt: '2027-02-28T23:59:59.999Z' } }))
          .rejects.toMatchObject({ code: 'precondition_failed' });
        await host.admin.setVerticalServing(staff, slug, second, await host.admin.verticalServing(staff, slug), { supersede: { major: 1, supersededAt, endsAt } });

        expect(await host.admin.verticalServing(staff, slug)).toMatchObject({
          ref: second.ref, versionId: two, earlier: [{ ref: first.ref, versionId: one }],
        });
        const listed = (await host.admin.listVerticals(staff)).find((v) => v.slug === slug);
        expect(listed?.earlierMajors).toEqual([{ ...first, major: 1, supersededAt, endsAt }]);
        // The install stays on the earlier major's script, and dispatches under its version's policy.
        expect((await host.admin.getScopeRecord(staff, tenant, install))?.servingRef).toBe(first.ref);
        expect(await host.admin.resolveHostname(hostname)).toMatchObject({ deploymentRef: first.ref, outboundHosts: ['api.one.example'] });
        // A new install is born on the new major's script.
        const fresh = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: fresh, vertical: slug });
        expect((await host.admin.getScopeRecord(staff, tenant, fresh))?.servingRef).toBe(second.ref);
        // A major is superseded once.
        await expect(host.admin.setVerticalServing(staff, slug, { ...second, ref: `${slug}_m3` }, await host.admin.verticalServing(staff, slug), { supersede: { major: 1, supersededAt, endsAt } }))
          .rejects.toMatchObject({ code: 'precondition_failed' });
      });
    });

    // K-65 (#3539): an earlier major takes additive releases on its own script. The release names the
    // major; every gate is judged against the version that script runs; prod and the newest major's
    // record never move; and the record of the serve moves that major's entry alone.
    it('releases into an earlier major on its own script, judged against what that script runs', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        const serves = { servesMajors: true };
        const one = await release('1.0.0', artifacts('items'), { deploymentRef: 'a-1', outbound: ['api.one.example'] });
        await host.admin.promoteVersion(staff, slug, 'prod', one);
        const first = { ref: `${slug}-serving`, versionId: one, doClasses: ['ScopeDO'], migrationTag: 'v1' };
        await host.admin.setVerticalServing(staff, slug, first, null);
        const tenant = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tenant, slug: `major-${ulid().toLowerCase()}`, name: 'Major' });
        const install = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: install, vertical: slug });
        await host.admin.activateScope(staff, tenant, install);
        await host.admin.bindScopeVersion(staff, tenant, install, one);
        const hostname = `${install.toLowerCase()}.earlier.example`;
        await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: install, surface: 'app', region: null, canonical: true });
        await host.admin.setHostnameStatus(staff, hostname, 'active');
        const two = await release('2.0.0', artifacts('orders'), { deploymentRef: 'a-2', outbound: ['api.two.example'] });
        await host.admin.promoteVersion(staff, slug, 'prod', two, undefined, serves);
        const second = { ref: `${slug}_m2`, versionId: two, doClasses: ['ScopeDO'], migrationTag: 'v1' };
        await host.admin.setVerticalServing(staff, slug, second, await host.admin.verticalServing(staff, slug), {
          supersede: { major: 1, supersededAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-03-01T00:00:00.000Z' },
        });

        // An additive release, named into major 1: judged, and prod does not move.
        const additive = await release('1.1.0', artifacts('items', 'orders'), { deploymentRef: 'a-3', outbound: ['api.one-b.example'] });
        await host.admin.promoteVersion(staff, slug, 'prod', additive, undefined, { ...serves, earlierMajor: 1 });
        expect(await prod()).toBe(two);
        // Served on major 1's script, then recorded: its installs dispatch under the new version.
        const released = { ...first, versionId: additive, doClasses: ['ScopeDO', 'Extra'], migrationTag: 'v2' };
        await host.admin.setVerticalServing(staff, slug, released, first, { earlierMajor: 1 });
        expect(await host.admin.verticalServing(staff, slug)).toMatchObject({
          ref: second.ref, versionId: two, earlier: [{ ref: first.ref, versionId: additive }],
        });
        const listed = (await host.admin.listVerticals(staff)).find((v) => v.slug === slug);
        expect(listed?.earlierMajors).toEqual([expect.objectContaining({ major: 1, ref: first.ref, versionId: additive, doClasses: ['ScopeDO', 'Extra'], migrationTag: 'v2', endsAt: '2027-03-01T00:00:00.000Z',
          // K-65: the release, which the notice to each install on major 1 names as its update.
          released: { fromVersionId: one, at: expect.any(String) },
        })]);
        expect(await host.admin.resolveHostname(hostname)).toMatchObject({ deploymentRef: first.ref, outboundHosts: ['api.one-b.example'] });
        // The record is a compare-and-set on what the release read.
        await expect(host.admin.setVerticalServing(staff, slug, released, first, { earlierMajor: 1 }))
          .rejects.toMatchObject({ code: 'precondition_failed' });

        // Ranked within major 1 against what its script runs now, whatever it acknowledges.
        const breaking = await release('1.2.0', artifacts('items'), { deploymentRef: 'a-4' });
        expectBreaking(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', breaking, {
          permissionChange: true, migrationChange: true, exportBreak: true,
        }, { ...serves, earlierMajor: 1 })), 'promoting 1.2.0 over 1.1.0', 'GET /api/orders: operation removed');
        // The permission checkpoint is judged against it too: refused unacknowledged, and the review an
        // acknowledgement answers is the one read against major 1's version, never prod's.
        const widened = await release('1.3.0', artifacts('items', 'orders', 'more'), { deploymentRef: 'a-5', permissionDigest: 'p2' });
        expect(errorCodeOf(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', widened, undefined, { ...serves, earlierMajor: 1 }))))
          .toBe('conflict');
        const reviewed = async (id: string) => ({
          ...(await host.admin.getVersion(staff, id, slug))!, migrations: await host.admin.versionMigrations(staff, slug, id),
          doClasses: recordedStoreClasses(await host.admin.versionManifest(staff, slug, id)),
        });
        const digest = await promoteReviewDigest(await reviewed(additive), await reviewed(widened));
        expect(errorCodeOf(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', widened,
          { permissionChange: true, review: { base: two, digest } }, { ...serves, earlierMajor: 1 })))).toBe('precondition_failed');
        await host.admin.promoteVersion(staff, slug, 'prod', widened,
          { permissionChange: true, review: { base: additive, digest } }, { ...serves, earlierMajor: 1 });
        // Refused before anything is judged: no own script, the newest major, a label in another major.
        expectEarlierMajor(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', widened, undefined, { earlierMajor: 1 })), 'does not serve a major');
        const newest = await release('2.1.0', artifacts('orders', 'more'), { deploymentRef: 'a-6' });
        expectEarlierMajor(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', newest, undefined, { ...serves, earlierMajor: 2 })), 'it serves 1 beside the newest');
        expectEarlierMajor(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', newest, undefined, { ...serves, earlierMajor: 1 })), '2.1.0 is in major 2, not 1');
        expect(await prod()).toBe(two);
        expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(two);
      });
    });

    it('refuses a promote ranked major within the major, whatever it acknowledges, and moves nothing', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        // A first promote has nothing to compare with.
        const first = await release('1.0.0', artifacts('items', 'orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', first);
        const breaking = await release('1.1.0', artifacts('items'));
        const refused = await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', breaking, {
          permissionChange: true, migrationChange: true, exportBreak: true,
        }));
        expectBreaking(refused, 'GET /api/orders: operation removed', 'Keep the change additive', 'No acknowledgement passes');
        expect(await prod()).toBe(first);
        expect((await host.admin.listChannelHistory(staff, slug)).map((h) => h.versionId)).toEqual([first]);
      });
    });

    // D-84, plugin-listing.md §6 (#3615): a listed plugin's release that adds to what its install
    // review showed (here an outbound host) ranks major, from the two stored manifests; the same
    // release of an app that is not a plugin, and a plugin's release that adds nothing, pass.
    it('refuses a listed plugin release that widens what its install review showed, and no other', async () => {
      const host = (...hosts: string[]) => ({ outbound: hosts, manifest: { model: { plugin: true, uses: { '@acme/lists@1': { operations: { list: { input: { type: 'object' }, output: { type: 'object' } } } } } } } });
      await withVertical(true, async ({ host: h, staff, slug, release, prod }) => {
        const first = await release('1.0.0', artifacts('items'), { deploymentRef: 'a-1', ...host('api.one.example') });
        await h.admin.promoteVersion(staff, slug, 'prod', first);
        const wider = await release('1.1.0', artifacts('items'), { deploymentRef: 'a-2', ...host('api.one.example', 'files.one.example') });
        expectBreaking(await refusalOf(h.admin.promoteVersion(staff, slug, 'prod', wider)), 'manifest outbound', 'files.one.example', 'the install review the admin read no longer shows it');
        expect(await prod()).toBe(first);
        const same = await release('1.1.1', artifacts('items', 'orders'), { deploymentRef: 'a-3', ...host('api.one.example') });
        await h.admin.promoteVersion(staff, slug, 'prod', same);
        expect(await prod()).toBe(same);
      });
      await withVertical(true, async ({ host: h, staff, slug, release, prod }) => {
        await h.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', artifacts('items'), { deploymentRef: 'a-1', outbound: ['api.one.example'] }));
        const wider = await release('1.1.0', artifacts('items'), { deploymentRef: 'a-2', outbound: ['api.one.example', 'files.one.example'] });
        await h.admin.promoteVersion(staff, slug, 'prod', wider);
        expect(await prod()).toBe(wider);
      });
    });

    // Decided on #3539 (2026-11-30): until each major has a serving script of its own, a new major
    // would replace what every install runs, so it is refused whatever it changes.
    it('admits an additive promote within the major, and refuses a new major, additive or not, moving nothing', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', artifacts('items')));
        const additive = await release('1.1.0', artifacts('items', 'orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', additive);
        for (const next of [await release('2.0.0', artifacts('orders')), await release('2.0.1', artifacts('items', 'orders'))]) {
          const refused = await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', next, {
            permissionChange: true, migrationChange: true, exportBreak: true,
          }));
          expectNewMajor(refused, 'is a new major', 'Release the change within major 1', 'No acknowledgement passes');
        }
        expect(await prod()).toBe(additive);
      });
    });

    it('ranks a rollback like any promote: taking back what a release added is refused within the major', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        const older = await release('1.0.0', artifacts('items'));
        await host.admin.promoteVersion(staff, slug, 'prod', older);
        const newer = await release('1.1.0', artifacts('items', 'orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', newer);
        expectBreaking(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', older)), 'promoting 1.0.0 over 1.1.0', 'GET /api/orders');
        expect(await prod()).toBe(newer);
      });
    });

    it('does not judge over a version that recorded no artifacts, and refuses one that recorded none over one that did', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', null));
        // The rule starts at the first version that recorded them.
        const recorded = await release('1.1.0', artifacts('items'));
        await host.admin.promoteVersion(staff, slug, 'prod', recorded);
        const unrecorded = await release('1.2.0', null);
        expectBreaking(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', unrecorded)), 'recorded no model.json', 'cannot be ranked');
        expect(await prod()).toBe(recorded);
      });
    });

    // D-84 (#3615): a base with a manifest and no artifacts (pushed before they were kept, or while the
    // app was private, which is the one stored state) has its manifest compared on its own. Judged by
    // the real classifier over stored rows, so the answer is not one a fake made up.
    it('compares a plugin\'s manifest over a base that recorded no artifacts, so the widening is not passed unseen', async () => {
      const plugin = (...hosts: string[]) => ({ outbound: hosts, manifest: { model: { plugin: true } } });
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        const first = await release('1.0.0', null, { deploymentRef: 'a-1', ...plugin('api.one.example') });
        await host.admin.promoteVersion(staff, slug, 'prod', first);
        const wider = await release('1.1.0', artifacts('items'), { deploymentRef: 'a-2', ...plugin('api.one.example', 'files.one.example') });
        expectBreaking(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', wider)), 'manifest outbound', 'files.one.example');
        expect(await prod()).toBe(first);
        const same = await release('1.1.1', artifacts('items'), { deploymentRef: 'a-3', ...plugin('api.one.example') });
        await host.admin.promoteVersion(staff, slug, 'prod', same);
        expect(await prod()).toBe(same);
      });
      // The same base and a wider head, for an app that is no plugin: nothing to widen, so not judged.
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', null, { deploymentRef: 'a-1', outbound: ['api.one.example'] }));
        const wider = await release('1.1.0', artifacts('items'), { deploymentRef: 'a-2', outbound: ['api.one.example', 'files.one.example'] });
        await host.admin.promoteVersion(staff, slug, 'prod', wider);
        expect(await prod()).toBe(wider);
      });
    });

    it("does not judge a private app's promote, a new major included", async () => {
      await withVertical(false, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', artifacts('items', 'orders')));
        const breaking = await release('1.1.0', artifacts('items'));
        await host.admin.promoteVersion(staff, slug, 'prod', breaking);
        expect(await prod()).toBe(breaking);
        const next = await release('2.0.0', artifacts('orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', next);
        expect(await prod()).toBe(next);
      });
    });

    // #2565's rule for the listing: read in the unit that moves the channel.
    it('refuses a breaking promote of a vertical listed since the promote read it', async () => {
      await withVertical(false, async ({ fixture, host, staff, slug, release, prod }) => {
        const first = await release('1.0.0', artifacts('items', 'orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', first);
        const breaking = await release('1.1.0', artifacts('items'));
        fixture.interleave(`UPDATE verticals SET listed = 1 WHERE slug = '${slug}'`);
        expectBreaking(await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', breaking)), 'GET /api/orders');
        expect(await prod()).toBe(first);
      });
    });
  });
}
