import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import type { RetirePlan } from '@substrat-run/control-plane-api/browser';
import { answerPlanRead, archiveAsConfirmed, type ArchiveAsk } from '../src/lib/retire';
import { ArchiveDialog } from '../src/patterns/ArchiveDialog';

const dialog = vi.hoisted(() => ({ props: {} as { onConfirm?: () => void } }));
vi.mock('../src/components', async (real) => ({
  ...(await real<typeof import('../src/components')>()),
  Dialog: (props: { onConfirm?: () => void; children?: React.ReactNode }) => {
    dialog.props = props;
    return <>{props.children}</>;
  },
}));

const scope = { id: 'a', tenantId: 't', slug: 'parent', forkedFrom: null, expiresAt: null } as Scope;
const member = (scopeId: string, status: string) => ({ scopeId, status }) as RetirePlan['family'][number];
const plan = {
  plan: 'seen',
  family: [member('a', 'active'), member('b', 'active'), member('c', 'archived')],
  hostnames: [
    { scopeId: 'a', hostname: 'own.example.com' },
    { scopeId: 'b', hostname: 'child.example.com' },
    { scopeId: 'c', hostname: 'dark-already.example.com' },
  ],
} as unknown as RetirePlan;

function shown(ask: ArchiveAsk, onConfirm: (p: RetirePlan) => void = () => {}) {
  return renderToStaticMarkup(
    <ArchiveDialog ask={ask} scope={scope} handle="parent" hostnames={[]} retention={null} onConfirm={onConfirm} onCancel={() => {}} />,
  );
}

it('names what the plan takes offline, and confirms that plan and nothing before it is read', () => {
  shown({ plan: null, changes: [] });
  expect(dialog.props.onConfirm).toBeUndefined();
  expect(shown({ plan: null, changes: [] })).toContain('No copy is taken now: the data stays in the scope.');
  const onConfirm = vi.fn();
  const html = shown({ plan, changes: [] }, onConfirm);
  expect(html).toContain('own.example.com');
  expect(html).toContain('child.example.com');
  expect(html).not.toContain('dark-already.example.com');
  expect(html).toContain('1 child scope is archived with it');
  dialog.props.onConfirm!();
  expect(onConfirm).toHaveBeenCalledWith(plan);
});

it('gives a plan read only to the opening that asked for it (the archive and reap dialogs)', () => {
  const cancelled: ArchiveAsk = { plan: null, changes: [] };
  const open: ArchiveAsk = { plan: null, changes: [] };
  expect(answerPlanRead(cancelled, plan)(open)).toBe(open);
  expect(answerPlanRead(cancelled, null)(open)).toBe(open);
  expect(answerPlanRead(cancelled, plan)(null)).toBeNull();
  expect(answerPlanRead(open, plan)(open)).toEqual({ plan, changes: [] });
  expect(answerPlanRead(open, null)(open)).toBeNull();
});

it('sends the plan with the archive, and answers a moved one to be confirmed again (#5537)', async () => {
  const moved = { plan: { ...plan, plan: 'now' }, changes: ['late.example.com was bound to a'] };
  const archiveScope = vi.fn()
    .mockRejectedValueOnce(Object.assign(new Error('refused'), { body: JSON.stringify({ reason: 'plan_changed', ...moved }) }))
    .mockRejectedValueOnce(Object.assign(new Error('another app is bound to this one'), { body: '{"reason":"other"}' }))
    .mockResolvedValue({ releasedAddresses: ['older.example.com'] });
  const keptAddresses = vi.fn().mockResolvedValue({ kept: 20, limit: 20, releases: ['oldest.example.com'] });
  const api = { archiveScope, keptAddresses };
  const again = (await archiveAsConfirmed(api, scope, plan)) as { moved: ArchiveAsk };
  expect(archiveScope).toHaveBeenCalledWith('t', 'a', { plan });
  expect(again).toEqual({ moved: { ...moved, releases: ['oldest.example.com'] } });
  expect(shown(again.moved)).toContain('late.example.com was bound to a');
  // #5796: named before the confirm; the archive's own answer says what went.
  expect(shown(again.moved)).toContain('oldest.example.com');
  await expect(archiveAsConfirmed(api, scope, moved.plan)).rejects.toThrow('another app is bound');
  await expect(archiveAsConfirmed(api, scope, moved.plan)).resolves.toEqual({ released: ['older.example.com'] });
});
