import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub } from '../src/directory-objects.js';
import { CUTOVER_TABLES, cutoverCoverageOf, cutoverParityOf, cutoverParityPage, parseCutoverAuthority, tenantCutoverParityOf, type CutoverParityPage, type CutoverRow, type CutoverWant, type TenantCutoverParity } from '../src/directory-cutover.js';
import type { ComparisonReceipt } from '../src/directory-mirror-verify.js';
import { seed } from './directory-split-fixture.js';

/**
 * K-68 step 3e: the registry's record of each tenant's cut-over flag, compared with the directory's,
 * which is the one acted on (`ControlPlaneDO.directoryCutoverParity`). Reads only, on both sides.
 * `BACKFILL_CONTROL_PLANE` has the dual-write, the backfill, the comparison and the cut-over on.
 */
const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`parity-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;
const registry = () => registryStub(env.DIRECTORY_REGISTRY);
const AT = '2026-12-01T00:00:00.000Z';

/** A flag as the directory keeps it, `recorded` meaning the directory believes the registry holds it. */
const plantFlag = (directory: Directory, tenantId: string, state: 'on' | 'draining' | 'off', sinceVersion: number) =>
  runInDurableObject(directory, (_i, s) =>
    s.storage.sql.exec(
      `INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, applied_seq, changed_at, changed_by, recorded_version)
       VALUES (?, ?, ?, 0, ?, 'staff:test', ?)`,
      tenantId, state, sinceVersion, AT, sinceVersion,
    ),
  );
const plantRecord = (tenantId: string, state: 'on' | 'draining' | 'off', sinceVersion: number) =>
  runInDurableObject(registry(), (_i, s) =>
    s.storage.sql.exec(
      `INSERT INTO directory_tenant_cutover (tenant_id, state, since_version, changed_at, changed_by) VALUES (?, ?, ?, ?, 'staff:test')`,
      tenantId, state, sinceVersion, AT,
    ),
  );
/** The comparison's run row and per-owner reports, as the directory keeps them. */
const comparison = (directory: Directory) =>
  runInDurableObject(directory, (_i, s) => ({
    run: s.storage.sql.exec(`SELECT * FROM directory_mirror_verify_run`).toArray(),
    owners: s.storage.sql.exec(`SELECT * FROM directory_mirror_verify ORDER BY owner`).toArray(),
  }));
/** Rewrite the comparison's run row: a run that began before the mirror switched a table on, or a later run. */
const editRun = (directory: Directory, edit: { drop?: string; run?: number }) =>
  runInDurableObject(directory, (_i, s) => {
    const row = s.storage.sql.exec(`SELECT run, tables FROM directory_mirror_verify_run WHERE id = 1`).one() as { run: number; tables: string };
    const tables = (JSON.parse(row.tables) as string[]).filter((t) => t !== edit.drop);
    s.storage.sql.exec(`UPDATE directory_mirror_verify_run SET tables = ?, run = ? WHERE id = 1`, JSON.stringify(tables), edit.run ?? row.run);
  });
const both = async (directory: Directory) => ({
  flags: await runInDurableObject(directory, (_i, s) => s.storage.sql.exec(`SELECT * FROM directory_mirror_cutover ORDER BY tenant_id`).toArray()),
  records: await runInDurableObject(registry(), (_i, s) => s.storage.sql.exec(`SELECT * FROM directory_tenant_cutover ORDER BY tenant_id`).toArray()),
});

async function parity(directory: Directory, query: { after?: string; limit?: number } = {}): Promise<CutoverParityPage> {
  const page = await directory.directoryCutoverParity(query);
  if (!page.enabled) throw new Error(page.reason);
  return page;
}

async function tenantParity(directory: Directory, tenantId: string): Promise<TenantCutoverParity> {
  const one = await directory.directoryTenantCutoverParity(tenantId);
  if (!one.enabled) throw new Error(one.reason);
  return one;
}

/**
 * A tenant compared clean and flipped on for real, so its registry record is the one the flip wrote;
 * `other` is a second tenant of the same world, never flipped.
 */
async function flippedForReal(directory: Directory, beforeFlip?: (t: string) => Promise<unknown>): Promise<{ t: string; other: string }> {
  const { t, other } = await runInDurableObject(directory, (_i, s) => {
    const w = seed(s.storage.sql);
    s.storage.sql.exec(`DELETE FROM directory_mirror_outbox`);
    return { t: w.t, other: w.other };
  });
  await directory.settleDirectoryBackfill();
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await directory.settleDirectoryMirror();
  await beforeFlip?.(t);
  const r = await directory.cutOverTenantDirectory(t, 'on', 'staff:test');
  if ('refused' in r) throw new Error(r.refused);
  return { t, other };
}

describe('directory cut-over parity, the registry against the directory (K-68 step 3e)', () => {
  it('names every kind of drift in a mixed fleet, agrees with a real flip, and writes nothing on either side', async () => {
    const directory = directoryOf();
    const { t: real } = await flippedForReal(directory);
    const p = `p${ulid()}`;
    const id = (n: string) => `${p}-${n}`;
    await plantFlag(directory, id('agrees'), 'off', 10);
    await plantRecord(id('agrees'), 'off', 10);
    await plantFlag(directory, id('missing'), 'off', 5);
    await plantFlag(directory, id('behind'), 'off', 9);
    await plantRecord(id('behind'), 'on', 4);
    await plantFlag(directory, id('ahead'), 'off', 3);
    await plantRecord(id('ahead'), 'on', 8);
    await plantFlag(directory, id('differs'), 'off', 6);
    await plantRecord(id('differs'), 'on', 6);
    await plantRecord(id('extra'), 'on', 2);
    const before = await both(directory);

    const page = await parity(directory, { limit: 500 });
    expect(page.next).toBeNull();
    expect(page.truncated).toBe(false);
    expect(page.counts).toMatchObject({ agrees: 2, draining: 0, missing: 1, behind: 1, ahead: 1, differs: 1, extra: 1, recordPending: 0 });
    expect(page.drift.map((r) => [r.tenantId, r.verdict])).toEqual([
      [id('ahead'), 'ahead'],
      [id('behind'), 'behind'],
      [id('differs'), 'differs'],
      [id('extra'), 'extra'],
      [id('missing'), 'missing'],
    ]);
    expect(page.drift.find((r) => r.verdict === 'differs')).toMatchObject({
      directory: { state: 'off', sinceVersion: 6, recorded: true },
      registry: { state: 'on', sinceVersion: 6 },
    });
    expect(page.drift.find((r) => r.verdict === 'extra')).toMatchObject({ directory: null, registry: { state: 'on', sinceVersion: 2 } });
    // The real flip is not drift: the registry holds exactly what the directory recorded.
    expect(page.drift.map((r) => r.tenantId)).not.toContain(real);

    // Read-only: neither side changed, and the tenant on is still on.
    expect(await both(directory)).toEqual(before);
    expect(await directory.directoryCutoverStatus({ tenantId: real })).toMatchObject({ tenants: [{ tenantId: real, state: 'on', recorded: true }] });
  });

  it('pages both sides over the same range, so a run of registry-only records never makes a flag past it read as missing', async () => {
    const directory = directoryOf();
    const p = `q${ulid()}`;
    const id = (n: number) => `${p}-${n}`;
    // Directory flags 1, 4, 5; the registry records 1, 2, 3, 4, 5 (2 and 3 are extra).
    for (const n of [1, 4, 5]) await plantFlag(directory, id(n), 'off', n);
    for (const n of [1, 2, 3, 4, 5]) await plantRecord(id(n), 'off', n);

    const seen: { tenantId: string; verdict: string }[] = [];
    let agrees = 0;
    let truncated = 0;
    let after: string | undefined = p;
    for (let pages = 0; after !== undefined && pages < 20; pages++) {
      const page = await parity(directory, { after, limit: 2 });
      // The registry is shared by this file's tests: judge this test's tenants only.
      seen.push(...page.drift.filter((r) => r.tenantId.startsWith(p)).map((r) => ({ tenantId: r.tenantId, verdict: r.verdict })));
      agrees += page.counts.agrees;
      if (page.truncated) truncated++;
      after = page.next !== null && page.next.startsWith(p) ? page.next : undefined;
    }
    // The first page reads flags 1 and 4 but the registry's 1, 2 (of 1–4): it stops at 2, so 4 is not missing.
    expect(truncated).toBeGreaterThan(0);
    expect(seen).toEqual([
      { tenantId: id(2), verdict: 'extra' },
      { tenantId: id(3), verdict: 'extra' },
    ]);
    expect(agrees).toBe(3);
  });

  it('counts a flip the directory has not recorded yet as on its way, and a tenant draining back as the expected transition, not as drift', () => {
    const owed = { state: 'on' as const, sinceVersion: 7, recorded: false };
    expect(cutoverParityOf('t', owed, null)).toMatchObject({ verdict: 'missing', recordPending: true });
    expect(cutoverParityOf('t', owed, { state: 'off', sinceVersion: 3 })).toMatchObject({ verdict: 'behind', recordPending: true });
    // Recorded, and still missing: drift.
    expect(cutoverParityOf('t', { ...owed, recorded: true }, null)).toMatchObject({ verdict: 'missing', recordPending: false });
    // Draining back from a recorded `on`: the registry records only the `off` that ends it, at a new flip.
    const draining = { state: 'draining' as const, sinceVersion: 7, recorded: true };
    expect(cutoverParityOf('t', draining, { state: 'on', sinceVersion: 7 })).toMatchObject({ verdict: 'draining', recordPending: false });
    // Counterexamples stay drift: another state at the same flip, or `on` recorded at another flip.
    expect(cutoverParityOf('t', draining, { state: 'off', sinceVersion: 7 })).toMatchObject({ verdict: 'differs' });
    expect(cutoverParityOf('t', { ...draining, state: 'on' }, { state: 'draining', sinceVersion: 7 })).toMatchObject({ verdict: 'differs' });
    expect(cutoverParityOf('t', draining, { state: 'on', sinceVersion: 6 })).toMatchObject({ verdict: 'behind' });
    // A page counts a drain apart and lists only the counterexample as drift.
    const page = cutoverParityPage(
      [{ tenantId: 'a', ...draining }, { tenantId: 'b', ...draining }],
      [{ tenantId: 'a', state: 'on', sinceVersion: 7, changedAt: '', changedBy: '' }, { tenantId: 'b', state: 'off', sinceVersion: 7, changedAt: '', changedBy: '' }],
      null,
      false,
    );
    expect(page.counts).toMatchObject({ draining: 1, differs: 1, agrees: 0 });
    expect(page.drift.map((r) => r.tenantId)).toEqual(['b']);
    // Ahead of an unrecorded flip is not the record on its way.
    expect(cutoverParityOf('t', owed, { state: 'on', sinceVersion: 9 })).toMatchObject({ verdict: 'ahead', recordPending: false });
  });

  it("judges the registry's want first: pending is the expected transition, refused and overridden are drift, and a want alone is no flip", () => {
    const want = (tenantId: string, to: 'on' | 'off', outcome: CutoverWant['outcome']): CutoverWant =>
      ({ tenantId, to, seq: 1, at: AT, by: 'staff:test', outcome, refusal: outcome === 'refused' ? 'the gate said no' : null });
    const wantOnly = (tenantId: string, w: CutoverWant) => ({ tenantId, state: 'off' as const, sinceVersion: 0, changedAt: AT, changedBy: 'staff:test', want: w });
    const on = { state: 'on' as const, sinceVersion: 7, recorded: true };
    expect(cutoverParityOf('t', null, wantOnly('t', want('t', 'on', 'pending')))).toMatchObject({ verdict: 'pending' });
    expect(cutoverParityOf('t', null, wantOnly('t', want('t', 'on', 'refused')))).toMatchObject({ verdict: 'refused' });
    // Adopted on, and the switch has since drained the tenant back: the registry wants what is not so.
    expect(cutoverParityOf('t', { ...on, state: 'draining' }, { state: 'on', sinceVersion: 7, want: want('t', 'on', 'adopted') })).toMatchObject({ verdict: 'overridden' });
    // Adopted and held: the flips are judged as before; a want off of a tenant never flipped leaves nothing to judge.
    expect(cutoverParityOf('t', on, { state: 'on', sinceVersion: 7, want: want('t', 'on', 'adopted') })).toMatchObject({ verdict: 'agrees' });
    expect(cutoverParityOf('t', null, wantOnly('t', want('t', 'off', 'adopted')))).toMatchObject({ verdict: 'agrees' });
    // A want alone does not record the flip that adopted it.
    expect(cutoverParityOf('t', { ...on, recorded: false }, wantOnly('t', want('t', 'on', 'adopted')))).toMatchObject({ verdict: 'missing', recordPending: true });

    const page = cutoverParityPage([], [wantOnly('p', want('p', 'on', 'pending')), wantOnly('r', want('r', 'on', 'refused'))], null, false);
    expect(page.counts).toMatchObject({ pending: 1, refused: 1, overridden: 0 });
    expect(page.drift.map((r) => r.tenantId)).toEqual(['r']);
    expect(tenantCutoverParityOf('p', true, null, wantOnly('p', want('p', 'on', 'pending')))).toMatchObject({ standing: 'adopting', verdict: 'pending' });

    expect([undefined, '', 'directory', 'registry'].map(parseCutoverAuthority)).toEqual(['directory', 'directory', 'directory', 'registry']);
    expect(() => parseCutoverAuthority('both')).toThrow(/not directory or registry/);
  });

  it('tells one tenant in parity from one with no evidence, an unknown id, and drift, and writes nothing on either side', async () => {
    const directory = directoryOf();
    const { t, other } = await flippedForReal(directory);
    const extra = `x${ulid()}`;
    await plantRecord(extra, 'on', 2);
    const before = await both(directory);

    // Flipped on for real: the registry holds the flip the directory acts on.
    const on = await tenantParity(directory, t);
    expect(on).toMatchObject({ tenantId: t, known: true, standing: 'parity', verdict: 'agrees', directory: { state: 'on', recorded: true }, registry: { state: 'on' } });
    expect(on.registry!.sinceVersion).toBe(on.directory!.sinceVersion);
    expect(on.coverage).toMatchObject({ standing: 'verified', compared: CUTOVER_TABLES, uncompared: [], checkedAt: on.directory!.verifiedAt });
    // A tenant of the same world never flipped: nothing to compare, which a page leaves silent.
    expect(await tenantParity(directory, other)).toMatchObject({ known: true, standing: 'no-evidence', verdict: null, directory: null, registry: null, coverage: null });
    // An id the directory has no tenant for: no evidence, and said to be unknown.
    expect(await tenantParity(directory, `nope-${ulid()}`)).toMatchObject({ known: false, standing: 'no-evidence', verdict: null });
    // A registry record with no flag: drift.
    expect(await tenantParity(directory, extra)).toMatchObject({ known: false, standing: 'drift', verdict: 'extra', directory: null, registry: { state: 'on', sinceVersion: 2 } });
    expect(await both(directory)).toEqual(before);

    // Flipped off: once settled, the registry records the off, and the tenant is in parity again.
    const off = await directory.cutOverTenantDirectory(t, 'off', 'staff:test');
    if ('refused' in off) throw new Error(off.refused);
    await directory.settleDirectoryCutover();
    expect(await tenantParity(directory, t)).toMatchObject({ standing: 'parity', verdict: 'agrees', directory: { state: 'off', recorded: true }, registry: { state: 'off' } });
  });

  it('calls a flip not recorded yet incomplete evidence, a drain parity, and a recorded flip with no record drift', () => {
    const flag = (over: Partial<CutoverRow>): CutoverRow => ({
      tenantId: 't', state: 'on', sinceVersion: 7, appliedSeq: 0, verifiedAt: null, changedAt: AT, changedBy: 'staff:test', recorded: false, tables: [], ...over,
    });
    const record = (state: 'on' | 'draining' | 'off', sinceVersion: number) => ({ tenantId: 't', state, sinceVersion, changedAt: AT, changedBy: 'staff:test' });
    expect(tenantCutoverParityOf('t', true, flag({}), null)).toMatchObject({ standing: 'record-pending', verdict: 'missing' });
    expect(tenantCutoverParityOf('t', true, flag({}), record('off', 3))).toMatchObject({ standing: 'record-pending', verdict: 'behind' });
    expect(tenantCutoverParityOf('t', true, flag({ recorded: true }), null)).toMatchObject({ standing: 'drift', verdict: 'missing' });
    expect(tenantCutoverParityOf('t', true, flag({ state: 'draining', recorded: true }), record('on', 7))).toMatchObject({ standing: 'parity', verdict: 'draining' });
    expect(tenantCutoverParityOf('t', true, flag({}), record('on', 9))).toMatchObject({ standing: 'drift', verdict: 'ahead' });
    expect(tenantCutoverParityOf('t', true, null, null)).toMatchObject({ standing: 'no-evidence', verdict: null });
  });

  it('calls a tenant whose flags agree but whose frozen family the comparison never read incomplete, and writes nothing', async () => {
    const directory = directoryOf();
    // The comparison finished clean, but its run's tables lack connect links: a run that began before the
    // mirror switched them on. The gate refuses that flip (#3842); the same run with every table read
    // admits it. The gap is then planted after the flip: the state a tenant flipped before the gate asked
    // can still be in, which this read must show.
    const { t } = await flippedForReal(directory, async (tenantId) => {
      const { tables } = (await comparison(directory)).run[0] as { tables: string };
      await editRun(directory, { drop: '_substrat_connect_links' });
      expect(await directory.cutOverTenantDirectory(tenantId, 'on', 'staff:test')).toEqual({ refused: expect.stringMatching(/did not compare _substrat_connect_links/) });
      await runInDurableObject(directory, (_i, s) => s.storage.sql.exec(`UPDATE directory_mirror_verify_run SET tables = ? WHERE id = 1`, tables));
    });
    await editRun(directory, { drop: '_substrat_connect_links' });
    const before = { ...(await both(directory)), comparison: await comparison(directory) };

    const one = await tenantParity(directory, t);
    expect(one).toMatchObject({ standing: 'parity', verdict: 'agrees', directory: { state: 'on', tables: CUTOVER_TABLES } });
    expect(one.coverage).toMatchObject({ standing: 'incomplete', uncompared: ['_substrat_connect_links'], checkedAt: one.directory!.verifiedAt });
    expect(one.coverage!.compared).toEqual(CUTOVER_TABLES.filter((x) => x !== '_substrat_connect_links'));
    expect(one.coverage!.reason).toContain('did not compare _substrat_connect_links');

    // The next run has begun and not reached the tenant: no row keeps the tables its last comparison read.
    await editRun(directory, { run: Number((before.comparison.run[0] as { run: number }).run) + 1 });
    expect((await tenantParity(directory, t)).coverage).toMatchObject({ standing: 'incomplete', compared: [], uncompared: CUTOVER_TABLES });
    await editRun(directory, { run: Number((before.comparison.run[0] as { run: number }).run) });

    // Read-only: the flags, the records and the comparison's rows are as they were.
    expect({ ...(await both(directory)), comparison: await comparison(directory) }).toEqual(before);
  });

  it('judges the frozen tables against the comparison receipt: verified, differs, incomplete or none', () => {
    const tally = { rows: 4, missing: 0, extra: 0, differs: 0, inFlight: 0, truncated: 0, sample: [], entries: { checked: 1, differ: 0, inFlight: false, sample: [], truncated: false }, filled: true, error: null };
    const receipt = (over: Partial<ComparisonReceipt['result']> = {}, tables: string[] | null = ['a', 'b', 'c']): ComparisonReceipt => {
      const result = { ...tally, ...over };
      const verified = result.error === null && result.missing + result.extra + result.differs === 0 && result.truncated === 0 && !!result.entries && result.entries.differ === 0;
      return { checkedAt: AT, result: { ...result, verified }, tables };
    };
    // Genuinely complete: nothing differs, nothing in flight (keys or entries), every frozen table compared.
    expect(cutoverCoverageOf(['a', 'b'], receipt())).toEqual({ standing: 'verified', checkedAt: AT, compared: ['a', 'b'], uncompared: [], reason: null });
    expect(cutoverCoverageOf(['a', 'd'], receipt())).toMatchObject({ standing: 'incomplete', compared: ['a'], uncompared: ['d'] });
    expect(cutoverCoverageOf(['a'], receipt({}, null))).toMatchObject({ standing: 'incomplete', compared: [], uncompared: ['a'] });
    expect(cutoverCoverageOf(['a'], receipt({ differs: 1 }))).toMatchObject({ standing: 'differs', compared: ['a'] });
    expect(cutoverCoverageOf(['a'], receipt({ entries: { ...tally.entries, differ: 1 } }))).toMatchObject({ standing: 'differs' });
    expect(cutoverCoverageOf(['a'], receipt({ error: 'refused' }))).toMatchObject({ standing: 'incomplete', compared: [], uncompared: ['a'] });
    expect(cutoverCoverageOf(['a'], receipt({ truncated: 1 }))).toMatchObject({ standing: 'incomplete', compared: ['a'] });
    expect(cutoverCoverageOf(['a'], receipt({ entries: { ...tally.entries, truncated: true } }))).toMatchObject({
      standing: 'incomplete', reason: expect.stringContaining('routing entries'),
    });
    // Changes in flight: the receipt still verifies, but keys were set aside unjudged, or entries not compared.
    expect(cutoverCoverageOf(['a'], receipt({ inFlight: 2 }))).toMatchObject({ standing: 'incomplete', compared: ['a'], reason: expect.stringMatching(/in flight/) });
    expect(cutoverCoverageOf(['a'], receipt({ entries: { ...tally.entries, checked: 0, inFlight: true } }))).toMatchObject({ standing: 'incomplete', reason: expect.stringMatching(/in flight/) });
    expect(cutoverCoverageOf(['a'], null)).toMatchObject({ standing: 'none', checkedAt: null, uncompared: ['a'] });
  });
});
