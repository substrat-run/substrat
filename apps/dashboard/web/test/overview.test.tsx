import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, teamApi, type AccountIntegration, type AppHealthRow, type AppRow, type AuditEntry, type Deployment, type DeploymentVersion } from '../src/lib/api';
import { requestFailed, requestOk } from '@substrat-run/ui/wa';
import { waitingText, waitingVersionOf, waitingVersions } from '../src/lib/waiting-versions';
import { fleetRows } from '../src/lib/fleet-rows';
import { actionWords, attentionRows, errorWords, filterApps, integrationRows, statusSentence } from '../src/lib/overview-status';
import { Overview } from '../src/views/Overview';
import { AppCard } from '../src/components/AppCard';
import { buttons, choose } from './wa';
import { goLive } from '../src/lib/live';
import { settle } from './settle';

const app = (id: string, status: AppRow['status'] = 'active') =>
  ({ id, app_scope_id: id, name: `App ${id}`, vertical_slug: 'todo', status, hostname: null, created_by: 'a@acme.com', created_at: new Date().toISOString() }) as AppRow;
const health = (scopeId: string, state: AppHealthRow['state'], reason = `${state} reason.`) =>
  ({ scopeId, name: `App ${scopeId}`, vertical: 'todo', state, reason, failures: 0, sweepFailures: 0, stale: 0, lastSweepAt: null }) as AppHealthRow;
const provider = (name: string, status: 'active' | 'error' | 'expired' | 'revoked', lastError: string | null = null): AccountIntegration => ({
  provider: name.toLowerCase(),
  name,
  description: '',
  monogram: name.slice(0, 2),
  fields: [],
  connectFlow: null,
  connections: [
    {
      id: `c-${name}`,
      label: 'Production',
      status,
      externalAccountRef: null,
      expiresAt: null,
      lastOkAt: null,
      lastError,
      lastErrorAt: null,
      createdAt: new Date().toISOString(),
      vertical: 'todo',
      apps: [{ scopeId: 'a', name: 'App a' }],
      sweepRuns: [],
    },
  ],
  connectTargets: [],
});
const rows = (apps: AppRow[], h: AppHealthRow[] | null) => fleetRows({ apps, health: h, metrics: null });

