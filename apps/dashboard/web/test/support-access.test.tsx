import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type AppRow, type TraceView } from '../src/lib/api';
import { ApiError } from '../src/lib/api.generated';
import { SUPPORT_GRANT_MAX_DAYS, SUPPORT_GRANT_REACH_BACK_DAYS } from '@substrat-run/contracts';
import { LASTS, REACHES, grantWindow, readInstant } from '../src/lib/support-grants';
import { SupportAccess } from '../src/views/SupportAccess';
import { SupportTrace } from '../src/views/SupportTrace';
import { settle } from './settle';
import { button, disabled, type } from './wa';

/**
 * D-92 Q3: the team gives one app's developer a read of its traces from Settings, and the
 * developer reads a trace under it from the link they were sent.
 */
const client = vi.hoisted(() => ({ listSupportGrants: vi.fn(), giveSupportGrant: vi.fn(), revokeSupportGrant: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/api')>();
  return { ...real, teamApi: () => client };
});

const NOW = Date.parse('2026-12-17T10:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const grant = (over: Partial<Record<string, string | null>>) => ({
  id: 'G-LIVE', tenantId: 'TEAM-A', vertical: 'helpdesk', granteeTenantId: 'TEAM-DEV', readsFrom: iso(NOW - 24 * HOUR), expiresAt: iso(NOW + 24 * HOUR),
  reason: 'Replies are not sending', grantedBy: 'P1', grantedAt: iso(NOW - HOUR), revokedAt: null, revokedBy: null, ...over,
});
const APPS = [{ app_scope_id: 'S1', vertical_slug: 'helpdesk', name: 'Help desk' }, { app_scope_id: 'S2', vertical_slug: 'helpdesk', name: 'Help desk' }] as AppRow[];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const f of Object.values(client)) f.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const access = async (canManage = true) => {
  await act(async () => root.render(<SupportAccess teamId="TEAM-A" apps={APPS} canManage={canManage} now={() => NOW} />));
  await settle();
};

it('hands out a link to an open grant and ends it, and offers neither on an ended one', async () => {
  client.listSupportGrants.mockResolvedValue({ entries: [grant({}), grant({ id: 'G-OLD', expiresAt: iso(NOW - HOUR) }), grant({ id: 'G-ENDED', revokedAt: iso(NOW - HOUR), revokedBy: 'P1' })] });
  client.revokeSupportGrant.mockResolvedValue(grant({ revokedAt: iso(NOW) }));
  await access();

  const live = container.querySelector('[data-grant="G-LIVE"]')!;
  expect(live.textContent).toContain('Open');
  expect(live.textContent).toContain(`${window.location.origin}/support-trace?grantor=TEAM-A&grant=G-LIVE`);
  for (const id of ['G-OLD', 'G-ENDED']) {
    const row = container.querySelector(`[data-grant="${id}"]`)!;
    expect(row.textContent).not.toContain('/support-trace');
    expect(button('End now', row)).toBeUndefined();
  }
  expect(container.querySelector('[data-grant="G-OLD"]')!.textContent).toContain('Expired');
  expect(container.querySelector('[data-grant="G-ENDED"]')!.textContent).toContain('Ended');

  await act(async () => button('End now', live)!.click());
  await settle();
  expect(client.revokeSupportGrant).toHaveBeenCalledWith({ grantId: 'G-LIVE' });
  expect(client.listSupportGrants).toHaveBeenCalledTimes(2);
});

it('gives the picked app a grant reaching back and lasting the default 24 hours, once a reason is written', async () => {
  client.listSupportGrants.mockResolvedValue({ entries: [] });
  client.giveSupportGrant.mockResolvedValue(grant({}));
  await access();
  expect(container.textContent).toContain('No app\'s developer has been given access.');

  const give = button('Give access')!;
  expect(disabled(give)).toBe(true);
  await act(async () => type(container.querySelector('wa-textarea')!, 'Replies are not sending'));
  expect(disabled(button('Give access')!)).toBe(false);
  await act(async () => button('Give access')!.click());
  await settle();

  expect(client.giveSupportGrant).toHaveBeenCalledWith({
    vertical: 'helpdesk', reason: 'Replies are not sending', readsFrom: iso(NOW - 24 * HOUR), expiresAt: iso(NOW + 24 * HOUR),
  });
  expect(client.listSupportGrants).toHaveBeenCalledTimes(2);
});

