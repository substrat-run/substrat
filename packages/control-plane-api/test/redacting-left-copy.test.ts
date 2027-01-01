import { describe, expect, it, vi } from 'vitest';
import type { ScopeScriptCopy } from '@substrat-run/kernel';
import { redactingLeftCopy } from '../src/scope-copy-cleanup.js';

/** The store a move left, as its script answers for it: which move left it, and its revision. */
type Store = { left: string | null; revision: number };

/** An erasure's redaction there. `meanwhile` is what else happens to the store before it is read again. */
const erased = async (redactionWrites: boolean, meanwhile: (store: Store) => void, seal: 'answers' | 'predates' = 'answers') => {
  const store: Store = { left: 'move-1', revision: 7 };
  const settle = vi.fn(async (..._args: unknown[]) => true);
  const copy = { tenantId: 't', scopeId: 's', scriptRef: 'a', moveId: 'move-1', role: 'source', state: 'eligible', loadStamp: 'l', revision: '7' };
  const holder = {
    loadMarker: async () => ({ loadStamp: 'l', revision: String(store.revision) }),
    moveSeal: async () => (seal === 'predates' ? 'unfenced' as const : { refused: 'changed' as const, ...(store.left ? { left: store.left } : {}) }),
  };
  await redactingLeftCopy({ admin: { settleScopeScriptCopy: settle } as never, actor: 'staff' as never }, [copy as unknown as ScopeScriptCopy], 'a', holder, async () => {
    if (redactionWrites) store.revision += 1;
    meanwhile(store);
  });
  return settle.mock.calls.map((call) => call.at(-1));
};
const written = (store: Store) => { store.revision += 1; };

describe('what an erasure says of the copy a move left', () => {
  it('is what the copy holds now, where the store stood shut throughout', async () => {
    expect(await erased(true, () => {})).toEqual([{ loadStamp: 'l', revision: '8' }]);
  });

  it.each<[string, () => Promise<unknown[]>]>([
    ['a store opened and written to, while the redaction found nothing', () => erased(false, (s) => { s.left = null; written(s); })],
    ['a store opened, written to and left by a later move', () => erased(false, (s) => { s.left = 'move-2'; written(s); })],
    ['a script that cannot say whether its store is shut', () => erased(false, written, 'predates')],
    ['a store that took a second write', () => erased(true, written)],
  ])('is nothing for %s, so the copy is kept', async (_name, run) => {
    expect(await run()).toEqual([]);
  });
});