describe('statusSentence (#1815)', () => {
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
  const sentences = (s: string) => s.split(/(?<=[.!?])\s+/).filter(Boolean).length;
  const ands = (s: string) => (s.match(/\band\b/g) ?? []).length;

  it('says every app is working only when every verdict is OK', () => {
    const s = statusSentence({ apps: rows([app('a'), app('b')], [health('a', 'ok'), health('b', 'ok')]), healthRead: 'ok', integrations: [provider('Scrive', 'active')] });
    expect(s.headline).toBe('All 2 apps are working.');
    expect(s.detail).toBe('Nothing is failing, overdue or unchecked. The one integration is connected.');
  });

  it('names the one app that needs attention, on the app’s side', () => {
    const s = statusSentence({ apps: rows([app('a'), app('b')], [health('a', 'failing', '3 operation failures recorded.'), health('b', 'ok')]), healthRead: 'ok', integrations: [] });
    expect(s.headline).toBe('Mostly working. App a is failing on the app’s side.');
    expect(s.detail).toBe('App a is failing on the app’s side: 3 operation failures recorded.');
  });

  it('puts an integration in error on its own side, naming it once', () => {
    const s = statusSentence({ apps: rows([app('a')], [health('a', 'ok')]), healthRead: 'ok', integrations: [provider('Fortnox', 'error', 'HTTP 503 from Fortnox: service temporarily unavailable')] });
    expect(s.headline).toBe('Your apps are working, but Fortnox is erroring on its side.');
    expect(s.detail).toBe('HTTP 503, service temporarily unavailable, on Fortnox’s side.');
  });

  it('counts apps when more than one needs attention, keeps one "and", and points at the list', () => {
    const s = statusSentence({
      apps: rows([app('a'), app('b'), app('c'), app('ok'), app('new', 'provisioning')], [health('a', 'failing'), health('b', 'stale'), health('c', 'silent'), health('ok', 'ok')]),
      healthRead: 'ok',
      integrations: [provider('Fortnox', 'error', 'HTTP 503')],
    });
    expect(s.headline).toBe('Mostly working. 3 apps need attention, and Fortnox is erroring on its side.');
    expect(words(s.headline)).toBeLessThanOrEqual(14);
    expect(ands(s.headline)).toBeLessThanOrEqual(1);
    expect(sentences(s.detail)).toBeLessThanOrEqual(2);
    expect(s.detail).toBe('App a is failing on the app’s side: failing reason. 3 more below.');
  });

  it('leaves an installing app out of the sentence', () => {
    const s = statusSentence({ apps: rows([app('a'), app('b'), app('new', 'provisioning')], [health('a', 'failing'), health('b', 'ok')]), healthRead: 'ok', integrations: [] });
    expect(s.headline).toBe('Mostly working. App a is failing on the app’s side.');
    expect(`${s.headline} ${s.detail}`).not.toMatch(/App new|install/);
    const allOk = statusSentence({ apps: rows([app('b'), app('new', 'provisioning')], [health('b', 'ok')]), healthRead: 'ok', integrations: [] });
    expect(allOk.headline).toBe('All 1 app is working.');
    expect(allOk.detail).not.toMatch(/App new|install/);
  });

  it('keeps every read failure in the headline, whatever else there is to say', () => {
    const both = statusSentence({ apps: rows([app('a'), app('boom', 'failed')], null), healthRead: 'failed', integrations: 'failed' });
    expect(both).toEqual({ headline: 'App health and integrations could not be read.', detail: 'No app is reported as working until its health can be read. 1 more below.' });
    const bothNothingKnown = statusSentence({ apps: rows([app('a')], null), healthRead: 'failed', integrations: 'failed' });
    expect(bothNothingKnown).toEqual({ headline: 'App health and integrations could not be read.', detail: 'No app is reported as working until its health can be read.' });
    const integrationsOnly = statusSentence({ apps: rows([app('a'), app('b'), app('c')], [health('a', 'failing'), health('b', 'stale'), health('c', 'ok')]), healthRead: 'ok', integrations: 'failed' });
    expect(integrationsOnly.headline).toBe('Mostly working. 2 apps need attention; integrations could not be read.');
    expect(integrationsOnly.detail).toBe('App a is failing on the app’s side: failing reason. App b is stale on the app’s side: stale reason.');
    const oneApp = statusSentence({ apps: rows([app('a'), app('c')], [health('a', 'silent'), health('c', 'ok')]), healthRead: 'ok', integrations: 'failed' });
    expect(oneApp.headline).toBe('Mostly working. App a is not being checked; integrations could not be read.');
    for (const s of [both, bothNothingKnown, integrationsOnly, oneApp]) {
      expect(words(s.headline)).toBeLessThanOrEqual(14);
      expect(ands(s.headline)).toBeLessThanOrEqual(1);
      expect(sentences(s.detail)).toBeLessThanOrEqual(2);
    }
  });

  it('never claims all-clear when a read failed', () => {
    const noHealth = statusSentence({ apps: rows([app('a')], null), healthRead: 'failed', integrations: [] });
    expect(noHealth.headline).toBe('App health could not be read.');
    expect(noHealth.headline).not.toMatch(/working/);
    const noIntegrations = statusSentence({ apps: rows([app('a')], [health('a', 'ok')]), healthRead: 'ok', integrations: 'failed' });
    expect(noIntegrations.headline).toBe('All 1 app is working; integrations could not be read.');
    expect(sentences(noIntegrations.detail)).toBeLessThanOrEqual(2);
  });
});