it('asks a member to find an owner or admin, and reads nothing', async () => {
  await access(false);
  expect(container.textContent).toContain('Ask a team owner or admin');
  expect(client.listSupportGrants).not.toHaveBeenCalled();
});

const VIEW: TraceView = {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736', since: iso(NOW - 5 * 60_000), until: iso(NOW + HOUR),
  hops: [{ kind: 'operation', at: iso(NOW), app: 'helpdesk', scopeId: 'S9', name: 'helpdesk/reply', result: 'error', outcome: '500', status: null, durationMs: 40, invocationId: 'CALL1', parentInvocationId: null }],
  awaiting: [], sources: { logs: { state: 'read', detail: null }, lake: { state: 'not-permitted', detail: null }, broker: { state: 'read', detail: null } }, incomplete: false,
};

it('reads the trace under the grant the link names, at the time typed, and shows only what came back', async () => {
  const read = vi.spyOn(api, 'supportTrace').mockResolvedValue({ grant: { id: 'G-LIVE', tenantId: 'TEAM-A', vertical: 'helpdesk', readsFrom: iso(NOW - 24 * HOUR), expiresAt: iso(NOW + 24 * HOUR) }, trace: VIEW });
  await act(async () => root.render(<SupportTrace teamId="TEAM-DEV" grantorTeamId="TEAM-A" grantId="G-LIVE" canRead />));
  expect(disabled(button('Read the trace')!)).toBe(true);

  const [trace, at] = [...container.querySelectorAll('wa-input')];
  await act(async () => {
    type(trace!, ' 4BF92F3577B34DA6A3CE929D0E0E4736 ');
    type(at!, '2026-12-17 10:00');
  });
  await act(async () => button('Read the trace')!.click());
  await settle();

  expect(read).toHaveBeenCalledWith('TEAM-DEV', 'TEAM-A', 'G-LIVE', VIEW.traceId, NOW);
  expect(document.body.textContent).toContain('helpdesk/reply');
  expect(document.body.textContent).toContain("only helpdesk's hops are shown");
});

it('says what the plane refused', async () => {
  vi.spyOn(api, 'supportTrace').mockRejectedValue(new ApiError(403, 'The support grant has expired.', null));
  await act(async () => root.render(<SupportTrace teamId="TEAM-DEV" grantorTeamId="TEAM-A" grantId="G-LIVE" traceId={VIEW.traceId} at="2026-12-17T10:00:00Z" canRead />));
  await act(async () => button('Read the trace')!.click());
  await settle();
  expect(document.body.textContent).toContain('The support grant has expired.');
});

it('asks a member of the developer team to find an owner or admin, and offers no read', async () => {
  const read = vi.spyOn(api, 'supportTrace');
  await act(async () => root.render(<SupportTrace teamId="TEAM-DEV" grantorTeamId="TEAM-A" grantId="G-LIVE" traceId={VIEW.traceId} at="2026-12-17T10:00:00Z" canRead={false} />));
  expect(container.textContent).toContain('Ask a team owner or admin to read this trace');
  expect(button('Read the trace')).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it('keeps the longest picks inside the plane’s limits for a server clock a little after or before the browser’s', () => {
  // The kernel's `assertSupportGrantWindow`, judged at the server's `at` with the contracts' limits.
  const DAY = 24 * HOUR;
  const reach = REACHES.at(-1)!.value;
  const lasts = LASTS.at(-1)!.value;
  const w = grantWindow(NOW, reach, lasts);
  for (const skew of [2_000, -2_000, 5 * 60_000, -5 * 60_000]) {
    const at = NOW + skew;
    expect(Date.parse(w.readsFrom), `${skew}`).toBeGreaterThanOrEqual(at - SUPPORT_GRANT_REACH_BACK_DAYS * DAY);
    expect(Date.parse(w.expiresAt), `${skew}`).toBeLessThanOrEqual(at + SUPPORT_GRANT_MAX_DAYS * DAY);
  }
});

it('reads a time with no zone as UTC and refuses one that is not a time', () => {
  expect(readInstant('2026-12-17 10:00')).toBe(NOW);
  expect(readInstant('2026-12-17T11:00:00+01:00')).toBe(NOW);
  expect(readInstant('yesterday')).toBeNull();
});
