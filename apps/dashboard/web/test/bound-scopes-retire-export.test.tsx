import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoundScopesView, Deployment } from '../src/lib/api';
import { BoundScopes } from '../src/views/BoundScopes';
import { buttons, check, type as typeInto } from './wa';

const client = vi.hoisted(() => ({
  getKeptAddressLimit: vi.fn(),
  listBoundScopes: vi.fn(),
  reviewScopeMove: vi.fn(),
  moveScopes: vi.fn(),
  retireScopes: vi.fn(),
}));
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  teamApi: () => client,
}));
const download = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/export-download', () => ({ downloadAppExport: download }));

/** A plugin the dashboard has no app page for is not offered an export; a failed export retires nothing. */
const FROM: Deployment = {
  slug: 'acme/courses', displaySlug: 'courses', name: 'courses', source: 'cli', owned: true,
  versions: [{ id: 'V1', version: '1.0.0', createdAt: '2026-10-01T00:00:00.000Z' } as Deployment['versions'][number]],
  channels: [{ channel: 'prod', versionId: 'V1' }],
};
const VIEW: BoundScopesView = {
  live: 1, archived: 0,
  scopes: [{ id: 'S1', slug: 'hr', name: 'HR', status: 'active', fork: false, movable: true, verticalVersionId: 'V1', createdAt: '2026-10-01T00:00:00.000Z', hostnames: [] }],
};

const dlg = () => [...document.querySelectorAll('wa-dialog')].find((d) => /Retire 1 install/.test(d.getAttribute('label') ?? d.textContent ?? ''))!;

describe('Bound scopes — retiring plugins without an export', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    for (const fn of [...Object.values(client), download]) fn.mockReset();
    client.listBoundScopes.mockResolvedValue(VIEW);
    client.getKeptAddressLimit.mockResolvedValue({ kept: 0, limit: 20, releases: [] });
    client.retireScopes.mockResolvedValue({
      retired: [],
      failure: { scopeId: 'S1', message: 'Two plugins would be deleted with their data.' },
      needsExport: [
        { scopeId: 'P1', name: 'notes-plugin', canExport: false },
        { scopeId: 'P2', name: 'files-plugin', canExport: true },
      ],
    });
    await act(async () => root.render(<BoundScopes teamId="T1" d={FROM} all={[FROM]} expanded onChanged={() => {}} />));
    await act(async () => check([...container.querySelectorAll('wa-checkbox')].find((l) => /^HR/.test(l.textContent ?? ''))!, true));
    await act(async () => buttons(container).find((b) => /^Retire… \(1\)$/.test(b.textContent ?? ''))!.click());
    await act(async () => typeInto(dlg().querySelector('wa-input')!, '1'));
    await act(async () => buttons(dlg()).find((b) => b.textContent?.trim() === 'Retire')!.click());
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const row = (name: string) => [...dlg().querySelectorAll('div')].filter((d) => d.children.length >= 2 && d.textContent?.startsWith(name)).at(-1);

  it('says in the row that a plugin without an app page cannot be exported, and offers Export only for the other', () => {
    expect(row('notes-plugin')?.textContent).toMatch(/no app page in this dashboard, so it cannot be exported from here/);
    expect(buttons(row('notes-plugin')!).some((b) => b.textContent === 'Export')).toBe(false);
    expect(buttons(row('files-plugin')!).some((b) => b.textContent === 'Export')).toBe(true);
  });

  it('says nothing was retired or removed when an export fails', async () => {
    download.mockRejectedValue(new Error('App not found'));
    await act(async () => buttons(row('files-plugin')!).find((b) => b.textContent === 'Export')!.click());
    const text = dlg().textContent ?? '';
    expect(text).toContain('files-plugin could not be exported: it has no app page in this dashboard.');
    expect(text).toContain('This export attempt did not retire or remove anything.');
  });

  it('ignores a failure that arrives after the dialog was closed', async () => {
    let fail: (e: Error) => void = () => {};
    download.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    await act(async () => buttons(row('files-plugin')!).find((b) => b.textContent === 'Export')!.click());
    await act(async () => buttons(dlg()).find((b) => b.textContent?.trim() === 'Cancel')!.click());
    await act(async () => fail(new Error('late')));
    await act(async () => buttons(container).find((b) => /^Retire… \(1\)$/.test(b.textContent ?? ''))!.click());
    await act(async () => typeInto(dlg().querySelector('wa-input')!, '1'));
    await act(async () => buttons(dlg()).find((b) => b.textContent?.trim() === 'Retire')!.click());
    expect(dlg().textContent ?? '').not.toContain('could not be exported');
  });
});

/** #5537: a fork whose copy was refused is offered deletion without one, as a second choice with a phrase and a reason. */
describe('Bound scopes — a fork whose copy was refused', () => {
  it.each([
    ['refused', {}, /could be made, so it was not deleted/],
    ['unanswered', { unanswered: true }, /not known whether it was deleted/],
  ])('offers it only after the copy was %s, says what is known, and sends the phrase and the reason', async (_, extra, says) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    client.retireScopes.mockReset();
    client.listBoundScopes.mockResolvedValue(VIEW);
    client.getKeptAddressLimit.mockResolvedValue({ kept: 0, limit: 20, releases: [] });
    client.retireScopes
      .mockResolvedValueOnce({ retired: [], failure: { scopeId: 'S1', message: 'the delete failed', copyRefused: true, ...extra } })
      .mockResolvedValueOnce({ retired: ['S1'], failure: null });
    await act(async () => root.render(<BoundScopes teamId="T1" d={FROM} all={[FROM]} expanded onChanged={() => {}} />));
    await act(async () => check([...container.querySelectorAll('wa-checkbox')].find((l) => /^HR/.test(l.textContent ?? ''))!, true));
    await act(async () => buttons(container).find((b) => /^Retire… \(1\)$/.test(b.textContent ?? ''))!.click());
    const without = () => buttons(dlg()).find((b) => b.textContent?.trim() === 'Delete without a copy');
    expect(without()).toBeUndefined();
    await act(async () => typeInto(dlg().querySelector('wa-input')!, '1'));
    await act(async () => buttons(dlg()).find((b) => b.textContent?.trim() === 'Retire')!.click());

    expect(dlg().textContent).toContain('the delete failed');
    expect(dlg().textContent).toMatch(says);
    expect(without()!.hasAttribute('disabled')).toBe(true);
    const [, reason, phrase] = [...dlg().querySelectorAll('wa-input')];
    await act(async () => typeInto(reason!, 'too large'));
    await act(async () => typeInto(phrase!, 'delete without a copy'));
    await act(async () => without()!.click());
    expect(client.retireScopes).toHaveBeenLastCalledWith({
      slug: 'acme/courses', scopeIds: ['S1'], confirm: '1',
      withoutCopy: { scopeId: 'S1', acknowledge: 'delete without a copy', reason: 'too large' },
    });
    act(() => root.unmount());
    container.remove();
  });
});