describe('attentionRows (#1815)', () => {
  it('lists every app not OK and every connection in trouble, worst first, each with where it leads', () => {
    const r = attentionRows({
      apps: rows([app('ok'), app('stale'), app('silent'), app('failing'), app('boom', 'failed'), app('new', 'provisioning'), app('dunno')], [health('ok', 'ok'), health('stale', 'stale'), health('silent', 'silent'), health('failing', 'failing')]),
      integrations: [provider('Fortnox', 'error', 'HTTP 503'), provider('Scrive', 'active'), provider('Planima', 'expired'), provider('Old', 'revoked')],
    });
    expect(r.map((x) => [x.badge, x.what])).toEqual([
      ['install failed', 'App boom'],
      ['failing', 'App failing'],
      ['error', 'Fortnox'],
      ['stale', 'App stale'],
      ['expired', 'Planima'],
      ['silent', 'App silent'],
      ['unknown', 'App dunno'],
    ]);
    const href = (what: string) => r.find((x) => x.what === what)!.href;
    expect(href('App failing')).toBe('/apps/failing/overview');
    expect(href('App boom')).toBe('/apps/boom/overview');
    expect(href('App stale')).toBe('/observability?app=stale&view=schedules');
    expect(href('App silent')).toBe('/observability?app=silent&view=schedules');
    expect(href('Fortnox')).toBe('/integrations');
    expect(r.find((x) => x.what === 'Fortnox')!.text).toBe('HTTP 503, on Fortnox’s side.');
  });

  it('raises a connection whose sync keeps failing, though its record reads active', () => {
    const stuck = provider('Scrive', 'active');
    stuck.connections[0]!.failing = { since: new Date().toISOString(), attempts: 7, lastSuccessAt: null, reason: 'the sweep did not complete' };
    const [row] = attentionRows({ apps: [], integrations: [stuck] });
    expect(row).toMatchObject({ badge: 'sync failing', status: 'danger' });
    expect(row!.text).toBe('No successful sync on record: 7 failed attempts, the oldest kept from just now. Last: the sweep did not complete');
    expect(integrationRows([stuck])[0]).toMatchObject({ state: 'Sync failing', tone: 'danger' });
  });

  it.each([
    ['sign-in-ended', 'Sign in to DocBox again, and store the new credential here if it gave you one, then press Test connection.'],
    ['approval-needed', 'Approve the access at DocBox, then press Test connection.'],
    ['account-action', 'Sign in at DocBox and do what the account asks for, then press Test connection.'],
  ] as const)('says what a connection waits for a person to do, and since when, and not that the provider is failing (%s)', (code, step) => {
    const waits = provider('DocBox', 'error', 'waits for a person');
    // Its sync has landed nothing for a day too; the step is what ends that.
    waits.connections[0]!.failing = { since: new Date().toISOString(), attempts: 7, lastSuccessAt: null, reason: null };
    waits.connections[0]!.waitsFor = { code, since: new Date(Date.now() - 3 * 86_400_000).toISOString() };
    const [row] = attentionRows({ apps: [], integrations: [waits] });
    expect(row).toMatchObject({ badge: 'waits for a person', status: 'warning', action: 'Integration →' });
    expect(row!.text).toMatch(/^Waiting for a person since 3\s?d/);
    expect(row!.text).toContain(step);
    expect(integrationRows([waits])[0]).toMatchObject({ state: 'Waits for a person', tone: 'warning', text: row!.text });
    expect(statusSentence({ apps: rows([app('ok')], [health('ok', 'ok')]), healthRead: 'ok', integrations: [waits] }).headline).toBe('Your apps are working, but DocBox is waiting for a person.');
  });

  it('says a failing sync in the headline, and that syncs went unchecked, without calling either fine', () => {
    const stuck = provider('Scrive', 'active');
    stuck.connections[0]!.failing = { since: new Date().toISOString(), attempts: 7, lastSuccessAt: null, reason: 'the sweep did not complete' };
    const all = rows([app('a')], [health('a', 'ok')]);
    expect(statusSentence({ apps: all, healthRead: 'ok', integrations: [stuck] }).headline).toBe('Your apps are working, but Scrive’s sync is failing.');
    const unchecked = statusSentence({ apps: all, healthRead: 'ok', integrations: [provider('Scrive', 'active')], syncUnchecked: true });
    expect(unchecked.headline).toBe('All 1 app is working; syncs could not be checked.');
    expect(unchecked.detail).not.toMatch(/unchecked/);
  });

  it('keeps telling an expired credential to reconnect while its sync fails too', () => {
    const stuck = provider('Scrive', 'expired');
    stuck.connections[0]!.failing = { since: new Date().toISOString(), attempts: 7, lastSuccessAt: null, reason: 'the sweep did not complete' };
    const [row] = attentionRows({ apps: [], integrations: [stuck] });
    expect(row).toMatchObject({ badge: 'expired', status: 'warning', action: 'Reconnect →' });
    expect(row!.text).toMatch(/until it is reconnected\. No successful sync on record/);
    expect(integrationRows([stuck])[0]).toMatchObject({ state: 'Expired', text: expect.stringMatching(/reconnect it\. No successful sync/) });
  });

  it('is empty when nothing needs anyone', () => {
    expect(attentionRows({ apps: rows([app('a'), app('n', 'provisioning')], [health('a', 'ok')]), integrations: [provider('Scrive', 'active')] })).toEqual([]);
  });
});

