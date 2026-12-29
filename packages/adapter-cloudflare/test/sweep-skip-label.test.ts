import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid, type ScheduleRunReport } from '@substrat-run/kernel';
import type { ScopeSweepOutcome } from '../src/scope-sweeper-do.js';
import { sweepNetTest } from './worker.js';

/**
 * A skipped run's sweep entry says why it was skipped, each by its own reason, and names the
 * platform-request queue only for a purge deferred because it was full. A skip no reason covers (a
 * not-due schedule from a host that still reported one) writes no entry; the pulse answers for it.
 */
interface Sweeper {
  noteScope(tenantId: string, scopeId: string): Promise<{ scopes: number }>;
  sweepNow(): Promise<ScopeSweepOutcome>;
}
const tenant = tenantId.parse(ulid());
const QUEUE = 'deferred: the platform-request queue is full';

beforeEach(() => {
  Object.assign(sweepNetTest(), { mode: undefined, switches: {}, version: null, answers: {}, visits: {}, pulse: true, reported: {} });
});

it('labels each skipped run by its own reason; an unreasoned skip is the pulse, never the full queue', async () => {
  const sweeper = env.NET_SWEEPER.get(env.NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & Sweeper;
  const skipped = (operation: string, reason?: 'deferred' | 'lifecycle') =>
    ({ operation, outcome: 'skipped' as const, ...(reason ? { reason } : {}) });
  const answers: Record<string, ScheduleRunReport> = {
    // A mixed pass: the report's own flag says held, and one run was a deferred purge.
    mixed: { fired: 0, skipped: 2, failed: 0, errors: [], lifecycleHeld: true, deferred: 1, runs: [skipped('p/purge', 'deferred'), skipped('p/tick', 'lifecycle')] },
    // A host from before the reason: a not-due schedule it still reported, nothing else said.
    notDue: { fired: 0, skipped: 1, failed: 0, errors: [], runs: [skipped('n/tick')] },
    // The same host deferring a purge: read by its report's flag.
    olderDeferred: { fired: 0, skipped: 1, failed: 0, errors: [], deferred: 1, runs: [skipped('o/purge')] },
  };
  const scopes: Record<string, ScopeId> = {};
  for (const [name, schedules] of Object.entries(answers)) {
    scopes[name] = scopeId.parse(ulid());
    sweepNetTest().answers[scopes[name]] = { schedules };
    await sweeper.noteScope(tenant, scopes[name]);
  }
  const outcome = await sweeper.sweepNow();
  if ('error' in outcome) throw new Error(outcome.error);
  const said = (name: string) =>
    (sweepNetTest().reported?.[scopes[name]!] ?? []).filter((e) => e.kind === 'schedule').map((e) => [e.operation, e.error ?? null]);
  expect(said('mixed')).toEqual([['p/purge', QUEUE], ['p/tick', "held by the scope's lifecycle"]]);
  // The pulse, with no error: the pass reached the scope, and nothing claims the queue was full.
  expect(said('notDue')).toEqual([['net/x', null]]);
  expect(said('olderDeferred')).toEqual([['o/purge', QUEUE]]);
});
