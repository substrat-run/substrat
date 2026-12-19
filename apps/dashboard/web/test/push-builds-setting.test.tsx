import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AddFromCode } from '../src/views/Verticals';
import { button, check, choose, disabled } from './wa';

/** D-66: the team owner's setting for building on push, on the card a repository is set up with. */

let container: HTMLDivElement;
let root: Root;
let sent: unknown[];
/** What the repo-link read answers; a successful change writes into it, as the server does. */
let link: { linked: boolean; pushBuilds: { branch: string; by: string; at: string } | null; pushBuildsOn: boolean; canSetPushBuilds: boolean };
let refuse: string | null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  sent = [];
  refuse = null;
  link = { linked: true, pushBuilds: null, pushBuildsOn: true, canSetPushBuilds: true };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (path === '/api/teams/team-a/github/repo-link') return Response.json({ slug: 'helpdesk', previews: 'on-request', ...link });
    if (path === '/api/teams/team-a/github/branches') return Response.json({ branches: [{ name: 'main' }, { name: 'release' }] });
    if (path === '/api/teams/team-a/github/push-builds') {
      const body = JSON.parse(String(init?.body)) as { on: boolean; branch?: string };
      sent.push(body);
      if (refuse) return Response.json({ type: 'about:blank', title: 'Forbidden', status: 403, detail: refuse }, { status: 403, headers: { 'content-type': 'application/problem+json' } });
      link.pushBuilds = body.on ? { branch: body.branch!, by: 'p', at: '2026-12-20T10:00:00.000Z' } : null;
      return Response.json({ pushBuilds: link.pushBuilds });
    }
    if (path === '/api/teams/team-a/github/setup-ci') {
      link.linked = true;
      return Response.json({ ok: true, workflowPath: '.github/workflows/substrat-deploy.yml', workflowUpdated: false, branch: 'main', vertical: 'acme/helpdesk', previews: 'on-request', project: { outcome: 'created' } });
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
  const repos = { configured: true, connected: true, account: 'acme', accounts: ['acme'], repos: [{ fullName: 'acme/helpdesk', defaultBranch: 'main', private: true, updatedAt: '2026-12-01T00:00:00.000Z' }] };
  const load = async () => repos;
  await act(async () => root.render(<AddFromCode teamId="team-a" loadGitRepos={load} />));
  await act(async () => button('Import', container)!.click());
};
const box = () => [...container.querySelectorAll('wa-checkbox')].find((b) => b.textContent?.includes('on Substrat')) as (HTMLElement & { checked: boolean }) | undefined;

it('the owner turns it on for the branch the card shows, and off again', async () => {
  await open();
  expect(box()!.textContent).toBe('Build pushes to main on Substrat');
  await act(async () => check(box()!, true));
  expect(box()!.checked).toBe(true);
  expect(container.textContent).toContain('The workflow still runs and deploys too');

  // Another branch is another consent: the card says which one holds it.
  await act(async () => choose(container.querySelector('wa-select')!, 'release'));
  expect(box()!.checked).toBe(false);
  expect(container.textContent).toContain('Turned on for main, not release.');
  await act(async () => button('Turn off', container)!.click());
  expect(sent).toEqual([{ repo: 'acme/helpdesk', on: true, branch: 'main' }, { repo: 'acme/helpdesk', on: false }]);
  expect(container.textContent).not.toContain('Turned on for');
});

it('where pushes start no builds, the card says so and takes no new consent, but lets one go', async () => {
  link.pushBuildsOn = false;
  await open();
  expect(disabled(box()!)).toBe(true);
  expect(container.textContent).toContain('Not available yet: Substrat does not start builds from pushes here.');

  act(() => root.unmount());
  root = createRoot(container);
  link.pushBuilds = { branch: 'main', by: 'p', at: '2026-12-20T10:00:00.000Z' };
  await open();
  expect(container.textContent).toContain('Saved, but Substrat does not start builds from pushes here yet.');
  await act(async () => check(box()!, false));
  expect(sent).toEqual([{ repo: 'acme/helpdesk', on: false }]);
});

it('somebody who is not the owner reads it and cannot change it', async () => {
  link.canSetPushBuilds = false;
  await open();
  expect(disabled(box()!)).toBe(true);
  expect(container.textContent).toContain('Only the team owner can change this.');
});

it('a refused change is shown, and the box keeps what is stored', async () => {
  refuse = 'This repository is not linked to this team. Set up deployment first.';
  await open();
  await act(async () => check(box()!, true));
  expect(box()!.checked).toBe(false);
  expect(container.textContent).toContain(refuse);
});

it('a repository not set up yet has no setting until setup links it', async () => {
  link.linked = false;
  await open();
  expect(box()).toBeUndefined();
  await act(async () => button('Set up deployment', container)!.click());
  expect(container.textContent).toContain('Deployment set up');
  expect(box()).toBeDefined();
});