describe('the smaller derivations', () => {
  it('filters apps by name and by status', () => {
    const r = rows([app('a'), app('b'), app('c', 'provisioning')], [health('a', 'ok'), health('b', 'failing')]);
    expect(filterApps(r, '', 'working').map((x) => x.scopeId)).toEqual(['a']);
    expect(filterApps(r, '', 'attention').map((x) => x.scopeId)).toEqual(['b']);
    expect(filterApps(r, 'APP C', 'all').map((x) => x.scopeId)).toEqual(['c']);
  });

  it('reads integration state from the connection record only, worst first', () => {
    const r = integrationRows([provider('Scrive', 'active'), provider('Fortnox', 'error', 'HTTP 503')]);
    expect(r.map((x) => [x.name, x.state, x.text])).toEqual([
      ['Fortnox', 'Error', 'HTTP 503, on Fortnox’s side'],
      ['Scrive', 'Connected', 'not used yet'],
    ]);
  });

  it('takes the provider’s own name out of its error', () => {
    expect(errorWords('Fortnox', 'HTTP 503 from Fortnox: service temporarily unavailable')).toBe('HTTP 503, service temporarily unavailable');
    expect(errorWords('Scrive', 'Scrive: invalid credentials.')).toBe('invalid credentials');
    expect(errorWords('Fortnox', 'timeout')).toBe('timeout');
  });

  it('turns an audit action into words', () => {
    expect([actionWords('bindScopeVersion'), actionWords('assignRole'), actionWords('provisionScope'), actionWords('setHostnameStatus')]).toEqual([
      'bound scope version',
      'assigned role',
      'provisioned scope',
      'set hostname status',
    ]);
  });
});

const v = (id: string, admission: string, schemaChange = false): DeploymentVersion => ({ id, version: `1.0.${id}`, admission, admissionNote: null, deploymentRef: null, schemaChange, origin: null, createdAt: `2026-12-0${id}T10:00:00Z` });
const deployment = (slug: string, versions: DeploymentVersion[], prod: string | null, extra: Partial<Deployment> = {}): Deployment => ({
  slug,
  displaySlug: slug,
  name: `Vertical ${slug}`,
  source: 'cli',
  listed: false,
  versions, // newest first, as the read returns them
  channels: prod ? [{ channel: 'prod', versionId: prod }] : [],
  ...extra,
});

describe('waitingVersions', () => {
  it('lists each app with a version newer than prod, in its state, and leaves out the current ones', () => {
    const rows = waitingVersions(
      [
        // Ready: two admitted past prod; the schema change on the older one is still crossed by the promote.
        deployment('todo', [v('4', 'pending'), v('3', 'admitted'), v('2', 'admitted', true), v('1', 'admitted')], '1'),
        // Review: only a pending push past prod.
        deployment('crm', [v('2', 'pending'), v('1', 'admitted')], '1'),
        // Stalled: prod names 2, the installs still run 1.
        deployment('desk', [v('2', 'admitted'), v('1', 'admitted')], null, { channels: [{ channel: 'prod', versionId: '2', servingVersionId: '1' }] }),
        // Current, and a rejected push that waits for nothing.
        deployment('notes', [v('2', 'rejected'), v('1', 'admitted')], '1'),
        // Never promoted, listed: ready, and the Substrat team moves it.
        deployment('shop', [v('1', 'admitted')], null, { listed: true }),
        // Prod names a version the list does not hold: not ordered, not guessed.
        deployment('ghost', [v('2', 'admitted')], 'gone'),
      ],
      [app('a'), { ...app('b'), vertical_slug: 'crm' }, { ...app('c'), vertical_slug: 'crm' }],
    );
    expect(rows.map((r) => [r.slug, r.state, r.prodVersion, r.version, r.newer, r.schemaChange])).toEqual([
      ['desk', 'stalled', '1.0.1', '1.0.2', 0, false],
      ['todo', 'ready', '1.0.1', '1.0.3', 2, true],
      ['shop', 'ready', null, '1.0.1', 1, false],
      ['crm', 'review', '1.0.1', '1.0.2', 0, false],
    ]);
    // One install opens its Deployments tab; two, or none, open the app across its installs.
    expect(rows.map((r) => r.href)).toEqual(['/verticals/desk', '/apps/a/deployments', '/verticals/shop', '/verticals/crm']);
    const now = Date.parse('2026-12-04T10:00:00Z');
    expect(waitingText(rows[1]!, now)).toBe('Production runs 1.0.1; 1.0.3, pushed yesterday, is ready to promote (2 newer versions).');
    expect(waitingText(rows[2]!, now)).toBe('Not in production yet; 1.0.1, pushed 3d ago, is ready to promote. The Substrat team promotes a listed app.');
    expect(waitingText(rows[3]!, now)).toBe('Production runs 1.0.1. 1.0.2, pushed 2d ago, is waiting for admission before it can be promoted.');
  });
});

