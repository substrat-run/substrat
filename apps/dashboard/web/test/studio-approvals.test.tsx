import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StudioApprovals } from '../src/components/StudioApprovals';

const api = vi.hoisted(() => ({ listStudioApprovals: vi.fn(), approveStudioPlugin: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/api')>(),
  teamApi: () => api,
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  api.listStudioApprovals.mockReset();
  api.approveStudioPlugin.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = () => act(async () => { root.render(<StudioApprovals teamId="team-a" />); });

it('draws nothing when no plugin waits', async () => {
  api.listStudioApprovals.mockResolvedValue([]);
  await render();
  expect(container.textContent).toBe('');
});

it('approves exactly the entitlements it showed, then says what happens next', async () => {
  api.listStudioApprovals.mockResolvedValueOnce([{ slug: 'acme/stickers', name: 'Stickers', entitlements: ['labels', 'stickers'] }]).mockResolvedValue([]);
  api.approveStudioPlugin.mockResolvedValue({ approved: ['labels', 'stickers'] });
  await render();
  expect(container.textContent).toContain('adds labelsstickers');
  const button = [...container.querySelectorAll<HTMLElement>('wa-button, button')].find((b) => b.textContent?.includes('Allow Stickers'))!;
  await act(async () => { button.click(); });
  expect(api.approveStudioPlugin).toHaveBeenCalledWith({ vertical: 'acme/stickers', entitlements: ['labels', 'stickers'] });
  expect(container.textContent).not.toContain('Waiting for your approval');
  expect(container.textContent).toContain('Stickers is allowed');
});
