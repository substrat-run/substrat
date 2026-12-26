import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, connectionId, platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { deployWorkflowYaml } from '../src/github.js';
import { workflowPathFor } from '../src/repo-links.js';
import { linkKeepingConsent, storedConsent, type PushBuildConsent } from '../src/push-build-consent.js';
import { MODULES, provisionDashboard } from '../src/index.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * GitHub import takes its team from the request (#2170). The `sb_team` cookie is shared by
 * every tab, so a tab still showing team A whose cookie another tab moved to team B would
 * connect GitHub to B, list B's repos and wire a repo's CI to push into B.
 */

const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      const target = shared.host as object;
      return new Proxy(target, {
        get(t, key) {
          if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

// Named through a variable: `tsconfig.json` excludes `src/worker.ts` (see findings-role-gate.test.ts).
const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const OWNER = 'sub-owner';
const staff = platformActorId.parse(ulid());

/** A GitHub App key GitHub would accept the JWT of: the stub never checks it, `crypto.subtle` must import it. */
async function appKeyPem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
}
const keyPem = await appKeyPem();

describe('GitHub import acts on the team the request names (#2170)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const teamA = tenantId.parse(ulid());
  const teamB = tenantId.parse(ulid());
  const stranger = tenantId.parse(ulid());
  let env: Record<string, unknown>;
  /** Every installation GitHub was asked for a token for, the tenants push tokens were minted for, and every repo link written. */
  let installations: string[];
  let minted: string[];
  let links: Array<{ tenantId: string; repo: string }>;
  /** Every project-repository association the plane was asked for (#2953), and its next answer. */
  let associations: Array<{ path: string; body: unknown }>;
  let association: Response | (() => Response);
  /** What the app's project builds from, as the plane answers it, or the status it fails with. */
  let projectStatus: object | number;
  /** The files the fake repo holds, as `<path>@<branch>`, besides the workflow. */
  let repoFiles: string[];
  let githubWrites: string[];
  /** The builds team A's builder keeps, as the plane answers them to the team. */
  let teamBuilds: Record<string, object>;
  /** Whether the fake repo already carries the deploy workflow on its branch. */
  let workflowContent: string | null;
  /** The repo's stored link, as the link DO's `getLink` answers it. */
  let storedLink: Record<string, unknown> | null;
  /** The repo's other verticals' links (#2949), beside `storedLink`, the first. */
  let otherLinks: Array<Record<string, unknown>>;
  /** Run once, right after the next `getLink` answers: what another request changed meanwhile. */
  let afterLinkRead: (() => void) | null;
  /**
   * Per installation: every repository it covers (`all`), the ones the person's own token sees in
   * it with whether they administer each (`theirs`, absent ⇒ 404), and its account. Plus the
   * status the person's read answers, what each of their reads sent, and the user tokens revoked.
   */
  let installs: Record<string, { all: number[]; theirs?: Array<[number, boolean]>; account?: string | null }>;
  let userReadStatus: number;
  let userReads: Array<{ auth: string | null; page: string | null }>;
  let revoked: string[];
  let lastTokenFor: string | null;

  /** A new team owned by the login `sub`; answers its dashboard scope. */
  const owners = new Map<TenantId, ReturnType<typeof principalId.parse>>();
  const seat = async (team: TenantId, slug: string, sub = OWNER) => {
    const dash = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    owners.set(team, owner);
    await provisionDashboard(host, { tenantId: team, scopeId: dash, owner, slug, name: slug });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal: owner, tenantId: team, scopeId: dash });
    return dash;
  };
  let dashA: ReturnType<typeof scopeId.parse>;
  let dashB: ReturnType<typeof scopeId.parse>;
  const connectGithub = (team: TenantId, installationId: string) =>
    host.admin.createConnection(staff, {
      id: connectionId.parse(ulid()),
      tenantId: team,
      vertical: 'dashboard',
      provider: 'github',
      label: `GitHub — ${installationId}`,
      externalAccountRef: `acct-${installationId}`,
      scopes: ['contents:read', 'metadata:read'],
      secret: { installationId },
      createdBy: staff,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-github-team-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(1)) });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    // One person, owner of two teams, each with its own GitHub installation.
    dashA = await seat(teamA, 'team-a');
    dashB = await seat(teamB, 'team-b');
    await host.admin.createTenant(staff, { id: stranger, slug: 'stranger', name: 'Stranger' });
    await connectGithub(teamA, 'inst-a');
    await connectGithub(teamB, 'inst-b');
    installations = [];
    minted = [];
    links = [];
    associations = [];
    githubWrites = [];
    teamBuilds = {};
    projectStatus = { state: 'github', projectId: 'P1', owner: 'Acme', repo: 'helpdesk', branch: 'main', directory: '.' };
    association = () => Response.json({ outcome: 'created', status: { state: 'github', projectId: 'P1', owner: 'acme', repo: 'helpdesk', branch: 'main', directory: '.' } });
    repoFiles = [];
    workflowContent = null;
    storedLink = null;
    otherLinks = [];
    afterLinkRead = null;
    // The person administers both repositories of the installations they may connect.
    installs = { 'inst-new': { all: [1, 2], theirs: [[1, true], [2, true]] }, 'inst-late': { all: [3], theirs: [[3, true]] }, 'inst-b': { all: [9] } };
    userReadStatus = 200;
    userReads = [];
    revoked = [];
    lastTokenFor = null;

    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const { pathname: path, searchParams } = new URL(String(url));
      if (path === '/login/oauth/access_token') {
        const sent = JSON.parse(String(init?.body)) as { client_id: string; client_secret: string; code: string };
        const good = sent.client_id === 'client-id' && sent.client_secret === 'client-secret' && sent.code === 'good-code';
        return Response.json(good ? { access_token: 'user-token', token_type: 'bearer' } : { error: 'bad_verification_code' });
      }
      if (path === '/applications/client-id/token' && init?.method === 'DELETE') {
        revoked.push((JSON.parse(String(init.body)) as { access_token: string }).access_token);
        return new Response(null, { status: 204 });
      }
      const page = Number(searchParams.get('page'));
      const per = Number(searchParams.get('per_page'));
      const pageOf = <T,>(list: T[]) => list.slice((page - 1) * per, page * per);
      const theirs = /^\/user\/installations\/([^/]+)\/repositories$/.exec(path);
      if (theirs) {
        userReads.push({ auth: new Headers(init?.headers).get('authorization'), page: searchParams.get('page') });
        const listed = installs[decodeURIComponent(theirs[1]!)]?.theirs;
        if (userReadStatus !== 200) return new Response(null, { status: userReadStatus });
        if (!listed) return new Response(null, { status: 404 });
        return Response.json({ total_count: listed.length, repositories: pageOf(listed).map(([id, admin]) => ({ id, permissions: { admin, push: true, pull: true } })) });
      }
      const token = /^\/app\/installations\/([^/]+)\/access_tokens$/.exec(path);
      if (token) {
        installations.push(token[1]!);
        lastTokenFor = token[1]!;
        return Response.json({ token: 'installation-token' });
      }
      const installation = /^\/app\/installations\/([^/]+)$/.exec(path);
      if (installation) {
        const held = installs[installation[1]!];
        return Response.json({ account: held && 'account' in held ? (held.account === null ? null : { login: held.account }) : { login: `acct-${installation[1]}` } });
      }
      if (path.endsWith('/actions/secrets/public-key')) return Response.json({ key: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))), key_id: 'k1' });
      if (path.includes('/actions/secrets/')) {
        githubWrites.push(path);
        return new Response(null, { status: 201 });
      }
      if (path.endsWith('/package.json')) {
        return new Response(null, { status: repoFiles.includes(`${path.split('/contents/')[1]}@${searchParams.get('ref')}`) ? 200 : 404 });
      }
      if (path.includes('/contents/')) {
        if (init?.method === 'PUT') {
          githubWrites.push(path);
          return new Response(null, { status: 201 });
        }
        return workflowContent === null
          ? new Response(null, { status: 404 })
          : Response.json({ type: 'file', sha: 'blob-1', encoding: 'base64', content: Buffer.from(workflowContent).toString('base64') });
      }
      if (path.endsWith('/contents')) return Response.json([]);
      if (path === '/installation/repositories') {
        const all = (lastTokenFor && installs[lastTokenFor]?.all) || [];
        return Response.json({ total_count: all.length, repositories: pageOf(all).map((id) => ({ id, full_name: `acct/r${id}`, default_branch: 'main', private: true, updated_at: '2026-12-01T00:00:00Z' })) });
      }
      return new Response('unexpected GitHub call', { status: 500 });
    });

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      CP_PUBLIC_URL: 'https://plane.test/api',
      GITHUB_APP_ID: '1',
      GITHUB_APP_SLUG: 'substrat-test',
      GITHUB_APP_PRIVATE_KEY: keyPem,
      GITHUB_APP_CLIENT_ID: 'client-id',
      GITHUB_APP_CLIENT_SECRET: 'client-secret',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '') + u.search;
          if (path === '/push-tokens') {
            const { tenantId: t } = JSON.parse(String(init?.body)) as { tenantId: string };
            minted.push(t);
            return Response.json({ token: 'push-token', tenantSlug: t === teamA ? 'team-a' : 'team-b' });
          }
          if (/\/verticals\/[^/]+\/repository$/.test(path) && init?.method === 'PUT') {
            associations.push({ path, body: JSON.parse(String(init.body)) });
            return typeof association === 'function' ? association() : association;
          }
          const asked = /^\/tenants\/([^/]+)\/builds\/([^/]+)$/.exec(path);
          if (asked) {
            const held = asked[1] === teamA ? teamBuilds[asked[2]!] : undefined;
            return held ? Response.json(held) : Response.json({ type: 'about:blank', status: 404, detail: 'no such build' }, { status: 404 });
          }
          if (/\/verticals\/[^/]+\/repository$/.test(path)) {
            return typeof projectStatus === 'number'
              ? Response.json({ type: 'about:blank', status: projectStatus, detail: 'down' }, { status: projectStatus })
              : Response.json({ outcome: 'unchanged', status: projectStatus });
          }
          return plane.request(path, init);
        },
      },
      GITHUB_REPO_LINK: {
        idFromName: (name: string) => name,
        // `storedLink` is null by default: a repo never set up before.
        get: () => ({
          getLinks: async () => {
            const read = [...(storedLink ? [storedLink] : []), ...otherLinks];
            afterLinkRead?.();
            afterLinkRead = null;
            return read;
          },
          // As the DO does, with no claim in flight: the file the stored links give the app.
          claimWorkflowPath: async (_team: string, slug: string) => workflowPathFor([...(storedLink ? [storedLink] : []), ...otherLinks] as Array<{ tenantId: string; slug: string; repo: string; workflowPath?: string }>, slug),
          // As the DO does: one link per vertical, the consent stored at the write is kept, never one the writer carries.
          setLink: async (link: { tenantId: string; slug: string; repo: string }) => {
            links.push(link);
            if (!storedLink || storedLink.slug === link.slug) storedLink = linkKeepingConsent(storedLink as typeof link | null, link);
            else {
              const i = otherLinks.findIndex((l) => l.slug === link.slug);
              const next = linkKeepingConsent((otherLinks[i] ?? null) as typeof link | null, link);
              if (i === -1) otherLinks.push(next);
              else otherLinks[i] = next;
            }
          },
          // As the DO does: writes only onto the named vertical's link, and only of the team it is told.
          setPushBuilds: async (team: string, slug: string, consent: PushBuildConsent | null) => {
            const mine = storedLink?.slug === slug ? storedLink : otherLinks.find((l) => l.slug === slug);
            if (!mine || mine.tenantId !== team) return null;
            mine.pushBuilds = storedConsent(mine.pushBuilds as PushBuildConsent | null, consent);
            return mine;
          },
        }),
      },
    };
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A request from a tab whose cookie another tab has since moved to `cookieTeam`. */
  const fromTab = (cookieTeam: TenantId, method: string, path: string, body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { cookie: `sb_session=${OWNER}; sb_team=${cookieTeam}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );

  it('one-click CI set up from a tab on team A wires the repo to A, whichever team the cookie pins', async () => {
    const res = await fromTab(teamB, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
    expect(res.status, await res.clone().text()).toBe(200);
    // A repo set up for the first time (no link, no workflow file yet) previews on request.
    expect(await res.json()).toMatchObject({ ok: true, vertical: 'team-a/helpdesk', previews: 'on-request' });
    expect(installations).toEqual(['inst-a']);
    expect(minted).toEqual([teamA]);
    expect(links).toEqual([{ tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk', previews: 'on-request', path: null, workflowPath: '.github/workflows/substrat-deploy.yml' }]);
  });

  it('setup names the repository, branch and directory as the vertical’s project repository (#2953)', async () => {
    const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/tools', branch: 'release', path: 'apps/helpdesk' });
    expect(await res.json()).toMatchObject({ ok: true, vertical: 'team-a/helpdesk', project: { outcome: 'created' } });
    expect(associations).toEqual([{
      path: `/tenants/${teamA}/verticals/team-a%2Fhelpdesk/repository`,
      body: { owner: 'acme', repo: 'tools', branch: 'release', directory: 'apps/helpdesk' },
    }]);
  });

  it('a project the plane keeps or cannot reach still leaves the workflow, credential and link in place', async () => {
    for (const [answer, project] of [
      [Response.json({ outcome: 'refused', status: { state: 'artifacts', projectId: 'P2', branch: 'main' }, reason: 'this vertical already builds from a hosted repository' }), { outcome: 'refused', reason: 'this vertical already builds from a hosted repository' }],
      [Response.json({ type: 'about:blank', status: 503, detail: 'the build service is down' }, { status: 503, headers: { 'content-type': 'application/problem+json' } }), { outcome: 'unavailable', reason: expect.stringMatching(/build service is down/) }],
    ] as const) {
      association = answer;
      links = [];
      const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, project });
      expect(links).toEqual([expect.objectContaining({ tenantId: teamA, repo: 'acme/helpdesk' })]);
    }
  });

  it('the setup card shows the preview mode setup then commits: on request unless the link chose every PR', async () => {
    // A workflow committed by hand or before links existed, and a link stored before the mode
    // existed, both preview every PR today; re-running setup turns that off. Only an explicit
    // choice on an earlier run is kept.
    const legacy = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk' };
    workflowContent = deployWorkflowYaml({ branch: 'main', slug: 'helpdesk', cpUrl: 'https://plane.test/api', previews: 'every-pr' });
    for (const [link, mode] of [
      [null, 'on-request'],
      [legacy, 'on-request'],
      [{ ...legacy, previews: 'every-pr' }, 'every-pr'],
    ] as const) {
      storedLink = link;
      links = [];
      const card = await fromTab(teamB, 'GET', `/api/teams/${teamA}/github/repo-link?repo=acme/helpdesk`);
      expect(card.status, await card.clone().text()).toBe(200);
      expect(await card.json()).toEqual({ linked: link !== null, slug: link ? 'helpdesk' : null, apps: link ? [{ slug: 'helpdesk', path: null }] : [], previews: mode, pushBuilds: null, pushBuildsOn: false, canSetPushBuilds: false, pushBuildsFrom: link ? { branch: 'main', reason: null } : { branch: null, reason: 'no-project' } });
      const setup = await fromTab(teamB, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
      expect(await setup.json()).toMatchObject({ ok: true, previews: mode });
      expect(links).toEqual([expect.objectContaining({ previews: mode })]);
    }
  });

  /** The team's roster, as team creation seeds it: the owner its first member, role `owner`. */
  const seedRoster = async () => {
    await (await host.getScope(owners.get(teamA)!, teamA, dashA)).invoke('dashboard/init-team', { orgId: ulid(), ownerEmail: 'owner@team.test' });
  };

  it('building on push is the team owner’s to turn on and off, stored with the link, kept by a re-run of setup, and not restored by one that read it before a withdrawal (D-66)', async () => {
    await seedRoster();
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk', previews: 'on-request', path: null };
    const on = await fromTab(teamB, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: true, branch: 'main' });
    expect(on.status, await on.clone().text()).toBe(200);
    const given = (await on.json() as { pushBuilds: { branch: string; by: string; at: string } }).pushBuilds;
    expect(given).toEqual({ branch: 'main', by: expect.any(String), at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
    // Asked again for the same branch, the consent stays as first given, even by a request that
    // read the link before the first one wrote.
    storedLink = { ...storedLink, pushBuilds: null };
    afterLinkRead = () => { storedLink = { ...storedLink, pushBuilds: given }; };
    const again = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: true, branch: 'main' });
    expect(await again.json()).toEqual({ pushBuilds: given });
    const card = await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repo-link?repo=acme/helpdesk`);
    expect(await card.json()).toMatchObject({ linked: true, pushBuilds: given, pushBuildsOn: false, canSetPushBuilds: true });
    const switchedOn = await app.request(
      `/api/teams/${teamA}/github/repo-link?repo=acme/helpdesk`,
      { headers: { cookie: `sb_session=${OWNER}; sb_team=${teamA}` } },
      { ...env, GITHUB_PUSH_BUILDS: 'on' },
    );
    expect(await switchedOn.json()).toMatchObject({ pushBuildsOn: true });

    const setup = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
    expect(setup.status).toBe(200);
    expect(links).toEqual([expect.not.objectContaining({ pushBuilds: expect.anything() })]);
    expect(storedLink).toMatchObject({ tenantId: teamA, pushBuilds: given });

    const off = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: false });
    expect(await off.json()).toEqual({ pushBuilds: null });
    expect(storedLink).toMatchObject({ pushBuilds: null });

    // A re-run that read the link while it still held the consent, and the owner withdrew before it wrote.
    const on2 = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: true, branch: 'main' });
    expect(on2.status).toBe(200);
    afterLinkRead = () => { storedLink = { ...storedLink, pushBuilds: null }; };
    const overlapping = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
    expect(overlapping.status).toBe(200);
    expect(storedLink?.pushBuilds ?? null).toBeNull();
  });

  it('the team owner moves an app from its hosted project to the linked repository, naming the project they were shown (D-66, #2953)', async () => {
    await seedRoster();
    projectStatus = { state: 'artifacts', projectId: 'P2', branch: 'main' };
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/tools', path: 'apps/helpdesk' };
    const card = await fromTab(teamB, 'GET', `/api/teams/${teamA}/github/project?repo=acme/tools`);
    expect(await card.json()).toEqual({ vertical: 'team-a/helpdesk', state: 'artifacts', projectId: 'P2', directory: 'apps/helpdesk', canRepoint: true });

    association = () => Response.json({ outcome: 'repointed', status: { state: 'github', projectId: 'P2', owner: 'acme', repo: 'tools', branch: 'release', directory: 'apps/helpdesk' } });
    const move = () => fromTab(teamB, 'POST', `/api/teams/${teamA}/github/project`, { repo: 'acme/tools', branch: 'release', projectId: 'P2' });
    // The app is on another branch than the one the card names: every later build would fail on it.
    repoFiles = ['apps/helpdesk/package.json@main'];
    const absent = await move();
    expect(absent.status).toBe(409);
    expect(await absent.json()).toMatchObject({ detail: expect.stringContaining('no apps/helpdesk/package.json on release') });
    expect(associations).toEqual([]);

    repoFiles = ['apps/helpdesk/package.json@release'];
    expect(await (await move()).json()).toEqual({ outcome: 'repointed' });
    expect(associations).toEqual([{
      path: `/tenants/${teamA}/verticals/team-a%2Fhelpdesk/repository`,
      body: { owner: 'acme', repo: 'tools', branch: 'release', directory: 'apps/helpdesk', replaces: 'P2' },
    }]);

    // Linked before setup kept the directory: which package to build is not guessed.
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/tools' };
    expect((await move()).status).toBe(409);
    storedLink = { tenantId: teamB, slug: 'helpdesk', repo: 'acme/tools', path: null };
    expect((await move()).status).toBe(404);
    expect((await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/project?repo=acme/tools`)).status).toBe(404);
    expect(associations).toHaveLength(1);
  });

  it('building on push is offered and taken only for the branch the app’s project builds from this repository (D-66)', async () => {
    await seedRoster();
    const given = { branch: 'release', by: 'p', at: '2026-12-20T10:00:00.000Z' };
    const project = projectStatus as object;
    for (const [status, from, says] of [
      [{ ...project, branch: 'release' }, { branch: 'release', reason: null }, 'builds this app from release'],
      [{ state: 'artifacts', projectId: 'P2', branch: 'main' }, { branch: null, reason: 'elsewhere' }, 'does not build this app from acme/helpdesk'],
      [{ ...project, repo: 'other' }, { branch: null, reason: 'elsewhere' }, 'does not build this app from acme/helpdesk'],
      [{ state: 'none' }, { branch: null, reason: 'no-project' }, 'does not build this app from acme/helpdesk'],
      [503, { branch: null, reason: 'unread' }, 'down'],
    ] as const) {
      projectStatus = status;
      storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk' };
      const card = await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repo-link?repo=acme/helpdesk`);
      expect(await card.json()).toMatchObject({ linked: true, pushBuildsFrom: from });
      const on = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: true, branch: 'main' });
      expect(on.status).toBe(status === 503 ? 503 : 409);
      expect(await on.json()).toMatchObject({ detail: expect.stringContaining(says) });
      expect(storedLink).not.toHaveProperty('pushBuilds');

      // One given before is withdrawn whatever the project is now.
      storedLink = { ...storedLink, pushBuilds: given };
      const off = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: false });
      expect(await off.json()).toEqual({ pushBuilds: null });
    }
  });

  it('building on push is refused without a branch, to anyone but the team owner, and on a repo this team did not link', async () => {
    await seedRoster();
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk' };
    const noBranch = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: true });
    expect(noBranch.status).toBe(400);

    const viewer = 'sub-viewer';
    const viewerA = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewerA, roleKey: 'viewer', node: { tenantId: teamA, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: viewer, principal: viewerA, tenantId: teamA, scopeId: dashA });
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk' };
    const byViewer = await app.request(
      `/api/teams/${teamA}/github/push-builds`,
      { method: 'POST', headers: { cookie: `sb_session=${viewer}; sb_team=${teamA}`, 'content-type': 'application/json' }, body: JSON.stringify({ repo: 'acme/helpdesk', on: true, branch: 'main' }) },
      env,
    );
    expect(byViewer.status).toBe(403);
    expect(await byViewer.json()).toMatchObject({ detail: expect.stringContaining('team owner') });

    // Nor may they move the app to the repository (#2953), which the card tells them.
    const asViewer = { cookie: `sb_session=${viewer}; sb_team=${teamA}`, 'content-type': 'application/json' };
    const moved = await app.request(
      `/api/teams/${teamA}/github/project`,
      { method: 'POST', headers: asViewer, body: JSON.stringify({ repo: 'acme/helpdesk', branch: 'main', projectId: 'P2' }) },
      env,
    );
    expect(moved.status).toBe(403);
    expect(associations).toEqual([]);
    const card = await app.request(`/api/teams/${teamA}/github/project?repo=acme/helpdesk`, { headers: asViewer }, env);
    expect(await card.json()).toMatchObject({ canRepoint: false, directory: null });

    for (const link of [null, { tenantId: teamB, slug: 'helpdesk', repo: 'acme/helpdesk' }]) {
      storedLink = link;
      const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/helpdesk', on: true, branch: 'main' });
      expect(res.status).toBe(404);
    }
    expect(storedLink).not.toHaveProperty('pushBuilds');
  });

  /** Nothing reached GitHub, the push-token mint or a repo link. */
  const untouched = () => {
    expect(installations).toEqual([]);
    expect(minted).toEqual([]);
    expect(links).toEqual([]);
    expect(associations).toEqual([]);
    expect(githubWrites).toEqual([]);
  };

  it('refuses a link belonging to another team before minting a credential', async () => {
    storedLink = { tenantId: teamB, slug: 'helpdesk', repo: 'acme/helpdesk' };
    const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'new-branch' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining('already linked') });
    untouched();
  });

  it('a second app of the same team joins a repo: its own workflow file and link, the first’s left as it was (#2949)', async () => {
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/mono', previews: 'on-request', path: 'apps/helpdesk' };
    const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/mono', branch: 'main', path: 'apps/inventory' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, vertical: 'team-a/inventory', workflowPath: '.github/workflows/substrat-deploy-inventory.yml' });
    expect(githubWrites.some((w) => w.endsWith('/contents/.github/workflows/substrat-deploy-inventory.yml'))).toBe(true);
    expect(githubWrites.some((w) => w.endsWith('/contents/.github/workflows/substrat-deploy.yml'))).toBe(false);
    expect(storedLink).toMatchObject({ slug: 'helpdesk', path: 'apps/helpdesk' });
    expect(otherLinks).toEqual([expect.objectContaining({ slug: 'inventory', workflowPath: '.github/workflows/substrat-deploy-inventory.yml' })]);
  });

  it('a repo with one app keeps the shared workflow path on a re-run, with no new setup', async () => {
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/helpdesk' };
    workflowContent = deployWorkflowYaml({ branch: 'main', slug: 'helpdesk', cpUrl: 'https://plane.test/api' });
    const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
    expect(await res.json()).toMatchObject({ ok: true, workflowPath: '.github/workflows/substrat-deploy.yml', workflowUpdated: true });
    expect(otherLinks).toEqual([]);
  });

  it('with two apps linked, the card’s read without a name lists them for a picker, a change without one is a 409, and a name reaches only that app’s link', async () => {
    await seedRoster();
    projectStatus = { state: 'github', projectId: 'P1', owner: 'acme', repo: 'mono', branch: 'main', directory: 'apps/inventory' };
    storedLink = { tenantId: teamA, slug: 'helpdesk', repo: 'acme/mono', previews: 'on-request', path: 'apps/helpdesk' };
    otherLinks = [{ tenantId: teamA, slug: 'inventory', repo: 'acme/mono', previews: 'every-pr', path: 'apps/inventory' }];
    const unnamed = await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repo-link?repo=acme/mono`);
    expect(unnamed.status).toBe(200);
    expect(await unnamed.json()).toMatchObject({
      linked: false, slug: null,
      apps: [{ slug: 'helpdesk', path: 'apps/helpdesk' }, { slug: 'inventory', path: 'apps/inventory' }],
    });
    const change = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/mono', on: true, branch: 'main' });
    expect(change.status).toBe(409);
    expect(await change.json()).toMatchObject({ detail: expect.stringContaining('helpdesk, inventory') });
    const named = await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repo-link?repo=acme/mono&slug=inventory`);
    expect(await named.json()).toMatchObject({ linked: true, slug: 'inventory', previews: 'every-pr' });
    // Consent is given on the named app's link and on no other.
    const on = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/push-builds`, { repo: 'acme/mono', slug: 'inventory', on: true, branch: 'main' });
    expect(on.status, await on.clone().text()).toBe(200);
    expect(otherLinks[0]).toMatchObject({ pushBuilds: { branch: 'main' } });
    expect(storedLink).not.toHaveProperty('pushBuilds');
  });

  it('a repo another team linked is still refused to a second team, whatever the app', async () => {
    storedLink = { tenantId: teamB, slug: 'helpdesk', repo: 'acme/mono' };
    const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/mono', branch: 'main', path: 'apps/inventory' });
    expect(res.status).toBe(409);
    expect(githubWrites).toEqual([]);
  });

  it('returns a conflict for a workflow targeting another app and leaves the repo and link alone', async () => {
    workflowContent = deployWorkflowYaml({ branch: 'main', slug: 'inventory', cpUrl: 'https://plane.test/api' });
    const res = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining('.github/workflows/substrat-deploy.yml') });
    expect(githubWrites).toEqual([]);
    expect(links).toEqual([]);
    expect(associations).toEqual([]);
  });

  it('a team the caller is not in is a 404, and nothing is minted or written', async () => {
    const res = await fromTab(teamA, 'POST', `/api/teams/${stranger}/github/setup-ci`, { repo: 'acme/helpdesk', branch: 'main' });
    expect(res.status).toBe(404);
    untouched();
  });

  it('the role is the one held in the path’s team: a viewer there is refused, though they own the cookie’s team', async () => {
    const twoHats = 'sub-two-hats';
    const teamC = tenantId.parse(ulid());
    await seat(teamC, 'team-c', twoHats);
    const viewerA = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewerA, roleKey: 'viewer', node: { tenantId: teamA, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: twoHats, principal: viewerA, tenantId: teamA, scopeId: dashA });

    const res = await app.request(
      `/api/teams/${teamA}/github/setup-ci`,
      { method: 'POST', headers: { cookie: `sb_session=${twoHats}; sb_team=${teamC}`, 'content-type': 'application/json' }, body: JSON.stringify({ repo: 'acme/helpdesk', branch: 'main' }) },
      env,
    );
    expect(res.status).toBe(403);
    untouched();
  });

  it('a build\'s page shows every member how it went, and what it printed only to who may manage the apps (#2957)', async () => {
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: teamA, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-viewer', principal: viewer, tenantId: teamA, scopeId: dashA });
    const printed = 'expected 3, got 4';
    const step = { step: "run the project's checks", startedAt: '2026-12-20T10:00:00.000Z', ms: 40, failed: true, commands: [{ command: 'pnpm run test', exitCode: 1, ms: 40, output: printed }] };
    teamBuilds = { 'build-1': { buildId: 'build-1', slug: 'team-a/helpdesk', outcome: 'failed', startedAt: step.startedAt, steps: [step], detail: `tests failed: ${printed}`, version: null } };
    const read = async (sub: string, id = 'build-1', team = teamA) => {
      const res = await app.request(`/api/teams/${team}/builds/${id}`, { headers: { cookie: `sb_session=${sub}` } }, env);
      return { status: res.status, text: await res.text() };
    };

    const owner = await read(OWNER);
    expect([owner.status, JSON.parse(owner.text)]).toEqual([200, { ...teamBuilds['build-1'], outputHidden: false }]);
    const seen = await read('sub-viewer');
    expect(JSON.parse(seen.text)).toMatchObject({ outcome: 'failed', outputHidden: true, detail: null, steps: [{ failed: true, commands: [{ command: 'pnpm run test', exitCode: 1, output: null }] }] });
    expect(seen.text).not.toContain(printed);
    expect((await read(OWNER, 'build-2')).status).toBe(404);
    expect((await read('sub-viewer', 'build-1', teamB)).status).toBe(404);
  });

  it('the install callback connects the team its signed state names, and points the cookie back at it', async () => {
    const begun = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/connect`);
    expect(begun.status, await begun.clone().text()).toBe(200);
    const state = new URL(((await begun.json()) as { url: string }).url).searchParams.get('state')!;

    // While this tab was on GitHub, another switched the cookie to B.
    const res = await fromTab(teamB, 'GET', `/api/github/callback?installation_id=inst-new&setup_action=install&code=good-code&state=${encodeURIComponent(state)}`);
    expect(res.status, await res.clone().text()).toBe(302);
    expect(res.headers.get('set-cookie')).toContain(`sb_team=${teamA}`);
    const accounts = async (team: TenantId) =>
      (await host.admin.listConnections(staff, { tenantId: team, vertical: 'dashboard', provider: 'github' })).map((x) => x.externalAccountRef).sort();
    expect(await accounts(teamA)).toEqual(['acct-inst-a', 'acct-inst-new']);
    expect(await accounts(teamB)).toEqual(['acct-inst-b']);
  });

  /** A signed state from a connect begun on team A, as GitHub carries it back. */
  const begunState = async () => {
    const begun = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/connect`);
    return new URL(((await begun.json()) as { url: string }).url).searchParams.get('state')!;
  };
  const callback = async (query: string) => fromTab(teamA, 'GET', `/api/github/callback?${query}`);
  const connected = async (team: TenantId = teamA) =>
    Promise.all(
      (await host.admin.listConnections(staff, { tenantId: team, vertical: 'dashboard', provider: 'github' })).map(async (x) => ({
        account: x.externalAccountRef,
        installationId: (await host.admin.openConnection(team, 'dashboard', 'github', x.externalAccountRef ?? undefined))?.secret.installationId,
      })),
    );

  it('the callback connects only an installation whose every repository the person administers, asking with their own token and revoking it after', async () => {
    const state = encodeURIComponent(await begunState());
    // An installation the person's token does not see is refused.
    const other = await callback(`installation_id=inst-b&setup_action=install&code=good-code&state=${state}`);
    expect(other.status).toBe(403);
    expect(await other.text()).toContain('You do not administer every repository');
    expect(userReads).toEqual([{ auth: 'Bearer user-token', page: '1' }]);
    expect(revoked).toEqual(['user-token']);
    expect(await connected()).toEqual([{ account: 'acct-inst-a', installationId: 'inst-a' }]);
    expect(await connected(teamB)).toEqual([{ account: 'acct-inst-b', installationId: 'inst-b' }]);
  });

  it('the callback refuses with a page, and writes nothing, on each way the installation goes unconfirmed', async () => {
    const state = encodeURIComponent(await begunState());
    const cases: Array<[string, () => void, number, string]> = [
      ['installation_id=inst-new', () => undefined, 400, 'did not confirm your account'],
      ['code=good-code', () => undefined, 400, 'did not say which installation'],
      ['installation_id=inst-new&code=used-code', () => undefined, 400, 'did not confirm your account'],
      ['installation_id=inst-new&code=good-code', () => { userReadStatus = 502; }, 502, 'could not be reached'],
      // A reader listed on one repository of the two.
      ['installation_id=inst-new&code=good-code', () => { installs['inst-new']!.theirs = [[1, false]]; }, 403, 'do not administer every repository'],
      // An admin on only some of them.
      ['installation_id=inst-new&code=good-code', () => { installs['inst-new']!.theirs = [[1, true]]; }, 403, 'do not administer every repository'],
      // Every repository seen, one without admin.
      ['installation_id=inst-new&code=good-code', () => { installs['inst-new']!.theirs = [[1, true], [2, false]]; }, 403, 'do not administer every repository'],
      // As many repositories, but not the same ones.
      ['installation_id=inst-new&code=good-code', () => { installs['inst-new']!.theirs = [[1, true], [7, true]]; }, 403, 'do not administer every repository'],
      ['installation_id=inst-new&code=good-code', () => { installs['inst-new'] = { all: [], theirs: [] }; }, 403, 'No repositories'],
      ['installation_id=inst-new&code=good-code', () => { installs['inst-new']!.account = null; }, 403, 'has no account'],
    ];
    for (const [query, arrange, status, says] of cases) {
      userReadStatus = 200;
      installs['inst-new'] = { all: [1, 2], theirs: [[1, true], [2, true]] };
      arrange();
      const res = await callback(`${query}&setup_action=install&state=${state}`);
      expect([res.status, res.headers.get('content-type')], query).toEqual([status, 'text/html; charset=utf-8']);
      expect(await res.text()).toContain(says);
    }
    expect(await connected()).toEqual([{ account: 'acct-inst-a', installationId: 'inst-a' }]);
  });

  it('the callback reads both repository lists page by page, and refuses a list past the page cap', async () => {
    const many = Array.from({ length: 150 }, (_, i) => i + 1);
    installs['inst-new'] = { all: many, theirs: many.map((id) => [id, true]) };
    const res = await callback(`installation_id=inst-new&setup_action=install&code=good-code&state=${encodeURIComponent(await begunState())}`);
    expect(res.status, await res.clone().text()).toBe(302);
    expect(userReads.map((r) => r.page)).toEqual(['1', '2']);
    expect(await connected()).toEqual(expect.arrayContaining([{ account: 'acct-inst-new', installationId: 'inst-new' }]));

    const tooMany = Array.from({ length: 1001 }, (_, i) => i + 1);
    installs['inst-late'] = { all: tooMany, theirs: tooMany.map((id) => [id, true]) };
    const refused = await callback(`installation_id=inst-late&setup_action=install&code=good-code&state=${encodeURIComponent(await begunState())}`);
    expect([refused.status, await refused.text()]).toEqual([403, expect.stringContaining('Too many repositories')]);
    expect((await connected()).map((x) => x.installationId)).not.toContain('inst-late');
  });

  it('a reinstall on a connected account replaces that account’s connection with the new installation', async () => {
    installs['inst-a2'] = { all: [5], theirs: [[5, true]], account: 'Acct-Inst-A' };
    const res = await callback(`installation_id=inst-a2&setup_action=install&code=good-code&state=${encodeURIComponent(await begunState())}`);
    expect(res.status, await res.clone().text()).toBe(302);
    expect(await connected()).toEqual([{ account: 'Acct-Inst-A', installationId: 'inst-a2' }]);
  });

  it('the state handed out with the install URL also rides in a __Host- cookie, read once and held to the same session check', async () => {
    const begun = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/connect`);
    const setCookie = begun.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^__Host-sb_github_state=[^;]+;.*Path=\/;.*HttpOnly;.*Secure;.*SameSite=Lax/);
    const carried = `__Host-sb_github_state=${/^__Host-sb_github_state=([^;]+)/.exec(setCookie)![1]}`;
    const withCookie = (sub: string, query: string, cookie = carried) =>
      app.request(`/api/github/callback?${query}`, { headers: { cookie: `sb_session=${sub}; ${cookie}` } }, env);

    // Another person's session presenting the carried state is refused as a query state would be.
    expect((await withCookie('sub-stranger', 'installation_id=inst-new&code=good-code')).status).toBe(403);
    // No state in either place: a page, and nothing written.
    const none = await withCookie(OWNER, 'installation_id=inst-new&code=good-code', '');
    expect([none.status, await none.text()]).toEqual([400, expect.stringContaining('not started here')]);
    // A refusal page clears the cookie too.
    const refused = await withCookie(OWNER, 'installation_id=inst-new');
    expect(refused.headers.get('set-cookie')).toMatch(/^__Host-sb_github_state=;.*Max-Age=0/);
    // GitHub returned with neither state nor setup_action: the cookie carries the connect, and is cleared.
    const res = await withCookie(OWNER, 'installation_id=inst-new&code=good-code');
    expect(res.status, await res.clone().text()).toBe(302);
    expect(res.headers.get('set-cookie')).toMatch(/__Host-sb_github_state=;.*Max-Age=0/);
    expect((await connected()).map((x) => x.installationId).sort()).toEqual(['inst-a', 'inst-new']);
  });

  it('with the App’s OAuth client unset, every new connect is refused and the connections already made keep working', async () => {
    delete env.GITHUB_APP_CLIENT_ID;
    delete env.GITHUB_APP_CLIENT_SECRET;
    const state = encodeURIComponent(await begunState());
    for (const query of ['installation_id=inst-new&setup_action=install&code=good-code', 'installation_id=inst-new&setup_action=update', 'installation_id=inst-new']) {
      const res = await callback(`${query}&state=${state}`);
      expect([res.status, await res.text()], query).toEqual([503, expect.stringContaining('GitHub accounts already connected keep working')]);
    }
    expect(userReads).toEqual([]);
    expect(await connected()).toEqual([{ account: 'acct-inst-a', installationId: 'inst-a' }]);
    // The existing connection still lists its repositories and mints its token.
    installations = [];
    const repos = await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repos`);
    expect(await repos.json()).toMatchObject({ connected: true, account: 'acct-inst-a' });
    expect(installations).toEqual(['inst-a']);
  });

  it('a requested install and a change made in GitHub’s own settings write nothing', async () => {
    const requested = await callback('setup_action=request');
    expect([requested.status, await requested.text()]).toEqual([200, expect.stringContaining('Installation requested')]);
    const updated = await callback('installation_id=inst-a&setup_action=update');
    expect([updated.status, updated.headers.get('location')]).toEqual([302, '/apps/new']);
    expect(userReads).toEqual([]);
    expect(await connected()).toEqual([{ account: 'acct-inst-a', installationId: 'inst-a' }]);
  });

  /** #1343 phase 2c: the switch on, with the dashboard's key (another than the directory's, to tell the seals apart). */
  const inScope = () => {
    env.DASHBOARD_GITHUB_IN_SCOPE = 'on';
    env.SECRET_BOX_KEY = Buffer.from(new Uint8Array(32).fill(2)).toString('base64url');
  };
  const scopeHolds = async (ids: string[] = []) =>
    ((await (await host.getScope(owners.get(teamA)!, teamA, dashA)).invoke('dashboard/github-connections', { ids })) as {
      connections: Array<{ id: string; account: string | null; revokedAt: string | null; keyId: string; ciphertext: string }>;
    }).connections;

  it('with the scope holding GitHub, a read copies the directory’s connection in, opens it there, and a revoke reaches it once and for good (#1343 2c)', async () => {
    inScope();
    const res = await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repos`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ connected: true, account: 'acct-inst-a' });
    expect(installations).toEqual(['inst-a']);
    const [held] = await scopeHolds();
    expect(held).toMatchObject({ account: 'acct-inst-a', revokedAt: null });
    // Sealed under the dashboard's key, which opens it to the same installation, bound to its team and connection.
    const box = webCryptoSecretBox('sb1', new Uint8Array(32).fill(2));
    expect(JSON.parse(await box.open(held!))).toEqual({ tenantId: teamA, connectionId: held!.id, secret: { installationId: 'inst-a' } });

    // Revoked in the directory (the rollback copy): the next read carries it into the scope.
    await host.admin.revokeConnection(staff, connectionId.parse(held!.id), { tenantId: teamA });
    expect(await (await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repos`)).json()).toMatchObject({ connected: false });
    // Revoked, its sealed pair is gone from the scope, and a member who names the id reads none.
    expect(await scopeHolds([held!.id])).toEqual([expect.objectContaining({ id: held!.id, revokedAt: expect.any(String), keyId: '', ciphertext: '' })]);
    // A copy read before that revoke, arriving late, does not bring it back.
    await (await host.getScope(owners.get(teamA)!, teamA, dashA)).invoke('dashboard/adopt-github-connections', { rows: [{ ...held!, scopes: [], label: 'GitHub', createdBy: 'x', createdAt: '2026-12-20T10:00:00.000Z', revokedAt: null }] });
    expect(await scopeHolds()).toEqual([]);
  });

  it('with the scope holding GitHub, one team’s sealed copy adopted into another team opens nothing there (#1343 2c)', async () => {
    inScope();
    await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repos`);
    const [fromA] = await scopeHolds();
    await (await host.getScope(owners.get(teamB)!, teamB, dashB)).invoke('dashboard/adopt-github-connections', { rows: [{ ...fromA!, scopes: [], label: 'GitHub', createdBy: 'x' }] });
    installations = [];
    const res = await fromTab(teamB, 'GET', `/api/teams/${teamB}/github/repos?account=acct-inst-a`);
    expect(await res.json()).toMatchObject({ connected: false });
    expect(installations).toEqual([]);
  });

  it('with the scope holding GitHub, more than one page of connections is copied and revoked whole, and a request reads them once (#1343 2c)', async () => {
    inScope();
    const extra = await Promise.all(Array.from({ length: 51 }, (_, i) => connectGithub(teamA, `inst-x${i}`).then(() => `acct-inst-x${i}`)));
    const listed = vi.spyOn(host.admin, 'listConnections');
    expect(await (await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repos`)).json()).toMatchObject({ connected: true, account: 'acct-inst-a' });
    expect(listed).toHaveBeenCalledTimes(1);
    listed.mockRestore();
    expect((await scopeHolds()).length).toBe(52);
    for (const c of await host.admin.listConnections(staff, { tenantId: teamA, vertical: 'dashboard', provider: 'github' })) {
      await host.admin.revokeConnection(staff, c.id, { tenantId: teamA });
    }
    expect(await (await fromTab(teamA, 'GET', `/api/teams/${teamA}/github/repos?account=${extra[50]}`)).json()).toMatchObject({ connected: false });
    expect(await scopeHolds()).toEqual([]);
  });

  it('with the scope holding GitHub, the callback asks the right again: a person whose right was taken while on GitHub connects nothing (#1343 2c)', async () => {
    inScope();
    const admin = principalId.parse(ulid());
    const seatAdmin = { principalId: admin, roleKey: 'admin', node: { tenantId: teamA, scopeId: null } };
    await host.admin.assignRole(staff, seatAdmin);
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-admin', principal: admin, tenantId: teamA, scopeId: dashA });
    const asAdmin = (path: string, method = 'GET') =>
      app.request(path, { method, headers: { cookie: `sb_session=sub-admin; sb_team=${teamA}` } }, env);
    const begun = await asAdmin(`/api/teams/${teamA}/github/connect`, 'POST');
    expect(begun.status, await begun.clone().text()).toBe(200);
    const state = new URL(((await begun.json()) as { url: string }).url).searchParams.get('state')!;

    // Still in the team, as a viewer, so only the right is gone and the session still resolves.
    await host.admin.unassignRole(staff, seatAdmin);
    await host.admin.assignRole(staff, { ...seatAdmin, roleKey: 'viewer' });
    const res = await asAdmin(`/api/github/callback?installation_id=inst-late&code=good-code&state=${encodeURIComponent(state)}`);
    expect(res.status).toBe(403);
    const accounts = (await host.admin.listConnections(staff, { tenantId: teamA, vertical: 'dashboard', provider: 'github' })).map((x) => x.externalAccountRef);
    expect(accounts).toEqual(['acct-inst-a']);
    expect((await scopeHolds()).map((x) => x.account)).toEqual([]);

    // The owner, who still holds the right, connects: the directory and the scope both hold it.
    const own = await fromTab(teamA, 'POST', `/api/teams/${teamA}/github/connect`);
    const ownState = new URL(((await own.json()) as { url: string }).url).searchParams.get('state')!;
    expect((await fromTab(teamA, 'GET', `/api/github/callback?installation_id=inst-new&setup_action=install&code=good-code&state=${encodeURIComponent(ownState)}`)).status).toBe(302);
    expect((await scopeHolds()).map((x) => x.account).sort()).toEqual(['acct-inst-a', 'acct-inst-new']);
  });

  it('repos are listed from the path’s team’s GitHub account', async () => {
    const res = await fromTab(teamB, 'GET', `/api/teams/${teamA}/github/repos`);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ configured: true, connected: true, account: 'acct-inst-a', accounts: ['acct-inst-a'], repos: [] });
    expect(installations).toEqual(['inst-a']);
  });
});
