import { describe, expect, it } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { retireScope } from '../src/lib/retire';
import { afterWrite } from '../src/lib/write-cycle';

describe('retireScope', () => {
  const run = async (scope: { forkedFrom: string | null }, archived: boolean, refuseArchive = false) => {
    const calls: string[] = [];
    const plane = {
      archiveScope: async () => {
        calls.push('archive');
        if (refuseArchive) throw new Error('install_bound');
      },
      unbindHostname: async (h: string) => void calls.push(`unbind ${h}`),
      reapScope: async () => void calls.push('reap'),
      deleteScope: async () => void calls.push('delete'),
    } as unknown as Parameters<typeof retireScope>[0];
    const done = retireScope(plane, { id: 'S', tenantId: 'T', ...scope } as unknown as Scope, { archived, hostnames: ['a', 'b'] });
    await (refuseArchive ? expect(done).rejects.toThrow('install_bound') : done);
    return calls;
  };

  it('archives before it releases a name, so a refused archive takes nothing offline', async () => {
    expect(await run({ forkedFrom: null }, false)).toEqual(['archive', 'unbind a', 'unbind b', 'reap']);
    expect(await run({ forkedFrom: null }, false, true)).toEqual(['archive']);
    expect(await run({ forkedFrom: null }, true)).toEqual(['unbind a', 'unbind b', 'reap']);
    expect(await run({ forkedFrom: 'P' }, false)).toEqual(['unbind a', 'unbind b', 'delete']);
  });

  it('asks for the copy with the archive, so the copy is taken while the app still serves', async () => {
    const asked: unknown[] = [];
    const plane = {
      archiveScope: async (_t: string, _s: string, opts?: unknown) => void asked.push(opts),
      unbindHostname: async () => undefined,
      reapScope: async () => undefined,
      deleteScope: async () => undefined,
    } as unknown as Parameters<typeof retireScope>[0];
    await retireScope(plane, { id: 'S', tenantId: 'T', forkedFrom: null } as unknown as Scope, { archived: false, hostnames: [] });
    expect(asked).toEqual([{ backup: true }]);
  });

  it('a retire that failed after its archive is retried from the scopes read again, so it is not archived twice', async () => {
    const calls: string[] = [];
    let status = 'active';
    let releaseDown = true;
    const plane = {
      archiveScope: async () => {
        calls.push('archive');
        if (status !== 'active') throw new Error('illegal scope transition');
        status = 'archived';
      },
      unbindHostname: async () => {
        calls.push('unbind');
        if (releaseDown) throw new Error('503');
      },
      reapScope: async () => void calls.push('reap'),
      deleteScope: async () => undefined,
    } as unknown as Parameters<typeof retireScope>[0];
    // What the page shows, read again after each write as the view's cycle does.
    let shown = { id: 'S', tenantId: 'T', forkedFrom: null, status };
    const reread = async () => void (shown = { ...shown, status });
    const retire = () => afterWrite(() => retireScope(plane, shown as unknown as Scope, { archived: shown.status === 'archived', hostnames: ['a'] }), reread);

    expect(await retire()).toMatchObject({ ok: false, error: expect.objectContaining({ message: '503' }) });
    releaseDown = false;
    expect(await retire()).toMatchObject({ ok: true });
    expect(calls).toEqual(['archive', 'unbind', 'unbind', 'reap']);
  });
});
