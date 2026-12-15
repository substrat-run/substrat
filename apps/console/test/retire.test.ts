import { describe, expect, it } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { retireScope } from '../src/lib/retire';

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
});
