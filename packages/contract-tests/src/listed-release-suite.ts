import { describe, it, expect } from 'vitest';
import { errorCodeOf, platformActorId, type PlatformActorId, type ReleaseArtifacts } from '@substrat-run/contracts';
import { BREAKING_WITHIN_MAJOR_REASON, ulid, type ScopeHost } from '@substrat-run/kernel';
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
        release: (version: string, recorded: ReleaseArtifacts | null) => Promise<string>;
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
        const release = async (version: string, recorded: ReleaseArtifacts | null) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id, verticalSlug: slug, version, manifestDigest: `m-${id}`, permissionDigest: 'p', deploymentRef: null,
            ...(await heldMigrations('g', recorded ? { artifacts: recorded } : {})),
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
    const expectBreaking = (err: Error, ...phrases: string[]) => {
      expect(errorCodeOf(err)).toBe('conflict');
      expect((err as { extensions?: { reason?: string } }).extensions?.reason).toBe(BREAKING_WITHIN_MAJOR_REASON);
      for (const phrase of phrases) expect(err.message).toContain(phrase);
    };

    it('refuses a promote ranked major within the major, whatever it acknowledges, and moves nothing', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        // A first promote has nothing to compare with.
        const first = await release('1.0.0', artifacts('items', 'orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', first);
        const breaking = await release('1.1.0', artifacts('items'));
        const refused = await refusalOf(host.admin.promoteVersion(staff, slug, 'prod', breaking, {
          permissionChange: true, migrationChange: true, exportBreak: true,
        }));
        expectBreaking(refused, 'GET /api/orders: operation removed', 'Release it as a new major (2.0.0)', 'No acknowledgement passes');
        expect(await prod()).toBe(first);
        expect((await host.admin.listChannelHistory(staff, slug)).map((h) => h.versionId)).toEqual([first]);
      });
    });

    it('admits an additive promote within the major, and a breaking one that goes to a new major', async () => {
      await withVertical(true, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', artifacts('items')));
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.1.0', artifacts('items', 'orders')));
        const next = await release('2.0.0', artifacts('orders'));
        await host.admin.promoteVersion(staff, slug, 'prod', next);
        expect(await prod()).toBe(next);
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

    it("does not judge a private app's promote", async () => {
      await withVertical(false, async ({ host, staff, slug, release, prod }) => {
        await host.admin.promoteVersion(staff, slug, 'prod', await release('1.0.0', artifacts('items', 'orders')));
        const breaking = await release('1.1.0', artifacts('items'));
        await host.admin.promoteVersion(staff, slug, 'prod', breaking);
        expect(await prod()).toBe(breaking);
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
