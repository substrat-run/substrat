/**
 * K-69's safety net (#3540): the evidence the index keeps for the reserve's retirement
 * (`src/tenant-due-evidence.ts`). Each case uses an index object of its own and passes its own `at`,
 * so the days are the test's. Nothing here nudges or retires anything.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { tenantDueCoverage } from '../src/tenant-due-coverage.js';
import {
  coverageEvidence,
  nudgeEvidence,
  TENANT_DUE_EVIDENCE_DAYS,
  TENANT_DUE_EVIDENCE_NAMED_PER_DAY,
} from '../src/tenant-due-evidence.js';
import type { TenantDueIndexDo } from '../src/tenant-due-index-do.js';

const H = 60 * 60_000;
const DAY = 24 * H;
const D1 = Date.parse('2026-12-01T06:00:00.000Z');
const freshIndex = () => env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(`evidence-${ulid()}`)) as unknown as TenantDueIndexDo;
const lost = (dueAt: number) => ({ held: 1, started: 0, overdue: 1, heldEarliestAt: dueAt, heldDueAt: dueAt, unarmed: true });
const nudge = { pages: 1, selected: 3, duplicates: 0, truncated: false, armed: 2, onTime: 0, cleared: 0, dropped: 0, failed: 1, failedTenantIds: ['t-fail'] };

describe('the evidence the tenant due index keeps (K-69 safety net)', () => {
  it('adds each reading to its day, names the tenants the index did not cover, and sums the reserve across sites', async () => {
    const index = freshIndex();
    // 06:00 at the reap site: one covered, one missed, one unread.
    const reap = tenantDueCoverage();
    reap.add('t-covered', lost(D1 - 2 * H), { tenantId: 't-covered', earliestAt: D1 - 2 * H, stamp: 1 });
    reap.add('t-missed', lost(D1 - 2 * H), null);
    reap.add('t-again', lost(D1 - 2 * H), undefined);
    await index.record(coverageEvidence('reap', D1, reap.report()));
    // 06:15, the same site: the unread tenant again, now read and missed; the copies site, one late.
    const reap2 = tenantDueCoverage();
    reap2.add('t-again', lost(D1 - 2 * H), null);
    await index.record(coverageEvidence('reap', D1 + 15 * 60_000, reap2.report()));
    const copies = tenantDueCoverage();
    copies.add('t-late', lost(D1 - 3 * H), { tenantId: 't-late', earliestAt: D1, stamp: 1 });
    await index.record(coverageEvidence('copies', D1 + 15 * 60_000, copies.report()));
    await index.record(nudgeEvidence(D1 + 15 * 60_000, nudge));
    // The next day, one quiet handoff and one clean nudge.
    const quiet = tenantDueCoverage();
    quiet.add('t-quiet', { held: 0, started: 1, overdue: 0, heldEarliestAt: null, heldDueAt: null, unarmed: false }, null);
    await index.record(coverageEvidence('reap', D1 + DAY, quiet.report()));
    await index.record(nudgeEvidence(D1 + DAY, { ...nudge, armed: 1, failed: 0, failedTenantIds: [], truncated: true }));

    const read = await index.evidence({ since: '2026-12-01', until: '2026-12-02' });
    expect(read.days).toEqual([
      { day: '2026-12-01', source: 'copies', counts: { late: 1, reports: 1, rescued: 1, tenants: 1 } },
      { day: '2026-12-01', source: 'nudge', counts: { armed: 2, failed: 1, pages: 1, reports: 1, selected: 3 } },
      { day: '2026-12-01', source: 'reap', counts: { covered: 1, missed: 2, reports: 2, rescued: 4, tenants: 4, unread: 1 } },
      { day: '2026-12-02', source: 'nudge', counts: { armed: 1, pages: 1, reports: 1, selected: 3, truncatedRuns: 1 } },
      { day: '2026-12-02', source: 'reap', counts: { reports: 1, tenants: 1, unheld: 1 } },
    ]);
    expect(read.reserve).toEqual({ reports: 4, tenants: 6, rescued: 5, covered: 1, late: 1, missed: 2, unread: 1, unheld: 1 });
    expect(read.totals['nudge']).toEqual({ armed: 3, failed: 1, pages: 2, reports: 2, selected: 6, truncatedRuns: 1 });
    // A tenant named twice in a day is one row: the latest verdict, both readings counted.
    expect(read.named).toEqual([
      { day: '2026-12-01', source: 'copies', tenantId: 't-late', verdict: 'late', dueAt: D1 - 3 * H, indexedAt: D1, firstAt: D1 + 15 * 60_000, lastAt: D1 + 15 * 60_000, times: 1 },
      { day: '2026-12-01', source: 'nudge', tenantId: 't-fail', verdict: 'failed', dueAt: null, indexedAt: null, firstAt: D1 + 15 * 60_000, lastAt: D1 + 15 * 60_000, times: 1 },
      { day: '2026-12-01', source: 'reap', tenantId: 't-again', verdict: 'missed', dueAt: D1 - 2 * H, indexedAt: 'absent', firstAt: D1, lastAt: D1 + 15 * 60_000, times: 2 },
      { day: '2026-12-01', source: 'reap', tenantId: 't-missed', verdict: 'missed', dueAt: D1 - 2 * H, indexedAt: 'absent', firstAt: D1, lastAt: D1, times: 1 },
    ]);
    expect(read.namedTruncated).toBe(false);
    // One day alone, and a day nothing recorded.
    expect((await index.evidence({ since: '2026-12-02' })).named).toEqual([]);
    expect(await index.evidence({ since: '2026-11-30' })).toMatchObject({ days: [], named: [], reserve: { rescued: 0 } });
  });

  it("names at most the day's cap per source, counts the rest, and forgets days past retention", async () => {
    const index = freshIndex();
    const ids = Array.from({ length: TENANT_DUE_EVIDENCE_NAMED_PER_DAY + 5 }, (_, i) => `t-${String(i).padStart(3, '0')}`);
    for (let i = 0; i < ids.length; i += 20) {
      const page = ids.slice(i, i + 20);
      const recorded = await index.record({
        at: D1, source: 'hostname',
        counts: { rescued: page.length, missed: page.length },
        named: page.map((tenantId) => ({ tenantId, verdict: 'missed', dueAt: D1 - 2 * H, indexedAt: null })),
      });
      expect(recorded.named + recorded.dropped).toBe(page.length);
    }
    // A tenant already named is still updated once the day is full.
    expect(await index.record({ at: D1 + H, source: 'hostname', counts: {}, named: [{ tenantId: 't-000', verdict: 'unread', dueAt: D1, indexedAt: 'unread' }] }))
      .toEqual({ named: 1, dropped: 0 });
    // Another source has its own cap.
    expect(await index.record(nudgeEvidence(D1, nudge))).toEqual({ named: 1, dropped: 0 });

    const read = await index.evidence({ since: '2026-12-01' });
    expect(read.days.find((d) => d.source === 'hostname')?.counts).toEqual({ missed: ids.length, namedDropped: 5, rescued: ids.length });
    expect(read.named.filter((n) => n.source === 'hostname')).toHaveLength(TENANT_DUE_EVIDENCE_NAMED_PER_DAY);
    expect(read.named[0]).toMatchObject({ tenantId: 't-000', verdict: 'unread', times: 2 });

    // The last day kept is the record's own day less retention; one day further, D1 is gone.
    await index.record({ at: D1 + (TENANT_DUE_EVIDENCE_DAYS - 1) * DAY, source: 'reap', counts: { reports: 1 } });
    expect((await index.evidence({ since: '2026-12-01' })).days).toHaveLength(2);
    await index.record({ at: D1 + TENANT_DUE_EVIDENCE_DAYS * DAY, source: 'reap', counts: { reports: 1 } });
    expect(await index.evidence({ since: '2026-12-01' })).toMatchObject({ days: [], named: [] });
  });

  it('refuses a record or a read it cannot keep to its shape', async () => {
    const index = freshIndex();
    const bad = [
      { at: D1, source: 'Reap', counts: {} },
      { at: D1, source: 'reap', counts: { late: -1 } },
      { at: D1, source: 'reap', counts: { 'not a key': 1 } },
      { at: D1, source: 'reap', counts: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 1])) },
      { at: D1, source: 'reap', counts: {}, named: [{ tenantId: '', verdict: 'missed', dueAt: null, indexedAt: null }] },
      { at: Number.NaN, source: 'reap', counts: {} },
    ];
    for (const entry of bad) await expect(() => index.record(entry)).rejects.toThrow(/not a tenant due evidence record/);
    for (const query of [{ since: '2026-13-01' }, { since: '2026-12-02', until: '2026-12-01' }, { since: '2026-01-01', until: '2026-12-01' }]) {
      await expect(() => index.evidence(query)).rejects.toThrow(/not a tenant due evidence record/);
    }
    expect((await index.evidence({ since: '2026-12-01' })).days).toEqual([]);
  });
});
