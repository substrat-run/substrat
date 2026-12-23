import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox, type DirectoryLakeRow } from '@substrat-run/kernel';
import { backfillDirectoryLake } from '../src/directory-lake-backfill.js';

const staff = platformActorId.parse(ulid());
let close: () => Promise<void> = async () => {};
afterEach(() => close());

/** A one-database host holding three admin rows (three tenants), and a sink that records. */
async function world() {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-lake-backfill-'));
  const secretBox = webCryptoSecretBox('test-wrap', crypto.getRandomValues(new Uint8Array(32)));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox });
  close = async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); };
  for (let i = 0; i < 3; i++) {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `b-${t.toLowerCase()}`, name: 'Backfill' });
  }
  const shipped: DirectoryLakeRow[][] = [];
  const sink = { ship: async (rows: DirectoryLakeRow[]) => (shipped.push(rows), { ref: `r${shipped.length}` }) };
  const run = (over: { dryRun?: boolean; after?: number; limit?: number; archive?: boolean; dataset?: 'admin_log' | 'access_log' }) =>
    backfillDirectoryLake({ admin: host.admin, actor: staff, sink },
      { dataset: 'admin_log', dryRun: true, after: 0, limit: 2, ...over });
  return { host, shipped, run };
}

describe('the directory lake backfill (K-70)', () => {
  it('reads on a dry run and ships nothing; a real run is refused while the data set is not capturing', async () => {
    const { shipped, run } = await world();
    expect(await run({})).toMatchObject({ dryRun: true, capturing: false, rows: 2, next: 2, done: false, ref: null });
    await expect(run({ dryRun: false })).rejects.toMatchObject({ reason: 'not-capturing' });
    expect(shipped).toEqual([]);
  });

  it('walks to the end page by page, refusing a page out of order before shipping it', async () => {
    const { host, shipped, run } = await world();
    await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
    await expect(run({ dryRun: false, after: 2 })).rejects.toMatchObject({ reason: 'out-of-order' });
    expect(shipped).toEqual([]);

    let answer = await run({ dryRun: false });
    while (!answer.done) answer = await run({ dryRun: false, after: answer.next! });
    // The three rows before capture, in pages of two; the switch's own row and every receipt the
    // walk writes were captured by the trigger, so the walk does not chase them.
    expect(shipped.map((page) => page.map((r) => r.kind))).toEqual([['createTenant', 'createTenant'], ['createTenant']]);
    expect(answer).toMatchObject({ done: true, resumeAfter: 3, backfilledAt: expect.any(String) });
  });

  // #4907: the route records a page against the capture it read before the page. A capture switched off and
  // on while the page ships starts a new walk at rowid 0, so the old page must not finish it.
  it('refuses to record a page when the data set\'s capture was switched off and on while it shipped', async () => {
    const { host, shipped } = await world();
    await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const sink = {
      ship: async (rows: DirectoryLakeRow[]) => {
        shipped.push(rows);
        await tick();
        await host.admin.setDirectoryLakeCapture!(staff, []);
        await tick();
        await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
        return { ref: 'r' };
      },
    };
    await expect(backfillDirectoryLake({ admin: host.admin, actor: staff, sink }, { dataset: 'admin_log', dryRun: false, after: 0, limit: 10 }))
      .rejects.toThrow(/read the page again/);
    expect(shipped).toHaveLength(1);
    expect((await host.admin.directoryLakeCapture!(staff))[0]).toMatchObject({ backfillAfter: 0, backfilledAt: null });
  });

  it('walks the admin archive only while it is on, shipping each row sealed under its owner\'s key, under its own mark', async () => {
    const { host, shipped, run } = await world();
    await expect(run({ archive: true, dataset: 'access_log' })).rejects.toMatchObject({ reason: 'unfit' });
    await host.admin.setDirectoryLakeCapture!(staff, ['admin_log']);
    // Off, even a dry run is refused: only the archive's record says where its walk ends.
    await expect(run({ archive: true })).rejects.toMatchObject({ reason: 'not-archiving' });

    await host.admin.setDirectoryLakeCapture!(staff, ['admin_log'], { archive: true });
    let answer = await run({ dryRun: false, archive: true });
    while (!answer.done) answer = await run({ dryRun: false, archive: true, after: answer.next! });
    // Every admin row up to where the archive began: the capture switch's own row, written before, too.
    const rows = shipped.flat();
    expect(rows.map((r) => r.kind)).toEqual(['createTenant', 'createTenant', 'createTenant', 'setDirectoryLakeCapture']);
    for (const r of rows) {
      expect(r).not.toHaveProperty('whole');
      expect(JSON.parse(r.row)._archive).toMatchObject({ version: 1, owner: r.tenantId ? `tenant:${r.tenantId}` : 'platform', keyId: expect.any(String) });
    }
    expect(answer).toMatchObject({ done: true, resumeAfter: 4, backfilledAt: expect.any(String), archive: { archived: 2, shredded: 0 } });
    // The capture's own mark did not move.
    expect((await host.admin.directoryLakeCapture!(staff))[0]).toMatchObject({ backfillAfter: 0, backfilledAt: null, archive: { backfillAfter: 4 } });
  });
});
