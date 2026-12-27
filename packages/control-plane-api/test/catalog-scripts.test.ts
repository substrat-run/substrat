/**
 * `src/catalog-scripts.ts`: the scripts the platform's catalog holds live, cut per day. The day's count is
 * what Cloudflare's is compared with, so a pruned archive script must leave it the day it is marked.
 */
import { describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { catalogScriptsOnDay, createCatalogScriptReader, readCatalogScripts, type CatalogScripts } from '../src/catalog-scripts.js';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const at = (iso: string) => Date.parse(iso);
const catalog: CatalogScripts = {
  archives: [
    { ref: 'crm-a', createdAtMs: at('2026-11-01T10:00:00Z'), prunedAtMs: at('2026-12-10T03:00:00Z') },
    { ref: 'crm-b', createdAtMs: at('2026-12-05T10:00:00Z'), prunedAtMs: null },
    { ref: 'crm-c', createdAtMs: at('2026-12-21T09:00:00Z'), prunedAtMs: null },
  ],
  current: ['crm', 'preview-copy'],
  truncated: false,
};

describe('the scripts the catalog holds on a day', () => {
  it('holds an archive script from its push until the day after it is marked pruned, and the present state only for a day that is recent', () => {
    // Pushed 11-01, marked 12-10: live on 12-09 (end of day), gone on 12-10. A script pushed on the day counts that day.
    expect(catalogScriptsOnDay(catalog, '2026-12-09', NOW)).toEqual(['crm-a', 'crm-b']);
    expect(catalogScriptsOnDay(catalog, '2026-12-10', NOW)).toEqual(['crm-b']);
    expect(catalogScriptsOnDay(catalog, '2026-10-31', NOW)).toEqual([]);
    // The two days before now also hold what the directory names now (serving, environment, unfinished copies).
    expect(catalogScriptsOnDay(catalog, '2026-12-20', NOW)).toEqual(['crm', 'crm-b', 'preview-copy']);
  });
});

describe('reading the catalog', () => {
  const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
  const admin = (copies: Record<string, string[]>, fail = false) => {
    let reads = 0;
    return {
      reads: () => reads,
      admin: {
        listVerticals: async () => {
          reads += 1;
          if (fail && reads === 1) throw new Error('directory down');
          return [{ slug: 'crm', servingRef: 'crm', earlierMajors: [{ ref: 'crm_m1' }], ownerTenant: 'T1' }];
        },
        listVersions: async () => [
          { deploymentRef: 'crm-b', createdAt: '2026-12-05T10:00:00.000Z', bundlePrunedAt: null },
          { deploymentRef: null, createdAt: '2026-12-05T10:00:00.000Z', bundlePrunedAt: null },
        ],
        listEnvironments: async () => [{ serving: { ref: 'crm_e1' }, earlierMajors: [] }],
        listScopeScriptCopies: async (_a: unknown, f: { state: string }) => (copies[f.state] ?? []).map((scriptRef) => ({ scriptRef })),
      } as never,
    };
  };

  it('names archive, serving, environment and unfinished-copy scripts, once each, and says when the copy ledger overflowed its page', async () => {
    const { admin: a } = admin({ pending: ['fork-1'], kept: ['fork-1', 'preview-copy'], stranded: ['reaped-copy'] });
    const read = await readCatalogScripts(a, ACTOR);
    expect(read.archives.map((x) => x.ref)).toEqual(['crm-b']);
    expect([...read.current].sort()).toEqual(['crm', 'crm_e1', 'crm_m1', 'fork-1', 'preview-copy', 'reaped-copy']);
    expect(read.truncated).toBe(false);
    const big = admin({ eligible: Array.from({ length: 1_000 }, (_, i) => `c${i}`) });
    expect((await readCatalogScripts(big.admin, ACTOR)).truncated).toBe(true);
  });

  it('reads once for every day of a pass, and a failed read gives a day no count instead of failing it, asking again the next day', async () => {
    const { admin: a, reads } = admin({}, true);
    const read = createCatalogScriptReader({ admin: a, actor: ACTOR, now: () => NOW });
    expect(await read('2026-12-20')).toBeNull();
    expect((await read('2026-12-20'))!.map((s) => s.script)).toContain('crm-b');
    await read('2026-12-19');
    expect(reads()).toBe(2);
  });
});