describe('waitingVersionOf — production moves to releases alone', () => {
  // A prerelease label, as a PR preview's push names it: `<next>-pr-<n>.<k>`.
  const pre = (id: string, admission: string, label: string, schemaChange = false): DeploymentVersion => ({ ...v(id, admission, schemaChange), version: label });
  it.each<[string, DeploymentVersion[], [string, string, number, boolean] | null]>([
    ['prereleases alone wait for nothing', [pre('3', 'admitted', '1.0.2-pr-12.2', true), pre('2', 'pending', '1.0.2-pr-12.1'), v('1', 'admitted')], null],
    ['a release under newer prereleases is offered, and only it is counted', [pre('4', 'admitted', '1.0.3-pr-7.1'), v('3', 'admitted'), pre('2', 'admitted', '1.0.2-pr-5.1'), v('1', 'admitted')], ['ready', '1.0.3', 1, false]],
    ['a schema change in a crossed prerelease runs with the release', [v('3', 'admitted'), pre('2', 'admitted', '1.0.2-pr-5.1', true), v('1', 'admitted')], ['ready', '1.0.3', 1, true]],
    ['a schema change in a prerelease past the release is not crossed', [pre('4', 'admitted', '1.0.4-pr-9.1', true), v('3', 'admitted'), v('1', 'admitted')], ['ready', '1.0.3', 1, false]],
    ['an admitted prerelease does not stand in for a release still in review', [v('3', 'pending'), pre('2', 'admitted', '1.0.2-pr-5.1', true), v('1', 'admitted')], ['review', '1.0.3', 0, true]],
  ])('%s', (_, versions, expected) => {
    const row = waitingVersionOf(deployment('todo', versions, '1'), [app('a')]);
    expect(row && [row.state, row.version, row.newer, row.schemaChange]).toEqual(expected);
  });
});

