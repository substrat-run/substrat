import { requestOk } from '@substrat-run/ui/wa';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Findings } from '../src/views/Findings';
import { Observability } from '../src/views/Observability';
import { goLive } from '../src/lib/live';
import { teamApi } from '../src/lib/api';
import { ApiError, createClient, type FindingEntry, type FindingRuleEntry } from '../src/lib/api.generated';
import { mockFindingsClient, type FindingsClient } from '../src/lib/mock-findings';
import {
  canSuppress,
  countByStatus,
  draftFor,
  draftReady,
  findingCodePath,
  findingsError,
  inTab,
  mergeFindings,
  countIsExact,
  mayManageFromRole,
  movesFrom,
  REASON_MAX,
  canManageFindings,
  ruleInput,
  tabOf,
} from '../src/lib/findings';
import { OBS_SECTIONS, sectionOf, sectionQuery } from '../src/lib/obs-sections';
import { obsPath } from '../src/lib/router';
import { readObsQuery } from '../src/lib/observability-query';
import { buttons, choose, disabled, type } from './wa';

/** #1748: the Findings inbox — its rules, and the view against the client the plane serves. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const finding = (over: Partial<FindingEntry>): FindingEntry => ({
  id: 'F',
  tenantId: 'T',
  kind: 'recurring',
  subject: 'tickets/create',
  status: 'open',
  regressed: false,
  severity: 'warning',
  title: 'conflict on tickets/create',
  operation: 'tickets/create',
  codes: ['conflict'],
  vertical: null,
  scopeId: null,
  count: 3,
  firstSeen: '2026-10-01T10:00:00.000Z',
  lastSeen: '2026-10-01T11:00:00.000Z',
  lastVersion: null,
  resolvedVersion: null,
  resolvedAt: null,
  resolution: null,
  acknowledgedAt: null,
  ruleId: null,
  evidence: { source: 'ops-failures', fingerprint: 'fp' },
  likelyCause: null,
  ...over,
});

describe('findings, pure', () => {
  it('reads a tab from the URL and falls back to Open', () => {
    expect(tabOf('acked')).toBe('acked');
    expect(tabOf('suppressed')).toBe('suppressed');
    expect(tabOf('bogus')).toBe('open');
    expect(tabOf(undefined)).toBe('open');
  });

  it('sorts a tab most recently seen first and counts every tab', () => {
    const a = finding({ id: 'a', lastSeen: '2026-10-01T10:00:00.000Z' });
    const b = finding({ id: 'b', lastSeen: '2026-10-01T12:00:00.000Z' });
    const c = finding({ id: 'c', status: 'resolved' });
    expect(inTab([a, b, c], 'open').map((e) => e.id)).toEqual(['b', 'a']);
    expect(countByStatus([a, b, c])).toEqual({ open: 2, acked: 0, resolved: 1, suppressed: 0 });
  });

  it('links a code to the finding app and operation, and leaves an unscoped code unlinked', () => {
    expect(findingCodePath(finding({ scopeId: 'scope-a' }), 'conflict')).toBe(
      '/observability?app=scope-a&view=requests&op=tickets%2Fcreate&code=conflict',
    );
    expect(findingCodePath(finding({ scopeId: null }), 'conflict')).toBeNull();
  });

  it('offers the moves the lifecycle allows, and none for a suppressed finding', () => {
    expect(movesFrom('open').map((m) => m.to)).toEqual(['acked', 'resolved']);
    expect(movesFrom('acked').map((m) => m.to)).toEqual(['resolved', 'open']);
    expect(movesFrom('resolved').map((m) => m.to)).toEqual(['open']);
    expect(movesFrom('suppressed')).toEqual([]);
    expect([canSuppress('open'), canSuppress('acked'), canSuppress('resolved'), canSuppress('suppressed')]).toEqual([true, true, false, false]);
  });

  it('#2401: a status from a newer plane, which the inbox has no tab for, is counted in none and offers no move', () => {
    const later = finding({ id: 'z', status: 'snoozed' });
    expect(countByStatus([finding({ id: 'a' }), later])).toEqual({ open: 1, acked: 0, resolved: 0, suppressed: 0 });
    expect(inTab([later], 'open')).toEqual([]);
    expect(movesFrom('snoozed')).toEqual([]);
    expect(canSuppress('snoozed')).toBe(false);
  });

  it('builds the rule body from the set dimensions only, expiring at the chosen distance', () => {
    const d = { ...draftFor(finding({})), code: 'conflict', days: '7', reason: ' known retry storm ' };
    expect(draftReady(d)).toBe(true);
    expect(ruleInput(d, Date.parse('2026-10-01T00:00:00.000Z'))).toEqual({
      kind: 'recurring',
      operation: 'tickets/create',
      code: 'conflict',
      expiresAt: '2026-10-08T00:00:00.000Z',
      reason: 'known retry storm',
    });
  });

  it('refuses a rule that narrows nothing or has no reason', () => {
    const open = finding({ operation: null });
    expect(draftReady({ ...draftFor(open), reason: 'x' })).toBe(true); // the kind still narrows it
    expect(draftReady({ ...draftFor(open), kind: '', reason: 'x' })).toBe(false); // would match everything
    expect(draftReady({ ...draftFor(finding({})), reason: 'x'.repeat(REASON_MAX + 1) })).toBe(false);
    expect(draftReady({ ...draftFor(finding({})), reason: 'x'.repeat(REASON_MAX) })).toBe(true);
    expect(draftReady({ ...draftFor(finding({})), reason: '  ' })).toBe(false);
  });

  it('says what a 403 means for a read and for a change', () => {
    const forbidden = new ApiError(403, 'forbidden', null);
    expect(findingsError(forbidden, 'read')).toMatch(/do not have access/);
    expect(findingsError(forbidden, 'change')).toMatch(/read findings but not change/);
    expect(findingsError(new ApiError(404, 'no', null), 'change', 'rule')).toBe('That rule no longer exists.');
    expect(findingsError(new ApiError(404, 'no', null), 'change')).toBe('That finding no longer exists.');
    expect(findingsError(new ApiError(500, 'boom', null), 'change')).toBe('boom (500)');
    expect(findingsError(new TypeError('x'), 'read')).toMatch(/could not be reached/);
  });

  it('hides actions for a viewer only, and draws them while the role is unknown', () => {
    expect(mayManageFromRole('viewer')).toBe(false);
    expect(mayManageFromRole('member')).toBe(true);
    expect(mayManageFromRole(undefined)).toBe(true);
    // The lookup App makes: this principal's row in the roster.
    const roster = [{ principal: 'p1', role_key: 'viewer' }, { principal: 'p2', role_key: 'member' }, { principal: null, role_key: 'admin' }];
    expect(canManageFindings(roster, 'p1')).toBe(false);
    expect(canManageFindings(roster, 'p2')).toBe(true);
    expect(canManageFindings(roster, 'p3')).toBe(true); // not loaded: drawn, the plane decides
  });

  it('is the fourth Observability child, addressed by ?view=findings&tab=', () => {
    expect(OBS_SECTIONS.map((s) => s.key)).toEqual(['pulse', 'processes', 'logs', 'findings']);
    expect(sectionOf('findings')).toBe('findings');
    expect(readObsQuery('?view=findings&tab=acked')).toMatchObject({ view: 'findings', tab: 'acked' });
    expect(obsPath({ view: 'findings', tab: 'resolved' })).toBe('/observability?view=findings&tab=resolved');
    expect(sectionQuery('?app=A&hours=72&tab=acked', 'findings')).toEqual({ app: 'A', view: 'findings', hours: '72' });
  });
});

describe('Findings view', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const settle = async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  const click = async (el: Element | null | undefined) => {
    expect(el).toBeTruthy();
    await act(async () => {
      (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
  };
  const button = (label: string, within: ParentNode = host) =>
    buttons(within).find((b) => b.textContent?.trim() === label);
  const tab = (prefix: string) => [...host.querySelectorAll('wa-tab')].find((t) => t.textContent?.startsWith(prefix));
  const pickTab = async (prefix: string) => {
    const name = tab(prefix)!.getAttribute('panel');
    await act(async () => void host.querySelector('wa-tab-group')!.dispatchEvent(new CustomEvent('wa-tab-show', { detail: { name } })));
    await settle();
  };
  const row = (id: string) => host.querySelector(`[data-finding="${id}"]`)!;

  function fake(
    entries: FindingEntry[],
    initialRules: FindingRuleEntry[] = [],
    /** The plane's page size, so a test can make a tab longer than one page. */
    pageSize = 100,
  ): FindingsClient & { calls: Record<string, unknown[]> } {
    // Like the plane: `active` keeps the unexpired rules, and a revoke pulls the expiry back to now.
    let rules = initialRules;
    const calls: Record<string, unknown[]> = { set: [], create: [], revoke: [], list: [] };
    const off = { available: false, reason: 'off', disclosure: null, explanation: null, budget: null };
    return {
      calls,
      // A deployment with AI text off (#1749): the rows draw no toggle; ai-text.test.tsx covers it on.
      explanationsStatus: async () => off,
      getFindingExplanation: async () => off,
      writeFindingExplanation: async () => off,
      // Like the plane: narrowed by status, newest first with id breaking a tie, a cursor naming the
      // last row read, and a full page carrying a cursor (pageOf) even when nothing follows it.
      listFindings: async (input) => {
        calls.list!.push(input);
        const all = entries
          .filter((e) => input.status === undefined || e.status === input.status)
          .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen) || (a.id < b.id ? -1 : 1));
        const after = input.cursor === undefined ? 0 : all.findIndex((e) => e.id === input.cursor) + 1;
        const page = all.slice(after, after + pageSize);
        return { available: true, entries: page, nextCursor: page.length >= pageSize ? page[page.length - 1]!.id : null, cut: false };
      },
      listFindingRules: async ({ active }) => ({ entries: active ? rules.filter((r) => Date.parse(r.expiresAt) > Date.now()) : rules }),
      setFindingStatus: async (input) => {
        calls.set!.push(input);
        return { ...entries.find((e) => e.id === input.id)!, status: input.status };
      },
      createFindingRule: async (input) => {
        calls.create!.push(input);
        return { rule: { id: 'R', tenantId: 'T', kind: input.kind ?? null, operation: input.operation ?? null, code: input.code ?? null, subject: input.subject ?? null, expiresAt: input.expiresAt, reason: input.reason, createdBy: 'me', createdAt: 'now' }, suppressed: 2 };
      },
      revokeFindingRule: async (input) => {
        calls.revoke!.push(input);
        const ended = { ...rules.find((r) => r.id === input.ruleId)!, expiresAt: new Date().toISOString() };
        rules = rules.map((r) => (r.id === ended.id ? ended : r));
        return ended;
      },
    };
  }

  // The client the live store reads through. A page is opened with one store, as the app's is (`goLive` once per
  // page load), so a mount with another client opens the page anew; one with the same client draws it again.
  let liveClient: FindingsClient | undefined;
  beforeEach(() => {
    liveClient = undefined;
  });
  const mount = async (client: FindingsClient, tab: Parameters<typeof Findings>[0]['tab'] = 'open', canManage = true, onTab = vi.fn()) => {
    if (client !== liveClient) {
      if (liveClient !== undefined) {
        act(() => root.unmount());
        root = createRoot(host);
      }
      liveClient = client;
      // The live store reads the first pages through the same client the page writes through, as the app's does.
      goLive(client);
    }
    await act(async () => root.render(<Findings client={client} tab={tab} canManage={canManage} nonce={0} onTab={onTab} />));
    await settle();
    return onTab;
  };

  const entries = [
    finding({ id: 'o', title: 'open one', regressed: true, likelyCause: { kind: 'deploy', version: 'v9', reason: 'onset 41 s after rollout' } }),
    finding({ id: 'a', status: 'acked', title: 'acked one' }),
    finding({ id: 'r', status: 'resolved', title: 'resolved one' }),
    finding({ id: 's', status: 'suppressed', title: 'suppressed one', ruleId: 'R1' }),
  ];

  it('shows the tab’s findings with counts, regressed badge and likely cause', async () => {
    await mount(fake(entries));
    expect(host.textContent).toContain('open one');
    expect(host.textContent).not.toContain('acked one');
    expect(host.textContent).toContain('Regressed');
    expect(host.textContent).toContain('onset 41 s after rollout');
    const tabs = [...host.querySelectorAll('wa-tab')].map((b) => b.textContent);
    expect(tabs.some((t) => t?.startsWith('Open'))).toBe(true);
    expect(tabs.some((t) => t?.startsWith('Suppressed'))).toBe(true);
  });

  it('draws a finding code as a filtered requests link', async () => {
    await mount(fake([finding({ id: 'linked', scopeId: 'scope-a' })]));
    const link = [...row('linked').querySelectorAll('a')].find((a) => a.textContent === 'conflict');
    expect(link?.getAttribute('href')).toContain('/observability?app=scope-a&view=requests&op=tickets%2Fcreate&code=conflict');
    expect(link?.getAttribute('title')).toContain('Filtered requests');
  });

  it('#2401: shows a kind, severity, code and likely cause from a newer plane as the plane named them', async () => {
    const newer = finding({
      id: 'n',
      title: 'from a newer plane',
      kind: 'anomaly',
      severity: 'urgent',
      codes: ['teapot'],
      evidence: null,
      likelyCause: { kind: 'config', version: 'v9', reason: 'a setting changed' },
    });
    await mount(fake([newer]));
    const r = row('n');
    expect(r.textContent).toContain('anomaly');
    expect(r.textContent).toContain('urgent');
    expect(r.textContent).toContain('teapot');
    expect(r.textContent).toContain('Likely cause: config v9');
    // Its status is one the inbox knows, so its moves are drawn as for any other.
    expect(button('Acknowledge', r)).toBeTruthy();
    await click(button('Suppress…', r));
    const kinds = document.body.querySelector('wa-select[label="Kind"]');
    expect([...kinds!.querySelectorAll('wa-option')].map((o) => o.textContent)).toEqual(['Any kind', 'anomaly']);
  });

  it('#2401: a kind or severity named like an Object.prototype key is shown as named, not looked up there', async () => {
    await mount(fake([finding({ id: 'p', title: 'prototype-named', kind: 'constructor', severity: 'toString' })]));
    const r = row('p');
    expect(r.textContent).toContain('constructor');
    expect(r.textContent).toContain('toString');
  });

  it('#2401: the default suppress of a finding of a newer kind sends that kind and the code picked, for the plane to judge', async () => {
    const client = fake([finding({ id: 'n', title: 'from a newer plane', kind: 'anomaly', codes: ['teapot'] })]);
    await mount(client);
    await click(button('Suppress…', row('n')));
    await pick('Error code', 'teapot');
    await typeReason('known');
    await click(button('Suppress', document.body));
    expect(client.calls.create![0]).toMatchObject({ kind: 'anomaly', code: 'teapot', operation: 'tickets/create', reason: 'known' });
  });

  it('#2401: a verdict the plane answers in a status the inbox has no tab for leaves the tab, and is no error', async () => {
    const client = fake(entries);
    client.setFindingStatus = async (input) => ({ ...entries.find((e) => e.id === input.id)!, status: 'snoozed' });
    await mount(client);
    await click(button('Acknowledge', row('o')));
    expect(host.textContent).not.toContain('open one');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('asks the parent to switch tab, and renders the one it is given', async () => {
    const onTab = await mount(fake(entries));
    await pickTab('Acked');
    expect(onTab).toHaveBeenCalledWith('acked');
    await mount(fake(entries), 'acked', true, onTab);
    expect(host.textContent).toContain('acked one');
    expect(host.textContent).not.toContain('open one');
  });

  it('acknowledges, resolves and reopens with the status the plane expects, and moves the row', async () => {
    const client = fake(entries);
    await mount(client);
    await click(button('Acknowledge', row('o')));
    expect(client.calls.set).toEqual([{ id: 'o', status: 'acked' }]);
    expect(host.textContent).not.toContain('open one'); // it left the Open tab
    await mount(client, 'resolved');
    await click(button('Reopen', row('r')));
    expect(client.calls.set).toEqual([{ id: 'o', status: 'acked' }, { id: 'r', status: 'open' }]);
    await mount(client, 'acked');
    await click(button('Resolve', row('a')));
    expect(client.calls.set!.at(-1)).toEqual({ id: 'a', status: 'resolved' });
  });

  describe('paging (#2198)', () => {
    const open = (n: number, over: Partial<FindingEntry> = {}) =>
      Array.from({ length: n }, (_, i) =>
        finding({ id: `m${String(i).padStart(3, '0')}`, title: `finding ${i}`, lastSeen: new Date(Date.UTC(2026, 9, 1, 0, 0, 1000 - i)).toISOString(), ...over }),
      );

    it('reads the first page of every tab, each narrowed to its status, and counts a tab whose walk ended', async () => {
      const client = fake(entries);
      await mount(client);
      expect((client.calls.list as { status: string }[]).map((c) => c.status).sort()).toEqual(['acked', 'open', 'resolved', 'suppressed']);
      expect(button('Load more')).toBeUndefined();
      expect(tab('Open')?.textContent).toContain('1');
    });

    it('offers Load more on a tab with more behind it, leaves that tab uncounted, and counts the others', async () => {
      await mount(fake([...open(5), ...entries.slice(1)], [], 3));
      expect(button('Load more')).toBeTruthy();
      expect(host.textContent).toContain('Showing 3');
      expect(host.textContent).not.toContain('Showing the latest');
      const label = (prefix: string) => tab(prefix)?.textContent;
      expect(label('Open')).toBe('Open'); // a floor is not a total: no number
      expect(label('Acked')).toContain('1'); // a tab that fit in one page keeps its exact count
    });

    it('follows that tab’s cursor, appends the next page and ends when the cursor is null', async () => {
      const client = fake(open(7), [], 3);
      await mount(client);
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(3);
      await click(button('Load more'));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(6);
      expect(client.calls.list!.at(-1)).toEqual({ status: 'open', cursor: 'm002' });
      await click(button('Load more'));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(7);
      // The last page was short, so the walk is over: no button, and the tab now carries its exact count.
      expect(button('Load more')).toBeUndefined();
      expect(tab('Open')?.textContent).toContain('7');
      // In the plane's order, oldest last.
      expect([...host.querySelectorAll('[data-finding]')].map((r) => r.getAttribute('data-finding'))).toEqual(
        open(7).map((e) => e.id),
      );
    });

    it('walks only the tab it is on: another tab’s older findings do not ride along', async () => {
      const client = fake([...open(4), ...open(4).map((e) => ({ ...e, id: `a${e.id}`, status: 'acked' as const }))], [], 3);
      await mount(client, 'acked');
      await click(button('Load more'));
      expect(client.calls.list!.at(-1)).toMatchObject({ status: 'acked' });
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(4);
    });

    it('shows a row once when a later page repeats one already loaded, and keeps the newer copy', async () => {
      const rows = open(4);
      const client = fake(rows, [], 2);
      await mount(client);
      // The plane re-sends the boundary row on the next page, changed since.
      const real = client.listFindings;
      client.listFindings = async (i) => {
        const out = await real(i);
        return i.cursor === undefined ? out : { ...out, entries: [{ ...rows[1]!, title: 'finding 1 (seen again)' }, ...out.entries] };
      };
      await click(button('Load more'));
      const ids = [...host.querySelectorAll('[data-finding]')].map((r) => r.getAttribute('data-finding'));
      expect(ids).toEqual([...new Set(ids)]);
      expect(ids).toHaveLength(4);
      expect(host.textContent).toContain('finding 1 (seen again)');
    });

    it('keeps the loaded pages and the cursor when a page fails, says why, and retries the same page', async () => {
      const client = fake(open(5), [], 2);
      await mount(client);
      await click(button('Load more'));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(4);
      const real = client.listFindings;
      client.listFindings = async () => {
        throw new ApiError(502, 'bad gateway', null);
      };
      await click(button('Load more'));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(4); // nothing lost
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('502');
      expect(button('Load more')).toBeTruthy();
      client.listFindings = real;
      await click(button('Load more'));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(5);
      expect(host.querySelector('[role="alert"]')).toBeNull();
    });

    describe('stays current (#4454)', () => {
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      beforeEach(() => {
        // Only the clock the view polls on: `settle` waits on real timers.
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        visibility.mockReturnValue('visible');
      });
      afterEach(() => vi.useRealTimers());

      it('asks again every five minutes while visible, keeps the pages walked, and asks nothing while hidden', async () => {
        const list = open(5);
        const client = fake(list, [], 2);
        await mount(client);
        await click(button('Load more'));
        expect(host.querySelectorAll('[data-finding]')).toHaveLength(4);
        const asked = () => client.calls.list!.length;
        const before = asked();
        // A finding that appeared after the page was opened, newer than all of them.
        list.push(finding({ id: 'zz', title: 'newest', lastSeen: '2026-10-02T00:00:00.000Z' }));
        visibility.mockReturnValue('hidden');
        await later(600_000);
        await settle();
        expect(asked()).toBe(before);
        expect(host.textContent).not.toContain('newest');
        visibility.mockReturnValue('visible');
        await later(300_000);
        await settle();
        // One look is one read of each tab's first page: four tabs.
        expect(asked()).toBe(before + 4);
        expect(host.textContent).toContain('newest');
        // The page "Load more" walked is still there, and so is the button for the rest.
        expect(host.querySelectorAll('[data-finding]')).toHaveLength(5);
        expect(button('Load more')).toBeTruthy();
      });

      it('a status change made while a look is in flight is not put back by the look', async () => {
        const list = open(2);
        const client = fake(list);
        await mount(client);
        // The look's reads were issued before the write and answer after it, with the old status.
        let release!: () => void;
        const real = client.listFindings;
        const gate = new Promise<void>((r) => { release = r; });
        client.listFindings = async (i) => { const page = await real(i); await gate; return page; };
        await later(300_000);
        await click(button('Acknowledge'));
        expect(host.querySelectorAll('[data-finding]')).toHaveLength(1); // moved to the acknowledged tab
        client.listFindings = real;
        await act(async () => release());
        await settle();
        expect(host.querySelectorAll('[data-finding]')).toHaveLength(1);
        expect(host.textContent).not.toContain(list[0]!.title);
      });

      it('says nothing when a refresh fails: the list stays, with no alert', async () => {
        const client = fake(open(2));
        await mount(client);
        client.listFindings = async () => { throw new ApiError(502, 'bad gateway', null); };
        await later(300_000);
        await settle();
        expect(host.querySelectorAll('[data-finding]')).toHaveLength(2);
        expect(host.querySelector('[role="alert"]')).toBeNull();
      });
    });

    it('drops a page that lands after a refresh began, rather than mixing it into the new list', async () => {
      const client = fake(open(5), [], 2);
      await mount(client);
      let release!: () => void;
      const real = client.listFindings;
      client.listFindings = (i) => (i.cursor === undefined ? real(i) : new Promise((resolve) => { release = () => resolve(real(i)); }));
      await click(button('Load more')); // in flight
      client.listFindings = real;
      await act(async () => root.render(<Findings client={client} tab="open" canManage nonce={1} onTab={vi.fn()} />));
      await settle();
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(2); // the fresh first page
      await act(async () => release());
      await settle();
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(2); // the stale page did not land
    });

    it('takes a plane that sends no cursor at all as the end of the walk', async () => {
      const client = fake(open(2));
      const real = client.listFindings;
      client.listFindings = async (i) => {
        const { nextCursor: _drop, ...old } = await real(i);
        return old as Awaited<ReturnType<typeof real>>;
      };
      await mount(client);
      expect(button('Load more')).toBeUndefined();
    });

    it('does not call a page exact when an older control plane cut it: no count, a note, no Load more', async () => {
      const client = fake(open(3), [], 3);
      const real = client.listFindings;
      // The dashboard's `cut`: a plane that predates paging returned a full page it cannot continue.
      client.listFindings = async (i) => ({ ...(await real(i)), nextCursor: null, cut: i.status === 'open' });
      await mount(client);
      expect(button('Load more')).toBeUndefined();
      expect(host.textContent).toContain('Showing the latest 3 findings');
      const label = (prefix: string) => tab(prefix)?.textContent;
      expect(label('Open')).toBe('Open'); // cut: no number
      expect(label('Acked')).toContain('0'); // the twin: an uncut tab keeps its exact count
    });

    it('moves a finding between tabs without disturbing the walk of the others', async () => {
      const client = fake([...open(4), ...entries.slice(1)], [], 3);
      await mount(client);
      await click(button('Acknowledge', row('m000')));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(2); // m000 left; two of the first page remain
      await click(button('Load more'));
      expect(host.querySelectorAll('[data-finding]')).toHaveLength(3);
      await mount(client, 'acked');
      expect(host.querySelector('[data-finding="m000"]')).toBeTruthy();
    });
  });

  describe('the paging rules, pure', () => {
    it('merges by id with the newer copy winning, in the plane’s order', () => {
      const a = finding({ id: 'a', lastSeen: '2026-10-01T10:00:00.000Z' });
      const b = finding({ id: 'b', lastSeen: '2026-10-01T10:00:00.000Z' });
      const c = finding({ id: 'c', lastSeen: '2026-10-01T12:00:00.000Z' });
      const merged = mergeFindings([b, a], [c, { ...a, title: 'newer' }]);
      expect(merged.map((e) => e.id)).toEqual(['c', 'a', 'b']); // tie on lastSeen: id ascending
      expect(merged.find((e) => e.id === 'a')!.title).toBe('newer');
      expect(mergeFindings([], [])).toEqual([]);
    });

    it('calls a count exact only once that tab’s walk has ended', () => {
      const ended = { next: null, cut: false };
      const cursors = { open: { next: 'x', cut: false }, acked: ended, resolved: { next: null, cut: true }, suppressed: ended };
      expect(countIsExact(cursors, 'open')).toBe(false);
      expect(countIsExact(cursors, 'resolved')).toBe(false); // cut: not over, just not walkable
      expect(countIsExact(cursors, 'acked')).toBe(true);
    });
  });

  it('offers a suppressed finding no move', async () => {
    await mount(fake(entries), 'suppressed');
    expect(buttons(row('s'))).toHaveLength(0);
  });

  it('draws no actions when the caller may not manage — and the twin draws them', async () => {
    await mount(fake(entries), 'open', false);
    expect(host.textContent).toContain('open one');
    expect(button('Acknowledge')).toBeUndefined();
    expect(button('Suppress…')).toBeUndefined();
    await mount(fake(entries), 'open', true);
    expect(button('Acknowledge')).toBeTruthy();
    expect(button('Suppress…')).toBeTruthy();
  });

  it('keeps the row and says why when the plane refuses an action', async () => {
    const client = fake(entries);
    client.setFindingStatus = async () => {
      throw new ApiError(403, 'forbidden', null);
    };
    await mount(client);
    await click(button('Resolve', row('o')));
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/read findings but not change/);
    expect(host.textContent).toContain('open one'); // still on the Open tab
  });

  it('says there is no access when the plane refuses the read', async () => {
    const client = fake(entries);
    client.listFindings = async () => {
      throw new ApiError(403, 'forbidden', null);
    };
    await mount(client);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/do not have access/);
    expect(host.textContent).not.toContain('open one');
  });

  it('says the store is not there yet when the read is unavailable', async () => {
    const client = fake(entries);
    client.listFindings = async () => ({ available: false, entries: [], nextCursor: null, cut: false });
    await mount(client);
    expect(host.textContent).toContain('not available on this platform yet');
  });

  it('has an empty state for every tab', async () => {
    await mount(fake([]));
    expect(host.textContent).toContain('No findings');
    await mount(fake([]), 'suppressed');
    expect(host.textContent).toContain('Nothing suppressed');
  });

  it('suppresses with a scoped rule, an expiry and a reason, then reloads', async () => {
    const client = fake(entries);
    await mount(client);
    await click(button('Suppress…', row('o')));
    const confirm = button('Suppress', document.body)!;
    expect(disabled(confirm)).toBe(true); // a reason is required
    await act(async () => type(document.body.querySelector('wa-input[label="Reason"]')!, 'known retry storm'));
    await click(button('Suppress', document.body));
    expect(client.calls.create).toHaveLength(1);
    expect(client.calls.create![0]).toMatchObject({ kind: 'recurring', operation: 'tickets/create', reason: 'known retry storm' });
    expect(Date.parse((client.calls.create![0] as { expiresAt: string }).expiresAt)).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(host.textContent).toContain('2 findings suppressed');
  });

  it('lists the rules on the Suppressed tab and revokes one', async () => {
    const rule: FindingRuleEntry = { id: 'R1', tenantId: 'T', kind: null, operation: 'tickets/create', code: 'conflict', subject: null, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), reason: 'noise', createdBy: 'me', createdAt: 'then' };
    const client = fake(entries, [rule]);
    await mount(client, 'suppressed');
    expect(host.textContent).toContain('conflict on tickets/create');
    await click(button('Revoke rule'));
    expect(client.calls.revoke).toEqual([{ ruleId: 'R1' }]);
    // The visible outcome: the rule leaves the active list instead of lingering as "expired".
    expect(host.textContent).not.toContain('conflict on tickets/create');
    expect(host.textContent).not.toContain('Revoke rule');
  });

  const typeReason = async (text: string) => {
    await act(async () => type(document.body.querySelector('wa-input[label="Reason"]')!, text));
  };
  const pick = async (label: string, value: string) => {
    const sel = document.body.querySelector(`wa-select[label="${label}"]`);
    expect(sel).toBeTruthy();
    await act(async () => choose(sel!, value));
  };
  const rule1: FindingRuleEntry = { id: 'R1', tenantId: 'T', kind: null, operation: 'tickets/create', code: 'conflict', subject: null, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), reason: 'noise', createdBy: 'me', createdAt: 'then' };

  it('keeps the dialog’s confirm disabled while the rule would match everything, and enables it once something narrows it', async () => {
    await mount(fake([finding({ id: 'x', operation: null })]));
    await click(button('Suppress…'));
    await typeReason('why');
    expect(disabled(button('Suppress', document.body)!)).toBe(false); // the kind narrows it
    await pick('Kind', '');
    expect(disabled(button('Suppress', document.body)!)).toBe(true);
    expect(document.body.textContent).toContain('Pick at least one of kind');
    await pick('Error code', 'conflict');
    expect(disabled(button('Suppress', document.body)!)).toBe(false);
  });

  it('sends the kind the dialog shows, and caps the reason at the server’s length', async () => {
    const client = fake(entries);
    await mount(client);
    await click(button('Suppress…', row('o')));
    expect(document.body.querySelector('wa-input[label="Reason"]')!.getAttribute('maxlength')).toBe(String(REASON_MAX));
    await pick('Kind', '');
    await typeReason('why');
    await click(button('Suppress', document.body));
    expect(client.calls.create![0]).not.toHaveProperty('kind');
  });

  it('shows a refused create in the dialog and leaves it open', async () => {
    const client = fake(entries);
    client.createFindingRule = async () => {
      throw new ApiError(403, 'forbidden', null);
    };
    await mount(client);
    await click(button('Suppress…', row('o')));
    await typeReason('why');
    await click(button('Suppress', document.body));
    expect((document.body.querySelector('wa-dialog[label="Suppress matching anomalies"]') as HTMLElement & { open: boolean }).open).toBe(true);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toMatch(/read findings but not change/);
    expect(host.textContent).not.toContain('Rule created');
  });

  const escape = async () => {
    await act(async () => {
      document.body.querySelector('wa-dialog')!.dispatchEvent(new CustomEvent('wa-hide', { cancelable: true }));
    });
    await settle();
  };

  // `wa-dialog` owns the modal, focus inside and focus back, which a browser shows. What is the
  // view's is that the element outlives the close: it only gives focus back as it closes itself.
  it('opens the suppress dialog as a named modal, and Escape closes it with the element kept to give focus back (#2199)', async () => {
    await mount(fake(entries));
    await click(button('Suppress…', row('o')));
    const dialog = document.body.querySelector('wa-dialog') as HTMLElement & { open: boolean };
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('label')).toBe('Suppress matching anomalies');
    await escape();
    expect(dialog.open).toBe(false);
    expect(dialog.isConnected).toBe(true);
  });

  it('keeps the suppress dialog open on Escape while the create is in flight (#2199)', async () => {
    const client = fake(entries);
    client.createFindingRule = () => new Promise(() => {});
    await mount(client);
    await click(button('Suppress…', row('o')));
    await typeReason('why');
    await click(button('Suppress', document.body));
    await escape();
    expect((document.body.querySelector('wa-dialog') as HTMLElement & { open: boolean }).open).toBe(true);
  });

  it('draws no Revoke rule for a non-manager — and the twin does', async () => {
    await mount(fake(entries, [rule1]), 'suppressed', false);
    expect(host.textContent).toContain('conflict on tickets/create');
    expect(button('Revoke rule')).toBeUndefined();
    await mount(fake(entries, [rule1]), 'suppressed', true);
    expect(button('Revoke rule')).toBeTruthy();
  });

  it('keeps the rule listed and says why when the plane refuses a revoke', async () => {
    const client = fake(entries, [rule1]);
    client.revokeFindingRule = async () => {
      throw new ApiError(403, 'forbidden', null);
    };
    await mount(client, 'suppressed');
    await click(button('Revoke rule'));
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/read findings but not change/);
    expect(host.textContent).toContain('conflict on tickets/create');
  });

  it('says what a revoke does to the findings it held', async () => {
    await mount(fake(entries, [rule1]), 'suppressed');
    await click(button('Revoke rule'));
    expect(host.textContent).toContain('stay suppressed until their next occurrence');
  });

  it('names a vanished finding, refreshes, and drops it from the list', async () => {
    const client = fake(entries);
    const list = client.listFindings;
    let gone = false;
    client.listFindings = async (i) => {
      const out = await list(i);
      return gone ? { ...out, entries: out.entries.filter((e) => e.id !== 'o') } : out;
    };
    client.setFindingStatus = async () => {
      gone = true;
      throw new ApiError(404, 'no such finding', null);
    };
    await mount(client);
    await click(button('Resolve', row('o')));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('That finding no longer exists.');
    expect(host.textContent).not.toContain('open one');
  });

  it('keeps the list and the notice when the refresh after a successful create fails', async () => {
    const client = fake(entries);
    const list = client.listFindings;
    let fail = false;
    client.listFindings = async (i) => {
      if (fail) throw new TypeError('offline');
      return list(i);
    };
    client.createFindingRule = async (input) => {
      fail = true;
      return { rule: { ...rule1, ...input, id: 'R9', kind: input.kind ?? null, operation: input.operation ?? null, code: input.code ?? null, subject: input.subject ?? null }, suppressed: 1 };
    };
    await mount(client);
    await click(button('Suppress…', row('o')));
    await typeReason('why');
    await click(button('Suppress', document.body));
    expect(host.textContent).toContain('Rule created. 1 finding suppressed');
    expect(host.textContent).toContain('open one'); // not blanked
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/may be out of date/);
  });

  it('guards each row on its own: a second row finishing does not free or spin the first', async () => {
    const client = fake([finding({ id: 'a', title: 'row a' }), finding({ id: 'b', title: 'row b', lastSeen: '2026-10-01T09:00:00.000Z' })]);
    const waiting: Record<string, () => void> = {};
    client.setFindingStatus = (input) =>
      new Promise((resolve) => {
        waiting[input.id] = () => resolve(finding({ id: input.id, title: `row ${input.id}`, status: input.status }));
      });
    await mount(client);
    const busyOf = (id: string) => button('Acknowledge', row(id))?.hasAttribute('loading');
    await click(button('Acknowledge', row('a')));
    await click(button('Acknowledge', row('b')));
    expect([busyOf('a'), busyOf('b')]).toEqual([true, true]);
    await act(async () => waiting.b!());
    await settle();
    expect(busyOf('a')).toBe(true); // b's finishing did not clear a's guard
    await act(async () => waiting.a!());
    await settle();
    expect(host.textContent).not.toContain('row a');
  });

  it('reads findings and rules from the team the URL names, through Observability (?tab=)', async () => {
    const urls: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      const body = String(url).includes('/findings/rules') ? { entries: [] } : { available: true, entries };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    try {
      goLive(teamApi('T1'));
      const onNav = vi.fn();
      const render = (canManageFindings: boolean) =>
        act(async () =>
          root.render(
            <Observability apps={requestOk([])} query="?view=findings&tab=acked" scopeId={null} view="findings" focusEventType={null} cursor={null} onNav={onNav} teamId="T1" canManageFindings={canManageFindings} />,
          ),
        );
      await render(false);
      await settle();
      expect(host.textContent).toContain('acked one');
      expect(host.textContent).not.toContain('open one');
      expect(button('Resolve')).toBeUndefined(); // the viewer's page
      // One first page per tab, each narrowed to its status (#2198), and the active rules.
      expect(urls.sort()).toEqual([
        // #1749: whether the page draws AI toggles, read once and from the same team.
        '/api/teams/T1/explanations',
        '/api/teams/T1/findings/rules?active=true',
        '/api/teams/T1/findings?status=acked',
        '/api/teams/T1/findings?status=open',
        '/api/teams/T1/findings?status=resolved',
        '/api/teams/T1/findings?status=suppressed',
      ]);
      await pickTab('Resolved');
      expect(onNav).toHaveBeenCalledWith({ view: 'findings', tab: 'resolved' });
      await render(true);
      await settle();
      expect(button('Resolve')).toBeTruthy();
    } finally {
      globalThis.fetch = real;
    }
  });

  it('a Refresh while a read is in flight shows only the newer answer', async () => {
    const client = fake([]);
    const release: Array<() => void> = [];
    let calls = 0;
    // A read is one call per tab; only the Open tab's call carries the finding.
    const perRead = 4;
    const pending: Array<Array<() => void>> = [];
    client.listFindings = ({ status }) => {
      const n = Math.floor(calls++ / perRead) + 1;
      return new Promise((resolve) => {
        (pending[n] ??= []).push(() => resolve({ available: true, entries: status === 'open' ? [finding({ id: `r${n}`, title: `read ${n}` })] : [], nextCursor: null, cut: false }));
        release[n] = () => pending[n]!.forEach((r) => r());
      });
    };
    goLive(client);
    const render = (nonce: number) => act(async () => root.render(<Findings client={client} tab="open" canManage nonce={nonce} onTab={vi.fn()} />));
    await render(0); // read 1 is in flight
    await render(1); // Refresh
    // The store sends its asks on the next task, so wait until each read has been asked before releasing it.
    const asked = (n: number) => act(() => vi.waitFor(() => expect(pending[n]).toHaveLength(perRead)));
    await asked(1);
    // The store asks again once the read in flight has answered, and the page shows only the newer answer.
    await act(async () => release[1]!());
    await settle();
    expect(host.textContent).not.toContain('read 1');
    await asked(2);
    await act(async () => release[2]!());
    await settle();
    expect(host.textContent).toContain('read 2');
    expect(host.textContent).not.toContain('read 1');
  });

  it('works end to end on the preview client', async () => {
    const client = mockFindingsClient();
    await mount(client);
    await click(button('Acknowledge', host.querySelector('[data-finding="F2"]')!));
    const after = (await client.listFindings({})).entries.find((e) => e.id === 'F2');
    expect(after?.status).toBe('acked');
  });
});

