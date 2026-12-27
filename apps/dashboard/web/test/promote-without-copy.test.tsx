import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PromoteDialog } from '../src/components/PromoteDialog';
import { button, check, disabled } from './wa';

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('a release whose safety copy failed says why, and goes on only with its own box ticked (K-79)', async () => {
  const onAnswer = vi.fn();
  const summary = 'nothing was changed: the safety copy of install s1 could not be taken (reference r1)';
  await act(async () =>
    root.render(
      <PromoteDialog
        slug="acme/helpdesk"
        servingLabel="0.2.0"
        incomingLabel="0.3.0"
        checkpoint={{ permission: null, migration: null, copyFailed: { summary }, acknowledged: { migrationChange: true } }}
        onAnswer={onAnswer}
      />,
    ),
  );
  expect(document.body.textContent).toContain(summary);
  expect(disabled(button('Promote')!)).toBe(true);
  await act(async () => check(document.querySelector('wa-checkbox')!, true));
  expect(disabled(button('Promote')!)).toBe(false);
  await act(async () => button('Promote')!.click());
  expect(onAnswer).toHaveBeenCalledWith({ withoutCopy: true });
});

it('shows the accepted copy waiver when a later prompt asks about an export break', async () => {
  const onAnswer = vi.fn();
  await act(async () =>
    root.render(
      <PromoteDialog
        slug="acme/helpdesk"
        servingLabel="0.2.0"
        incomingLabel="0.3.0"
        checkpoint={{
          permission: null,
          migration: null,
          copyFailed: { summary: 'The safety copy failed.' },
          acknowledged: { withoutCopy: true },
          exportBreak: { kind: 'server-reported', summary: 'An installed app imports a dropped event.' },
        }}
        onAnswer={onAnswer}
      />,
    ),
  );
  expect(document.body.textContent).toContain('You agreed to release without a copy.');
  expect(document.querySelectorAll('wa-checkbox')).toHaveLength(1);
  expect(disabled(button('Promote')!)).toBe(true);
  await act(async () => check(document.querySelector('wa-checkbox')!, true));
  await act(async () => button('Promote')!.click());
  expect(onAnswer).toHaveBeenCalledWith({ exportBreak: true });
});

it('a release that would skip copies lists every install, and its box acknowledges exactly those (K-79, amended)', async () => {
  const onAnswer = vi.fn();
  const installs = [
    { scopeId: 's1', reason: 'its script serves a copy that holds none of its data' },
    { scopeId: 's2', reason: 'its script serves a copy that holds none of its data' },
  ];
  await act(async () =>
    root.render(
      <PromoteDialog
        slug="acme/helpdesk"
        servingLabel="0.2.0"
        incomingLabel="0.3.0"
        checkpoint={{ permission: null, migration: null, copySkipped: { summary: 'No safety copy can be taken.', installs }, acknowledged: { migrationChange: true } }}
        onAnswer={onAnswer}
      />,
    ),
  );
  for (const { scopeId } of installs) expect(document.body.textContent).toContain(scopeId);
  expect(disabled(button('Promote')!)).toBe(true);
  await act(async () => check(document.querySelector('wa-checkbox')!, true));
  await act(async () => button('Promote')!.click());
  expect(onAnswer).toHaveBeenCalledWith({ copySkipped: ['s1', 's2'] });
});
