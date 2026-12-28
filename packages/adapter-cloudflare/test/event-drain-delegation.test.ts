import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost, type EventDrainDelegation } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The Tier-2 drain's reach (#1334), the platform end, against the real directory DO.
 *
 * On the shared control plane `env.SCOPE` is the module-less placeholder namespace, so a
 * drain over it would construct one empty DO per scope and ship nothing. With an
 * `eventDrainDelegation` injected, `readUndrainedEvents` and `markEventsDrained` go to
 * the deployment serving the scope instead — and the audit rows the two verbs write stay
 * on THIS host, whichever branch served them, which is what lets an auditor read
 * "these events left the platform" without knowing where they were stored.
 */
describe('event-drain delegation (#1334)', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());

  const seen: { read: unknown[]; mark: unknown[]; redrain: unknown[] } = { read: [], mark: [], redrain: [] };
  const delegation: EventDrainDelegation = {
    readUndrained: async (a) => {
      seen.read.push(a);
      return [{ id: 'evt-1' }, { id: 'evt-2' }] as never;
    },
    markDrained: async (a) => {
      seen.mark.push(a);
      return a.eventIds.length;
    },
    // The far end answers how many it reopened; 3 then 0, so the test can tell a receipt
    // written for real work from one written for a no-op re-run. A COUNTING call (#1545)
    // answers the window's size and changes nothing, so it is deliberately outside that
    // ledger — 42 is recognisable, and no reopen can produce it.
    redrain: async (a) => {
      seen.redrain.push(a);
      if (a.countOnly) return 42;
      const reopens = seen.redrain.filter((c) => !(c as { countOnly?: boolean }).countOnly);
      return reopens.length === 1 ? 3 : 0;
    },
    // No `prune` (#1334): a delegation written before the verb, which reads as "cannot prune".
  };
  const hostFor = () =>
    new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, eventDrainDelegation: delegation });

  beforeAll(async () => {
    const host = hostFor();
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
  });

  it('reads a delegation without `prune` as a deployment that cannot prune (#1334)', async () => {
    await expect(
      hostFor().admin.pruneDrainedEvents!(staff, t, s, { drainedBefore: '2026-01-01T00:00:00.000Z', limit: 10 }),
    ).resolves.toBeNull();
  });

  it('reads through the delegation, naming the vertical, with the limit bounded', async () => {
    const events = await hostFor().admin.readUndrainedEvents(staff, t, s, 5000);
    expect(events.map((e) => e.id)).toEqual(['evt-1', 'evt-2']);
    expect(seen.read).toEqual([{ tenantId: t, scopeId: s, vertical: 'docs', limit: 1000 }]);
  });

  it('stamps through the delegation, carrying the instant it recorded', async () => {
    const drained = await hostFor().admin.markEventsDrained(staff, t, s, ['evt-1', 'evt-2']);
    expect(drained).toBe(2);
    expect(seen.mark).toHaveLength(1);
    const call = seen.mark[0] as { tenantId: string; scopeId: string; vertical: string; eventIds: string[]; drainedAt: string };
    expect(call).toMatchObject({ tenantId: t, scopeId: s, vertical: 'docs', eventIds: ['evt-1', 'evt-2'] });
    // The receipt names the same instant the far end was told to stamp.
    const receipts = await hostFor().admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'drainEvents' });
    expect(receipts).toHaveLength(1);
    expect((receipts[0]!.after as { drainedAt: string }).drainedAt).toBe(call.drainedAt);
  });

  it('reopens through the delegation, recording the intent before the outcome', async () => {
    // Clearing stamps in the placeholder namespace would report success while reopening
    // nothing — the same false "the fleet has no events" the read delegation removes.
    const drainedBefore = '2026-09-16T00:00:00.000Z';
    await expect(hostFor().admin.redrainEvents(staff, t, s, { drainedBefore })).resolves.toBe(3);
    expect(seen.redrain).toEqual([{ tenantId: t, scopeId: s, vertical: 'docs', drainedBefore }]);
    // A re-run over a window already reopened changes nothing.
    await expect(hostFor().admin.redrainEvents(staff, t, s, { drainedBefore })).resolves.toBe(0);

    const receipts = await hostFor().admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'redrainEvents' });
    const intents = receipts.filter((r) => (r.after as { intent?: string }).intent === 'redrain');
    const outcomes = receipts.filter((r) => (r.after as { intent?: string }).intent !== 'redrain');
    // Two calls, each on the record BEFORE it reopened anything: the mutation commits in the
    // far end and the row is a separate write here, so a failure between them would leave a
    // reopen no receipt could be written for — the retry finds the stamps clear, returns 0
    // and records nothing. The intent row is the half that cannot be lost that way.
    expect(intents).toHaveLength(2);
    expect(intents[0]!.after).toEqual({ intent: 'redrain', drainedBefore, delegated: true });
    // …and only the call that actually moved rows records an outcome, so the re-run over an
    // exhausted window still claims nothing.
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.after).toEqual({ redrained: 3, drainedBefore });
  });

  it('counts through the delegation too, carrying the flag and writing no receipt (#1545)', async () => {
    // The flag has to cross this seam like the instant does. A far end that never hears it
    // reopens the window and answers with a number shaped exactly like the count that was
    // asked for — a dry run that moved a tenant's rows and said it had not.
    const drainedBefore = '2026-09-16T00:00:00.000Z';
    const before = await hostFor().admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'redrainEvents' });
    await expect(
      hostFor().admin.redrainEvents(staff, t, s, { drainedBefore, countOnly: true }),
    ).resolves.toBe(42);
    expect(seen.redrain.at(-1)).toEqual({ tenantId: t, scopeId: s, vertical: 'docs', drainedBefore, countOnly: true });
    // No intent row and no outcome row: a count egresses nothing, so there is nothing for
    // K-24 to record, and a row saying a redrain was intended here would not be true.
    const after = await hostFor().admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'redrainEvents' });
    expect(after).toHaveLength(before.length);
  });

  it('refuses a redrain with no instant, rather than reopening everything', async () => {
    // The instant IS the guard: without it, rows already shipped to the rebuilt table
    // would be reopened and land there twice.
    await expect(hostFor().admin.redrainEvents(staff, t, s, {} as never)).rejects.toThrow();
    await expect(hostFor().admin.redrainEvents(staff, t, s, { drainedBefore: 'yesterday' })).rejects.toThrow();
  });

  it('leaves the access row on this host, so the branch is invisible to an auditor', async () => {
    const rows = await hostFor().admin.accessLog(staff, { tenantId: t, method: 'readUndrainedEvents' });
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  it('refuses a reaped scope before reaching for the delegation, like the co-located branch', async () => {
    const gone = scopeId.parse(ulid());
    const host = hostFor();
    await host.provisionScope(staff, { tenantId: t, scopeId: gone, vertical: 'docs' });
    await host.admin.activateScope(staff, t, gone);
    await host.admin.archiveScope(staff, t, gone);
    await host.admin.reapScope(staff, t, gone, { force: true });
    const before = seen.read.length;
    await expect(hostFor().admin.readUndrainedEvents(staff, t, gone, 10)).rejects.toThrow(/reaped/);
    expect(seen.read).toHaveLength(before);
  });
});

