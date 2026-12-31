import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type DependentErasure, type OwedDependentErasure } from '@substrat-run/contracts';
import { dependentErasureClaimUntil, retryOwedDependentErasures } from '../src/dependent-erasure.js';
import { ulid } from '../src/ulid.js';

/**
 * K-63 with K-69: the dependents' retry has two starters (the scheduled pass and the tenant's alarm), so it
 * claims each row before its door is asked. These hold the claim's three answers, and that one door that is
 * down holds up no other.
 */
const actor = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const NOW = '2026-12-27T12:00:00.000Z';
const row = (subjectId: string, attempts = 0): OwedDependentErasure => ({
  tenantId: t, subjectId, vertical: 'notes', scopeId: scopeId.parse(ulid()), attempts, nextAt: '2026-12-27T11:00:00.000Z',
});

describe('retryOwedDependentErasures with claims (K-69)', () => {
  it('asks only the rows it claimed, leaves a row whose claim threw for a later run, and one door down holds up no other', async () => {
    const [lost, threw, down, up] = [row('lost'), row('threw'), row('down', 2), row('up')];
    const claims: unknown[][] = [];
    const recorded: DependentErasure[] = [];
    const asked: string[] = [];
    const tally = await retryOwedDependentErasures({
      admin: {
        dueDependentErasures: async () => { throw new Error('rows were passed: nothing is read'); },
        claimDependentErasure: async (...args) => {
          claims.push(args.slice(1));
          if (args[3] === threw.scopeId) throw new Error('tenant object away');
          return args[3] !== lost.scopeId;
        },
        recordDependentErasures: async (_a, _t, _s, outcomes) => void recorded.push(...outcomes),
      },
      actor,
      now: NOW,
      due: [lost, threw, down, up],
      erase: async (owed) => {
        asked.push(owed.subjectId);
        if (owed === down) throw new Error('503: away');
        return { logins: 1, seats: 1 };
      },
    });
    expect(claims).toEqual([lost, threw, down, up].map((r) => [t, r.subjectId, r.scopeId, r.nextAt, dependentErasureClaimUntil(NOW, r.attempts)]));
    expect(asked).toEqual(['down', 'up']);
    // The claimed try records its attempts from the count read, as the claim counted it: once.
    expect(recorded.map((o) => [o.scopeId, o.outcome, o.attempts])).toEqual([[down.scopeId, 'outstanding', 3], [up.scopeId, 'erased', 1]]);
    expect(tally).toEqual({ erased: 1, outstanding: 2 });
  });
});
