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
let link: { linked: boolean; pushBuilds: { branch: string; by: string; at: string } | null; pushBuildsOn: boolean; canSetPushBuilds: boolean; pushBuildsFrom: { branch: string | null; reason: string | null } };
let refuse: string | null;
/** Set, the repo-link read takes what is stored at once and answers when this settles. */
let slowRead: Promise<void> | null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  sent = [];
  refuse = null;
  slowRead = null;
  link = { linked: true, pushBuilds: null, pushBuildsOn: true, canSetPushBuilds: true, pushBuildsFrom: { branch: 'main', reason: null } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (path === '/api/teams/team-a/github/repo-link') {
      const read = { slug: 'helpdesk', apps: [{ slug: 'helpdesk', path: null }], previews: 'on-request', ...link };
      await slowRead;
      return Response.json(read);
    }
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

const given = { branch: 'main', by: 'p', at: '2026-12-20T10:00:00.000Z' };

it('the owner turns it on for the branch Substrat builds from, whatever branch the card is set to, and off again', async () => {
  // Opened on the repository's default branch, `main`, for an app set up with `release`.
  link.pushBuildsFrom = { branch: 'release', reason: null };
  await open();
  expect(box()!.textContent).toBe('Build pushes to release on Substrat');
  await act(async () => check(box()!, true));
  expect(box()!.checked).toBe(true);
  expect(container.textContent).toContain('The workflow still runs and deploys too');

  // Picking a branch for the workflow changes nothing here: pushes to `release` still build.
  await act(async () => choose(container.querySelector('wa-select')!, 'release'));
  await act(async () => choose(container.querySelector('wa-select')!, 'main'));
  expect(box()!.checked).toBe(true);
  expect(box()!.textContent).toContain('release');
  await act(async () => check(box()!, false));
  expect(sent).toEqual([{ repo: 'acme/helpdesk', on: true, branch: 'release' }, { repo: 'acme/helpdesk', on: false }]);
});

it.each([
  ['elsewhere', 'Substrat builds this app from another repository'],
  ['no-project', 'Substrat has no project for this app'],
  ['unread', 'could not read which branch'],
])('takes no consent where no push is known to build (%s), after setup too', async (reason, says) => {
  link.pushBuildsFrom = { branch: null, reason };
  await open();
  for (const step of ['before setup', 'after setup']) {
    expect(disabled(box()!), step).toBe(true);
    expect(box()!.checked).toBe(false);
    expect(container.textContent).toContain(says);
    if (step === 'before setup') await act(async () => button('Update deployment', container)!.click());
  }
  expect(sent).toEqual([]);
});

it('a consent that cannot build says so and can be let go, and an unread one is shown as given', async () => {
  link.pushBuilds = given;
  link.pushBuildsFrom = { branch: 'release', reason: null };
  await open();
  expect(box()!.checked).toBe(false);
  expect(container.textContent).toContain('Turned on for main, which Substrat does not build this app from.');
  await act(async () => button('Turn off', container)!.click());
  expect(container.textContent).not.toContain('Turned on for');

  act(() => root.unmount());
  root = createRoot(container);
  link.pushBuilds = given;
  link.pushBuildsFrom = { branch: null, reason: 'unread' };
  await open();
  expect(box()!.checked).toBe(true);
  await act(async () => check(box()!, false));
  expect(sent).toEqual([{ repo: 'acme/helpdesk', on: false }, { repo: 'acme/helpdesk', on: false }]);
});

it('where pushes start no builds, the card says so and takes no new consent, but lets one go', async () => {
  link.pushBuildsOn = false;
  await open();
  expect(disabled(box()!)).toBe(true);
  expect(container.textContent).toContain('Not available yet: Substrat does not start builds from pushes here.');

  act(() => root.unmount());
  root = createRoot(container);
  link.pushBuilds = given;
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

it.each([true, false])('a read begun before a withdrawal does not bring the consent back (pushes start builds: %s)', async (pushBuildsOn) => {
  link.pushBuilds = given;
  link.pushBuildsOn = pushBuildsOn;
  await open();
  let answer!: () => void;
  slowRead = new Promise((done) => { answer = done; });
  await act(async () => button('Update deployment', container)!.click());
  await act(async () => check(box()!, false));
  expect(box()!.checked).toBe(false);

  // The read setup started lands now, with the consent from before.
  await act(async () => answer());
  expect(box()!.checked).toBe(false);
  expect(sent).toEqual([{ repo: 'acme/helpdesk', on: false }]);
});