/**
 * #3540 (c): what a scope's alarm deleted under the pass's hand-over comes back on the answer of the next visit,
 * and the host records it as its own row, beside the pass's, so the log says who deleted, how many, and up to when.
 */
describe('a prune visit that answers what the scope alarm deleted (#3540 c)', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const through = '2026-09-01T00:00:00.000Z';
  const at = '2026-09-17T03:00:00.000Z';
  let answer: number | { pruned: number; alarmPruned?: { count: number; through: string; at: string; upTo: number } } = 0;
  const acknowledged: number[] = [];
  let ackFails = false;
  const hostFor = () =>
    new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      eventDrainDelegation: {
        readUndrained: async () => [],
        markDrained: async () => 0,
        redrain: async () => 0,
        prune: async () => answer as never,
        acknowledgePruneReport: async (a) => {
          if (ackFails) throw new Error('lost');
          acknowledged.push(a.upTo);
        },
      },
    });
  const rows = async () =>
    (await hostFor().admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'pruneEvents' })).map((r) => r.after);

  beforeAll(async () => {
    const host = hostFor();
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
  });

  it('writes one row for a plain count, two when the alarm also deleted, and only the alarm\'s when the visit deleted nothing', async () => {
    const input = { drainedBefore: '2026-09-10T00:00:00.000Z', limit: 10 };
    answer = 4;
    await expect(hostFor().admin.pruneDrainedEvents!(staff, t, s, input)).resolves.toBe(4);
    expect(await rows()).toEqual([{ pruned: 4, drainedBefore: input.drainedBefore }]);

    answer = { pruned: 2, alarmPruned: { count: 7, through, at, upTo: 7 } };
    await expect(hostFor().admin.pruneDrainedEvents!(staff, t, s, input)).resolves.toBe(2);
    answer = { pruned: 0, alarmPruned: { count: 5, through, at, upTo: 12 } };
    await expect(hostFor().admin.pruneDrainedEvents!(staff, t, s, input)).resolves.toBe(0);

    const all = await rows();
    expect(all).toHaveLength(1 + 2 + 1);
    expect(all).toEqual(
      expect.arrayContaining([
        { pruned: 2, drainedBefore: input.drainedBefore },
        { pruned: 7, drainedBefore: through, by: 'scope-alarm', at, upTo: 7 },
        { pruned: 5, drainedBefore: through, by: 'scope-alarm', at, upTo: 12 },
      ]),
    );
    // Acknowledged once per report, after its row, naming what it saw; a plain count acknowledges nothing.
    expect(acknowledged).toEqual([7, 12]);
  });

  it('writes the row once when the acknowledgement is lost and the report answered again, and acknowledges again', async () => {
    const input = { drainedBefore: '2026-09-10T00:00:00.000Z', limit: 10 };
    const before = (await rows()).length;
    const acked = acknowledged.length;
    ackFails = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = { pruned: 0, alarmPruned: { count: 3, through, at, upTo: 15 } };
    await expect(hostFor().admin.pruneDrainedEvents!(staff, t, s, input)).resolves.toBe(0);
    ackFails = false;
    // The scope kept it, so the next visit answers the same report: no second row, the acknowledgement sent again.
    await expect(hostFor().admin.pruneDrainedEvents!(staff, t, s, input)).resolves.toBe(0);
    expect((await rows()).slice(before)).toEqual([{ pruned: 3, drainedBefore: through, by: 'scope-alarm', at, upTo: 15 }]);
    expect(acknowledged.slice(acked)).toEqual([15]);
    // A grown report is a new one: its row counts only what was not acknowledged.
    answer = { pruned: 0, alarmPruned: { count: 2, through, at: '2026-09-18T03:00:00.000Z', upTo: 17 } };
    await hostFor().admin.pruneDrainedEvents!(staff, t, s, input);
    expect((await rows()).slice(before)).toHaveLength(2);
    vi.restoreAllMocks();
  });

  it("records every report whose total went back, as a rewind or a move leaves it: a repeat is readable, a loss is not", async () => {
    const input = { drainedBefore: '2026-09-10T00:00:00.000Z', limit: 10 };
    const before = (await rows()).length;
    const stamp = (n: number) => `2026-10-0${n}T03:00:00.000Z`;
    answer = { pruned: 0, alarmPruned: { count: 10, through, at: stamp(1), upTo: 10 } };
    await hostFor().admin.pruneDrainedEvents!(staff, t, s, input);
    // The scope's storage was rewound: its total is lower than one already recorded. Its deletes are still deletes.
    answer = { pruned: 0, alarmPruned: { count: 3, through, at: stamp(2), upTo: 7 } };
    await hostFor().admin.pruneDrainedEvents!(staff, t, s, input);
    answer = { pruned: 0, alarmPruned: { count: 8, through, at: stamp(3), upTo: 15 } };
    await hostFor().admin.pruneDrainedEvents!(staff, t, s, input);
    expect((await rows()).slice(before).map((r) => (r as { pruned: number }).pruned)).toEqual([10, 3, 8]);
  });
});
