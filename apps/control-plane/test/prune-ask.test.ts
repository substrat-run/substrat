/**
 * K-74: the control plane's answer to a scope's ask for its outbox prune (`prune-ask.ts`), and the door that carries it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { answerPruneAsk, type PruneAskDeps } from '../src/prune-ask.js';
import { answerScopePrompt } from '../src/scope-prompts.js';

const rec = { id: ulid(), tenantId: ulid(), vertical: 'team/todo', status: 'active' } as Scope;
const report = { count: 3, through: '2026-12-01T00:00:00.000Z', at: '2026-12-28T01:00:00.000Z', upTo: 7 };
const deps = (over: Partial<PruneAskDeps> = {}) => {
  const behind = vi.fn(async () => {});
  const recordReport = vi.fn<PruneAskDeps['recordReport']>(async () => 'written');
  const d: PruneAskDeps = { selected: () => true, lakeOwned: async () => true, askMark: async () => ({ versionId: 'v1' }), recordReport, behind, retentionDays: 14, ...over };
  return { d, behind, recordReport };
};

describe('a scope’s ask for its outbox prune', () => {
  it('is granted for the version on record, with the pass’s retention, and its report acknowledged', async () => {
    const { d, behind, recordReport } = deps();
    expect(await answerPruneAsk(d, rec, { versionId: 'v1', report })).toEqual({ granted: { versionId: 'v1', retentionDays: 14, acknowledged: { at: report.at, upTo: 7 } } });
    expect(recordReport).toHaveBeenCalledWith(rec, report);
    expect(behind).not.toHaveBeenCalled();
  });

  it('is granted without an acknowledgement when its report is refused, and a repeat is acknowledged', async () => {
    expect(await answerPruneAsk(deps({ recordReport: async () => 'refused' }).d, rec, { versionId: 'v1', report })).toEqual({ granted: { versionId: 'v1', retentionDays: 14 } });
    expect(await answerPruneAsk(deps({ recordReport: async () => 'repeat' }).d, rec, { versionId: 'v1', report })).toMatchObject({ granted: { acknowledged: { upTo: 7 } } });
    expect(await answerPruneAsk(deps({ recordReport: async () => Promise.reject(new Error('x')) }).d, rec, { versionId: 'v1', report })).toEqual({ granted: { versionId: 'v1', retentionDays: 14 } });
  });

  it.each<[string, Partial<PruneAskDeps>, unknown]>([
    ['says it cannot', {}, { cannot: 'no-note' }],
    ['names no version', {}, {}],
    ['runs another version than the one on record', { askMark: async () => ({ versionId: 'v2' }) }, { versionId: 'v1' }],
    ['runs a version whose record cannot be read', { askMark: async () => { throw new Error('unreadable'); } }, { versionId: 'v1' }],
  ])('is refused and the scope put behind when it %s', async (_, over, ask) => {
    const { d, behind } = deps(over);
    expect(await answerPruneAsk(d, rec, ask)).toEqual({ refused: expect.any(String) });
    expect(behind).toHaveBeenCalledWith(rec);
  });

  it.each<[string, Partial<PruneAskDeps>, unknown, string]>([
    ['the switch does not select the app', { selected: () => false }, { versionId: 'v1', report }, 'not selected'],
    ['the lake is not the broker’s', { lakeOwned: async () => false }, { versionId: 'v1', report }, 'not owned'],
    ['the lake is not the broker’s, even for a cannot', { lakeOwned: async () => false }, { cannot: 'this bundle registers no scope host that names its executors' }, 'not owned'],
    ['the version carries no mark, an older bundle that asks: the pass visits it', { askMark: async () => false as const }, { versionId: 'v1', report }, 'its version is not marked for this'],
  ])('is refused without a trace where %s: the behind set only takes a scope the pass would have left', async (_, over, ask, why) => {
    const { d, behind, recordReport } = deps(over);
    expect(await answerPruneAsk(d, rec, ask)).toEqual({ refused: why });
    expect(behind).not.toHaveBeenCalled();
    expect(recordReport).not.toHaveBeenCalled();
  });
});

describe('the door', () => {
  const ask = (body: object) => {
    const drain = vi.fn(async () => Response.json({}));
    return answerScopePrompt(
      { props: { app: 'team/todo' }, pruneRefusal: () => null, record: async () => rec, drain },
      new Request('https://control-plane/internal/drain-scope', { method: 'POST', body: JSON.stringify({ tenantId: rec.tenantId, scopeId: rec.id, ...body }) }),
    ).then(() => drain);
  };
  it('takes a prune ask off the route’s own body and hands it on beside it', async () => {
    const drain = await ask({ events: false, prune: { cannot: 'this bundle registers no scope host that names its executors' } });
    expect(drain.mock.calls).toEqual([[{ tenantId: rec.tenantId, scopeId: rec.id, events: false }, rec, { cannot: 'this bundle registers no scope host that names its executors' }]]);
  });
});