describe('Overview page', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    goLive(teamApi('team-a') as never, { retryAfterMs: 1 });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const entry = (id: string, action: string): AuditEntry => ({ id, actor: 'dana@acme.com', action, tenantId: null, scopeId: 'a', vertical: null, before: null, after: null, causedBy: null, at: new Date().toISOString() });
  const render = async () => {
    await act(async () => root.render(<Overview teamId="team-a" apps={[app('a'), app('b')]} teamName="Acme" onCreate={() => {}} onOpen={() => {}} onRetry={() => {}} />));
    await settle();
  };
  const section = (label: string) => container.querySelector(`[aria-label="${label}"]`)!.textContent!;
  const cards = () => [...container.querySelectorAll('a[href*="/observability?app="]')].filter((a) => a.textContent === 'Observe →').map((a) => a.getAttribute('href'));

  it('keeps every section standing when one read fails', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'failing'), health('b', 'ok')] });
    vi.spyOn(api, 'integrations').mockRejectedValue(new Error('down'));
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [entry('1', 'assignRole')], nextCursor: null });
    await render();
    expect(section('Integrations')).toContain('Integrations could not be read.');
    expect(section('Recent activity')).toContain('dana@acme.com assigned role on App a');
    expect(section('Needs attention')).toContain('App a');
    expect(section('Needs attention')).toContain('connection problems are not listed here');
    expect(container.querySelector('[role="status"]')!.textContent).toContain('integrations could not be read.');
    expect(cards()).toHaveLength(2);
  });

  it('says nothing needs attention, rather than hiding the section', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'ok'), health('b', 'ok')] });
    vi.spyOn(api, 'integrations').mockResolvedValue({ providers: [] });
    vi.spyOn(api, 'auditLogAll').mockRejectedValue(new Error('down'));
    await render();
    expect(section('Needs attention')).toContain('Nothing needs attention.');
    expect(section('Recent activity')).toContain('The audit log could not be read.');
    expect(container.querySelector('[role="status"]')!.textContent).toContain('All 2 apps are working.');
  });

  it('ends the walk when an older page fails, composes from what it has, and retries', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'ok'), health('b', 'ok')] });
    vi.spyOn(api, 'integrations').mockResolvedValue({ providers: [] });
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [], nextCursor: null });
    const onLoadMore = vi.fn().mockRejectedValue(new Error('page 2 failed'));
    await act(async () =>
      root.render(<Overview teamId="team-a" apps={[app('a'), app('b')]} teamName="Acme" hasMore onLoadMore={onLoadMore} onCreate={() => {}} onOpen={() => {}} onRetry={() => {}} />),
    );
    await settle();
    const status = () => container.querySelector('[role="status"]')!.textContent!;
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(status()).not.toContain('Reading');
    expect(status()).toContain('All 2 apps read are working.');
    expect(status()).toContain('2 apps read; the rest could not be loaded.');
    expect(section('Needs attention')).toContain('Nothing needs attention.');
    const retry = buttons(container.querySelector('[role="status"]')!).find((b) => b.textContent === 'Retry')!;
    await act(async () => retry.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it('lists the apps waiting for production, and says so when their versions cannot be read', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'ok'), health('b', 'ok')] });
    vi.spyOn(api, 'integrations').mockResolvedValue({ providers: [] });
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [], nextCursor: null });
    const overview = async (versions: Parameters<typeof Overview>[0]['versions']) => {
      await act(async () => root.render(<Overview teamId="team-a" apps={[app('a'), app('b')]} teamName="Acme" onCreate={() => {}} onOpen={() => {}} onRetry={() => {}} versions={versions} />));
      await settle();
    };
    await overview(requestOk([deployment('todo', [v('2', 'admitted', true), v('1', 'admitted')], '1'), deployment('crm', [v('1', 'admitted')], '1')]));
    expect(section('Waiting for production')).toContain('1 app has a newer version than production serves.');
    expect(section('Waiting for production')).toContain('Vertical todo');
    expect(section('Waiting for production')).toContain('schema change');
    expect(section('Waiting for production')).not.toContain('Vertical crm');
    expect(container.querySelector('[aria-label="Waiting for production"] a')!.getAttribute('href')).toContain('/verticals/todo');
    await overview(requestFailed(new Error('down')));
    expect(section('Waiting for production')).toContain('could not be read');
    // A team that pushes no app of its own has nothing to wait for: no card at all.
    await overview(requestOk([]));
    expect(container.querySelector('[aria-label="Waiting for production"]')).toBeNull();
  });

  it('filters the cards by status', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'failing'), health('b', 'ok')] });
    vi.spyOn(api, 'integrations').mockResolvedValue({ providers: [] });
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [], nextCursor: null });
    await render();
    const select = container.querySelector('wa-select[label="Status"]')!;
    await act(async () => choose(select, 'working'));
    expect(cards()).toEqual(['/observability?app=b']);
    await act(async () => choose(select, 'attention'));
    expect(cards()).toEqual(['/observability?app=a&view=failures&hours=24']);
  });
});

describe('AppCard links (#1815)', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    goLive(teamApi('team-a') as never, { retryAfterMs: 1 });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('leaves a modified click to the browser, and takes a plain one in place', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    const onOpen = vi.fn();
    const card = { name: 'App a', verticalLabel: 'Todo', version: '', status: 'active' as const, host: null, updated: 'today', accent: 'red' };
    await act(async () => root.render(<AppCard app={card} onOpen={onOpen} observeHref="/observability?app=a" />));
    const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Observe →')!;
    // A click left to the browser makes jsdom attempt a real navigation and print "Not
    // implemented: navigation" — that line is this test's expected outcome, not a failure.
    const click = (init: MouseEventInit) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      act(() => void link.dispatchEvent(e));
      return e;
    };
    const meta = click({ metaKey: true });
    expect(meta.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(click({ ctrlKey: true }).defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
    const plain = click({});
    expect(plain.defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledWith(null, '', '/observability?app=a');
    expect(onOpen).not.toHaveBeenCalled();
  });
});
