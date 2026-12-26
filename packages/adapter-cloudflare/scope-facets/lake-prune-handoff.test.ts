/**
 * #3540 (c), condition 5: `LAKE_PASS_NET=on` never hands a supervised scope (a facet) its outbox prune. A
 * facet's env builds no host, so its executors are not known where its alarm would prune: it refuses the
 * hand-over and prunes as the pass would, in the same call, and its compare answer says it cannot judge.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { OUTBOX_RETENTION_DAYS, ulid, type OutboxPruneAlarmAnswer, type OutboxPruneHandOffAnswer } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

interface PruneScope {
  takeOutboxPruneHandOff(versionId: string, leaseMs: number, drainedBefore: string, limit: number, executors: readonly never[], due?: boolean): Promise<OutboxPruneHandOffAnswer>;
  pruneDrainedEventsCompared(drainedBefore: string, limit: number, executors: readonly never[], due?: boolean): Promise<{ pruned: number; alarm: OutboxPruneAlarmAnswer }>;
}
const stub = (s: ScopeId) => e.SCOPE.get(e.SCOPE.idFromName(s)) as unknown as PruneScope;
const retention = () => new Date(Date.now() - OUTBOX_RETENTION_DAYS * 86_400_000).toISOString();

describe('a supervised scope and the outbox prune hand-over (#3540 c)', () => {
  it('refuses the hand-over and prunes in the same call, and its compare answer cannot judge', async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScopeLocal({ tenantId: tenantId.parse(ulid()), scopeId: s, owner: principalId.parse(ulid()), roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    expect(await stub(s).takeOutboxPruneHandOff('01JTESTVRSN0000000000000AA', 86_400_000, retention(), 500, [], true)).toEqual({
      pruned: 0,
      handedOver: false,
      reason: "a facet's alarm cannot prune",
    });
    expect((await stub(s).pruneDrainedEventsCompared(retention(), 500, [], true)).alarm).toMatchObject({ unavailable: expect.stringMatching(/facet/) });
  });
});