describe('the preview client pages like the plane (keyset)', () => {
  it('walks a status by cursor, ties on lastSeen broken by id, each once', async () => {
    const c = mockFindingsClient();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await c.listFindings({ status: 'open', limit: 1, ...(cursor === undefined ? {} : { cursor }) });
      seen.push(...page.entries.map((e) => e.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    // The two open rows share a lastSeen, so the id tiebreak decides; the walk is the unpaged order, no repeats.
    expect(seen).toEqual((await c.listFindings({ status: 'open' })).entries.map((e) => e.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('does not skip a row when the row before the cursor leaves the tab between pages', async () => {
    const c = mockFindingsClient();
    const first = await c.listFindings({ status: 'open', limit: 1 });
    // The offset-paged mock skipped the next row here: the first one left Open, shifting everything up.
    await c.setFindingStatus({ id: first.entries[0]!.id, status: 'acked' });
    const rest = await c.listFindings({ status: 'open', limit: 1, cursor: first.nextCursor! });
    expect(first.entries.map((e) => e.id)).toEqual(['F1']);
    expect(rest.entries.map((e) => e.id)).toEqual(['F2']);
  });
});

describe('the preview client applies a rule like the plane', () => {
  const exp = new Date(Date.now() + 86_400_000).toISOString();
  const statusOf = async (c: FindingsClient) =>
    Object.fromEntries((await c.listFindings({})).entries.map((e) => [e.id, e.status]));

  it('a kind-scoped rule suppresses only that kind', async () => {
    const c = mockFindingsClient();
    const { suppressed } = await c.createFindingRule({ kind: 'drift', expiresAt: exp, reason: 'r' });
    expect(suppressed).toBe(1);
    const s = await statusOf(c);
    expect(s.F2).toBe('suppressed'); // drift
    expect(s.F1).toBe('open'); // recurring
  });

  it('a subject-scoped rule suppresses only that subject, exactly', async () => {
    const c = mockFindingsClient();
    const { suppressed } = await c.createFindingRule({ subject: 'helpdesk/sync-mailbox', expiresAt: exp, reason: 'r' });
    expect(suppressed).toBe(1);
    expect((await statusOf(c)).F2).toBe('suppressed');
    const d = mockFindingsClient();
    expect((await d.createFindingRule({ subject: 'helpdesk/sync', expiresAt: exp, reason: 'r' })).suppressed).toBe(0);
  });

  it('every field a rule carries must match', async () => {
    const c = mockFindingsClient();
    const { suppressed } = await c.createFindingRule({ kind: 'drift', operation: 'helpdesk/assign-ticket', expiresAt: exp, reason: 'r' });
    expect(suppressed).toBe(0); // F1 has the operation but is not drift; F2 is drift but has no operation
  });

  it('an operation+code rule and a rule with no scope behave as before', async () => {
    const c = mockFindingsClient();
    expect((await c.createFindingRule({ operation: 'helpdesk/assign-ticket', code: 'conflict', expiresAt: exp, reason: 'r' })).suppressed).toBe(1);
    const all = mockFindingsClient();
    const s = await all.createFindingRule({ expiresAt: exp, reason: 'r' });
    expect(s.suppressed).toBe(4); // everything but the resolved F4
    expect((await statusOf(all)).F4).toBe('resolved');
  });
});

describe('the generated client the view is built on', () => {
  it('speaks the paths and verbs the plane serves', async () => {
    const seen: { url: string; method: string; body: unknown }[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ available: true, entries: [] }), { status: 200 });
    });
    const client = createClient({ baseUrl: '/api/teams/T1', fetch: fetch as unknown as typeof globalThis.fetch });
    await client.listFindings({});
    await client.setFindingStatus({ id: 'F 1', status: 'acked' });
    await client.createFindingRule({ operation: 'a/b', expiresAt: '2026-10-08T00:00:00.000Z', reason: 'r' });
    await client.revokeFindingRule({ ruleId: 'R1' });
    await client.listFindings({ status: 'open', limit: 50, cursor: 'a b' });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET /api/teams/T1/findings',
      'PUT /api/teams/T1/findings/F%201/status',
      'POST /api/teams/T1/findings/rules',
      'DELETE /api/teams/T1/findings/rules/R1',
      'GET /api/teams/T1/findings?status=open&limit=50&cursor=a+b',
    ]);
    expect(seen[1]!.body).toEqual({ status: 'acked' });
  });
});
