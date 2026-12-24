import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AddFromCode } from '../src/views/Verticals';
import { button } from './wa';

/** #2953: an app that still builds from the repository Substrat hosts, on the card its GitHub repository is set up with. */

let container: HTMLDivElement;
let root: Root;
let sent: unknown[];
let linked: boolean;
/** Whether the app was moved to this repository, as the server would then answer. */
let moved: boolean;
let project: { state: string; directory: string | null; canRepoint: boolean };
let answer: { outcome: string; reason?: string };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  sent = [];
  linked = true;
  moved = false;
  project = { state: 'artifacts', directory: 'apps/helpdesk', canRepoint: true };
  answer = { outcome: 'repointed' };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (path === '/api/teams/team-a/github/repo-link') return Response.json({ linked, slug: 'helpdesk', apps: [{ slug: 'helpdesk', path: null }], previews: 'on-request', pushBuilds: null, pushBuildsOn: true, canSetPushBuilds: true, pushBuildsFrom: moved ? { branch: 'main', reason: null } : { branch: null, reason: 'elsewhere' } });
    if (path === '/api/teams/team-a/github/branches') return Response.json({ branches: [{ name: 'main' }] });
    if (path === '/api/teams/team-a/github/project') {
      if (init?.method !== 'POST') return Response.json({ vertical: 'acme/helpdesk', projectId: 'P2', ...project });
      sent.push(JSON.parse(String(init.body)));
      moved = answer.outcome === 'repointed';
      return Response.json(answer);
    }
    if (path === '/api/teams/team-a/github/setup-ci') {
      linked = true;
      return Response.json({ ok: true, workflowPath: '.github/workflows/substrat-deploy.yml', workflowUpdated: false, branch: 'main', vertical: 'acme/helpdesk', previews: 'on-request', project: { outcome: 'refused', reason: 'this vertical already builds from a hosted repository' } });
    }
    return Response.json({});
  }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const open = async () => {
  const repos = { configured: true, connected: true, account: 'acme', accounts: ['acme'], repos: [{ fullName: 'acme/tools', defaultBranch: 'main', private: true, updatedAt: '2026-12-01T00:00:00.000Z' }] };
  const load = async () => repos;
  await act(async () => root.render(<AddFromCode teamId="team-a" loadGitRepos={load} />));
  await act(async () => button('Import', container)!.click());
};
const offer = () => button('Build from GitHub instead', container);

it('the owner moves it after reading what is not moved, and the card then says where it builds from', async () => {
  await open();
  expect(container.textContent).toContain('it builds from a repository Substrat hosts, not from acme/tools');
  await act(async () => offer()!.click());
  expect(container.textContent).toContain('a push here would not start a build');
  const dialog = container.querySelector('wa-dialog')!;
  expect(dialog.textContent).toContain('from main in acme/tools, directory apps/helpdesk');
  expect(dialog.textContent).toContain('not copied to GitHub');
  expect(dialog.textContent).toContain('substrat clone acme/helpdesk');
  expect(sent).toEqual([]);

  await act(async () => button('Build from GitHub', dialog)!.click());
  expect(sent).toEqual([{ repo: 'acme/tools', branch: 'main', projectId: 'P2' }]);
  expect(offer()).toBeFalsy();
  expect(container.textContent).toContain('acme/helpdesk now builds from acme/tools');
  // Building on push is offered for the branch it was moved to, without opening the card again.
  expect(container.textContent).toContain('Build pushes to main on Substrat');
});

it('a refusal says why, and the offer stays', async () => {
  answer = { outcome: 'refused', reason: 'work in the studio is not merged yet' };
  await open();
  await act(async () => offer()!.click());
  await act(async () => button('Build from GitHub', container.querySelector('wa-dialog')!)!.click());
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('Nothing was changed: work in the studio is not merged yet.');
  expect(offer()).toBeTruthy();
});

it.each([
  ['someone else than the owner', { canRepoint: false }, 'Only the team owner can change this.'],
  ['a link from before the directory was kept', { directory: null }, 'update the deployment first'],
])('tells %s where it builds from, and offers nothing', async (_, over, says) => {
  Object.assign(project, over);
  await open();
  expect(container.textContent).toContain(says);
  expect(offer()).toBeFalsy();
});

it('says nothing of it for an app already on GitHub, and offers it once setup meets a hosted project', async () => {
  project.state = 'github';
  await open();
  expect(container.textContent).not.toContain('a repository Substrat hosts');

  act(() => root.unmount());
  root = createRoot(container);
  project.state = 'artifacts';
  linked = false;
  await open();
  expect(offer()).toBeFalsy();
  await act(async () => button('Set up deployment', container)!.click());
  expect(offer()).toBeTruthy();
  // The card says it once: not also setup's own line that the repository was refused.
  expect(container.textContent).not.toContain('was not made the project repository');
});
