import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestOk } from '@substrat-run/ui/wa';
import type { CatalogEntry, InstallReview } from '../src/lib/api';
import { CreateApp } from '../src/views/CreateApp';
import { button } from './wa';

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry =>
  ({ slug: 'notes', name: 'Notes', listed: true, owned: false, installable: true, envSpec: [], provides: [], requires: [], ...over });

const review: InstallReview = {
  versionId: 'v1', version: '1.4.0', major: 1, digest: 'd',
  permissionsMd: [
    '## 1. Registry — keys', '', '| Key | Description | Declared by |', '| --- | --- | --- |', '| `note:read` | Read a note \\| a list | `notes` |', '',
    '## 2. Roles — as defined', '', '| Role | Permissions |', '| --- | --- |', '| `member` | `note:read` |', '',
    '## 3. Coverage — who', '', '| Key | Held by |', '| --- | --- |', '| `note:read` | `member` |', '',
    '## 4. Entity-narrowed grant shapes', '', '| Entity type | Permissions granted per entity |', '| --- | --- |', '| `note` | `note:read` |', '',
  ].join('\n'),
  registry: [], ownerGrants: [{ key: 'note:read', description: 'Read a note' }], outbound: ['files.example.com'], publicReadMaxBytes: null,
  connectors: [{ name: 'Calendar', description: 'Your bookings.', asks: ['Address'], readable: ['Address'], typedHost: true, detail: 'Calendar (acme.calendar)' }],
  apps: [{ app: 'todo', people: true }], dependencies: [], contracts: [], migrations: 2, unreadable: [],
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const configure = async (catalog: CatalogEntry, loadInstallReview: (slug: string) => Promise<InstallReview | null>) => {
  const onCreate = vi.fn(async () => {});
  await act(async () => {
    root.render(<CreateApp catalog={requestOk([catalog])} authServers={[]} onCancel={() => {}} onCreate={onCreate} loadInstallReview={loadInstallReview} />);
  });
  await act(async () => button('Install')!.click());
  return onCreate;
};

it('shows what somebody else’s app asks for before it is created, and asks for no consent (#3614)', async () => {
  const load = vi.fn(async () => review);
  const onCreate = await configure(entry(), load);
  expect(load).toHaveBeenCalledWith('notes');
  const section = container.querySelector('[data-testid="install-review"]')!;
  const shown = section.textContent!;
  // The escaped pipe is read back as the description wrote it.
  for (const fact of ['1.4.0', 'Read a note | a list', 'note:read', 'Your bookings.', 'You give it: Address.', 'code can read: Address.', 'server whose address you type in', 'Sets up its database in 2 steps']) {
    expect(shown).toContain(fact);
  }
  // What reaches beyond the app comes first, then what the installer gets, then roles, then the folded tables.
  const order = ['Reaches beyond this app', 'files.example.com', 'todo and takes its list of people from it', 'Whoever installs it gets', 'Roles', 'Access to single records (1)', 'Permissions (1)', 'Which roles can do what (1)', 'Technical details'];
  expect(order.map((t) => shown.indexOf(t))).toEqual(order.map((t) => shown.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b));
  expect([...section.querySelectorAll('details')].map((d) => d.open)).toEqual([false, false, false, false]);
  expect(shown).not.toContain('none');
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalled();
});

it('still creates the app when the review cannot be read, saying so', async () => {
  const onCreate = await configure(entry(), async () => {
    throw new Error('plane down');
  });
  expect(container.textContent).toContain('This could not be read now');
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalled();
});

it('reviews nothing for an app the team pushes itself', async () => {
  const load = vi.fn(async () => review);
  await configure(entry({ owned: true }), load);
  expect(load).not.toHaveBeenCalled();
  expect(container.querySelector('[data-testid="install-review"]')).toBeNull();
});
