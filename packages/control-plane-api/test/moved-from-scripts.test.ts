import { expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { MOVED_FROM_NAMES_PER_READ, movedFromHolds } from '../src/moved-from-scripts.js';

it('asks for at most twenty names a read, keeps every name of a read that fails, and leaves out a scope about to be reaped', async () => {
  const refs = Array.from({ length: MOVED_FROM_NAMES_PER_READ * 2 + 1 }, (_, i) => `script-${i}`);
  const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  const scriptHolds = vi.fn(async (_actor: unknown, input: { refs: readonly string[] }) => {
    if (input.refs.includes('script-20')) throw new Error('page full');
    return {
      copies: input.refs.filter((r) => r === 'script-3' || r === 'script-40').map((scriptRef) => ({ ...at, scriptRef, state: 'done' as const })),
      scopes: [{ id: at.scopeId, tenantId: at.tenantId, status: 'active', servingRef: 'elsewhere', vertical: 'other' }],
      environmentRefs: [],
    };
  });
  const admin = { scriptHolds } as unknown as Pick<HostAdmin, 'scriptHolds'>;
  const actor = platformActorId.parse(ulid());
  const held = await movedFromHolds(admin, actor, 'ledger', refs);
  expect(scriptHolds.mock.calls.map(([, input]) => input.refs.length)).toEqual([20, 20, 1]);
  expect([...held.keys()]).toEqual(['script-3', ...refs.slice(20, 40), 'script-40']);
  expect([held.get('script-3'), held.get('script-20')]).toEqual([`the scope ${at.scopeId} (active) was moved from it`, expect.stringContaining('page full')]);
  expect([...(await movedFromHolds(admin, actor, 'ledger', refs, at.scopeId)).keys()]).toEqual(refs.slice(20, 40));
});
