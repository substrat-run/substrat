import { describe, expect, it } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { ControlPlaneError, type RetirePlan } from '@substrat-run/control-plane-api/browser';
import { bulkRetireApart, mayDeleteWithoutCopy, releasedWords, retireOutcomeOf, retireOutcomeWords, retireScope, type RetireOutcome } from '../src/lib/retire';
import { afterWrite } from '../src/lib/write-cycle';

/** #4696: every console retirement is held to the plan the person confirmed. */
describe('retireScope', () => {
  const planOf = (plan: string, names: string[] = []): RetirePlan =>
    ({ plan, family: [], hostnames: names.map((hostname) => ({ scopeId: 'S', hostname })) }) as unknown as RetirePlan;
  const primary = { id: 'S', tenantId: 'T', forkedFrom: null } as unknown as Scope;
  const fork = { ...primary, forkedFrom: 'P' } as unknown as Scope;

  function plane(o: { archiveAnswer?: object; refuseArchive?: boolean } = {}) {
    const calls: unknown[] = [];
    const p = {
      archiveScope: async (_t: string, _s: string, opts?: unknown) => {
        calls.push(['archive', opts]);
        if (o.refuseArchive) throw new Error('install_bound');
        return o.archiveAnswer ?? { plan: planOf('p2') };
      },
      unbindHostname: async (h: string) => void calls.push(['unbind', h]),
      reapScope: async (_t: string, _s: string, opts?: unknown) => void calls.push(['reap', opts]),
      deleteScopeAfterCopy: async (_t: string, _s: string, opts?: unknown) => void calls.push(['delete', opts]),
    } as unknown as Parameters<typeof retireScope>[0];
    return { p, calls };
  }

  it('a primary is archived with its copy and the plan, then reaped under the plan the archive left; the reap releases the names', async () => {
    const { p, calls } = plane();
    await retireScope(p, primary, { archived: false, plan: planOf('p1', ['a']) });
    expect(calls).toEqual([
      ['archive', { backup: true, plan: planOf('p1', ['a']) }],
      ['reap', { backup: true, plan: planOf('p2'), releaseNames: true }],
    ]);
    const archived = plane();
    await retireScope(archived.p, primary, { archived: true, plan: planOf('p1', ['a']) });
    expect(archived.calls).toEqual([['reap', { backup: true, plan: planOf('p1', ['a']), releaseNames: true }]]);
  });

  it('says which kept addresses the archive released, also when the reap then fails (#5796)', async () => {
    const { p } = plane({ archiveAnswer: { plan: planOf('p2'), releasedAddresses: ['old.example.com'] } });
    p.reapScope = async () => { throw new Error('no copy'); };
    const released: string[] = [];
    await expect(retireScope(p, primary, { archived: false, plan: planOf('p1'), onReleased: (names) => released.push(...names) })).rejects.toThrow('no copy');
    expect(releasedWords(released)).toContain('old.example.com');
    expect(releasedWords([])).toBe('');
  });

  it('a refused archive, or one answering no plan, releases nothing and reaps nothing', async () => {
    const refused = plane({ refuseArchive: true });
    await expect(retireScope(refused.p, primary, { archived: false, plan: planOf('p1') })).rejects.toThrow('install_bound');
    expect(refused.calls).toHaveLength(1);
    const silent = plane({ archiveAnswer: {} });
    await expect(retireScope(silent.p, primary, { archived: false, plan: planOf('p1') })).rejects.toThrow(/did not answer the plan/);
    expect(silent.calls).toHaveLength(1);
  });

  it('a fork is deleted in one call, on the route that copies it, under the plan; the console releases no name itself', async () => {
    const { p, calls } = plane();
    await retireScope(p, fork, { archived: false, plan: planOf('p1', ['a']) });
    expect(calls).toEqual([['delete', { plan: planOf('p1', ['a']) }]]);
  });

  it('deleting without a copy is offered only for a fork whose copy was refused', () => {
    const refused = new ControlPlaneError(409, 'x', undefined, { body: { status: 409, copyRefused: true } });
    const moved = new ControlPlaneError(409, 'x', undefined, { body: { status: 409, reason: 'plan_changed' } });
    expect(mayDeleteWithoutCopy(fork, refused)).toBe('refused');
    expect(mayDeleteWithoutCopy(fork, new ControlPlaneError(0, 'x'))).toBe('unanswered');
    expect(mayDeleteWithoutCopy(primary, refused)).toBeNull();
    expect(mayDeleteWithoutCopy(fork, moved)).toBeNull();
  });

  it('a fork deleted without a copy, after a refused one, asks for none and carries the reason', async () => {
    const { p, calls } = plane();
    await retireScope(p, fork, { archived: false, plan: planOf('p1'), withoutCopy: { reason: 'too large' } });
    expect(calls).toEqual([['delete', { withoutCopy: { reason: 'too large' }, plan: planOf('p1') }]]);
  });

  it('a retire that failed after its archive is retried from the scopes read again, so it is not archived twice', async () => {
    const calls: string[] = [];
    let status = 'active';
    let reapDown = true;
    const p = {
      archiveScope: async () => {
        calls.push('archive');
        if (status !== 'active') throw new Error('illegal scope transition');
        status = 'archived';
        return { plan: planOf('p2') };
      },
      unbindHostname: async () => undefined,
      reapScope: async () => {
        calls.push('reap');
        if (reapDown) throw new Error('503');
      },
      deleteScopeAfterCopy: async () => undefined,
      retirePlan: async () => planOf('p2'),
    } as unknown as Parameters<typeof retireScope>[0];
    let shown = { id: 'S', tenantId: 'T', forkedFrom: null, status };
    const reread = async () => void (shown = { ...shown, status });
    const retire = () => afterWrite(() => retireScope(p, shown as unknown as Scope, { archived: shown.status === 'archived', plan: planOf('p1') }), reread);
    expect(await retire()).toMatchObject({ ok: false, error: expect.objectContaining({ message: '503' }) });
    reapDown = false;
    expect(await retire()).toMatchObject({ ok: true });
    expect(calls).toEqual(['archive', 'reap', 'reap']);
  });
});

/** #5537: storage the plane could not reach or wipe, and an answer it did not confirm, are never a plain success. */
describe('what a retirement left', () => {
  const planOf = (plan: string): RetirePlan => ({ plan, family: [], hostnames: [] }) as unknown as RetirePlan;

  it('reads the reap and the fork delete answers: done, stranded storage, or not confirmed', () => {
    const cases: [unknown, 'reaped' | 'deleted', RetireOutcome][] = [
      [{ status: 'reaped' }, 'reaped', 'done'],
      [{ status: 'reaped', storageStranded: true }, 'reaped', 'stranded'],
      [{ status: 'archived' }, 'reaped', 'unconfirmed'],
      [undefined, 'reaped', 'unconfirmed'],
      [{ deleted: 'S' }, 'deleted', 'done'],
      [{ deleted: 'S', storageStranded: true }, 'deleted', 'stranded'],
      [{ deleted: 'X' }, 'deleted', 'unconfirmed'],
    ];
    for (const [answer, expect_, outcome] of cases) expect(retireOutcomeOf(answer, 'S', expect_), JSON.stringify(answer)).toBe(outcome);
    expect(retireOutcomeWords('done', 's')).toBeNull();
    expect(retireOutcomeWords('stranded', 's')).toMatchObject({ title: 'Retired, storage stranded', detail: expect.stringContaining('Failures, scope.reap · storage-stranded') });
    expect(retireOutcomeWords('unconfirmed', 's')).toMatchObject({ title: 'Retirement not confirmed' });
  });

  it('retireScope answers what the reap left, and a bulk run names failures, stranded and unconfirmed apart', async () => {
    const p = {
      archiveScope: async () => ({ plan: planOf('p2') }),
      unbindHostname: async () => undefined,
      reapScope: async () => ({ status: 'reaped', storageStranded: true }),
      deleteScopeAfterCopy: async () => ({ deleted: 'S' }),
      retirePlan: async () => planOf('p1'),
    } as unknown as Parameters<typeof retireScope>[0];
    const primary = { id: 'S', tenantId: 'T', forkedFrom: null } as unknown as Scope;
    expect(await retireScope(p, primary, { archived: true, plan: planOf('p1') })).toBe('stranded');
    expect(await retireScope(p, { ...primary, forkedFrom: 'P' } as unknown as Scope, { archived: false, plan: planOf('p1') })).toBe('done');
    expect(bulkRetireApart({ failed: 0, stranded: 0, unconfirmed: 0 })).toBeNull();
    expect(bulkRetireApart({ failed: 1, stranded: 2, unconfirmed: 1 })).toBe(
      '1 failed · 2 retired with storage stranded (see Failures, scope.reap · storage-stranded) · 1 not confirmed (reload and check)',
    );
    expect(bulkRetireApart({ failed: 0, stranded: 0, unconfirmed: 0, uncopied: 1 })).toBe(
      '1 snapshot fork kept, no copy could be made (retire each on its own to see why and choose)',
    );
  });
});
