import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type AppRow, type AuditEntry } from '../src/lib/api';
import { adminAction } from '@substrat-run/contracts';
import { actionKeyWords, actionWords, actorOf, entryActorOf, entryDiff, entrySentence, entryVia, filterActivity, filterEntries, groupByDay, WRITTEN_SENTENCES } from '../src/lib/audit-activity';
import { actionWords as overviewActionWords, activityRows } from '../src/lib/overview-status';
import { AuditLog, DEEP_LINK_PAGES } from '../src/views/Audit';
import { button, choose } from './wa';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
// One instant for every fixture that does not set its own. Stamping each entry with the
// clock as it is built made the newest-first order depend on whether a millisecond ticked
// between two `entry()` calls — green locally, red in CI.
const FIXTURE_AT = new Date().toISOString();
const entry = (id: string, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id,
  actor: 'dana@acme.com',
  action: 'assignRole',
  tenantId: null,
  scopeId: 'a',
  vertical: null,
  before: null,
  after: null,
  causedBy: null,
  at: FIXTURE_AT,
  ...over,
});
const appName = (s: string) => (s === 'a' ? 'Acme HR' : null);

describe('audit activity derivations (#1825)', () => {
  it('labels permission intents as requests and keeps them out of confirmed activity', () => {
    const rows = [entry('intent', { after: { operationId: 'one', phase: 'intent' } }), entry('applied', { after: { operationId: 'one', phase: 'applied' } })];
    expect(entrySentence(rows[0]!, appName)).toContain('requested:');
    expect(filterActivity(rows.map((e) => ({ kind: 'action' as const, at: e.at, id: e.id, entry: e })),
      { outcome: 'allowed', kind: 'all', text: '', appName }).map((item) => item.id)).toEqual(['applied']);
  });

  it('the overview uses one activity row per answered permission attempt', () => {
    const attempt = (id: string, operationId: string, phase: string) => entry(id, { after: { operationId, phase } });
    const rows = activityRows([attempt('outcome', 'one', 'applied'), attempt('intent', 'one', 'intent'),
      attempt('pending', 'two', 'intent')], appName);
    expect(rows.map((row) => row.id)).toEqual(['outcome', 'pending']);
    expect(rows[1]!.text).toContain('requested:');
  });
  it('groups consecutive entries by local day, with Today and Yesterday named', () => {
    const now = new Date(2026, 8, 26, 15).getTime();
    const days = groupByDay([entry('1', { at: at(2026, 9, 26, 14) }), entry('2', { at: at(2026, 9, 26, 9) }), entry('3', { at: at(2026, 9, 25) }), entry('4', { at: at(2026, 9, 24) }), entry('5', { at: at(2025, 12, 31) })], now);
    expect(days.map((d) => [d.label, d.items.map((e) => e.id)])).toEqual([
      ['Today · Sat 26 Sep', ['1', '2']],
      ['Yesterday · Fri 25 Sep', ['3']],
      ['Thu 24 Sep', ['4']],
      ['Wed 31 Dec 2025', ['5']],
    ]);
  });

  it('files an actor as a person, a job, or neither', () => {
    expect(actorOf('dana@acme.com')).toMatchObject({ kind: 'person', name: 'dana@acme.com', initials: 'DA' });
    expect(actorOf('alex.ek@acme.com').initials).toBe('AE');
    expect(actorOf('service:control-plane')).toMatchObject({ kind: 'job', name: 'Substrat' });
    expect(actorOf('01JZ00000000000000000000SW')).toMatchObject({ kind: 'job', name: 'Scheduled sweep' });
    expect(actorOf('01JZ00000000000000000000RW')).toMatchObject({ kind: 'job', name: 'Update after a release' });
    expect(actorOf('01JZ000000000000000000DASH')).toMatchObject({ kind: 'job', name: 'Dashboard' });
    // Any other id could be staff or a one-off provisioning id; it is filed under neither.
    expect(actorOf('01J2Q8Z3V9K4W7X2M5N6P7STF1')).toMatchObject({ kind: 'unknown', name: 'Actor 01J2…STF1' });
  });

  it('filters by kind and by text over actor, sentence and app', () => {
    const list = [entry('p'), entry('j', { actor: 'service:control-plane', action: 'bindScopeVersion' }), entry('u', { actor: '01J2Q8Z3V9K4W7X2M5N6P7STF1', scopeId: null })];
    expect(filterEntries(list, { kind: 'person', text: '', appName }).map((e) => e.id)).toEqual(['p']);
    expect(filterEntries(list, { kind: 'job', text: '', appName }).map((e) => e.id)).toEqual(['j']);
    expect(filterEntries(list, { kind: 'all', text: '', appName }).map((e) => e.id)).toEqual(['p', 'j', 'u']);
    expect(filterEntries(list, { kind: 'all', text: 'bound scope', appName }).map((e) => e.id)).toEqual(['j']);
    expect(filterEntries(list, { kind: 'all', text: 'acme hr', appName }).map((e) => e.id)).toEqual(['p', 'j']);
    expect(filterEntries(list, { kind: 'all', text: 'DANA', appName }).map((e) => e.id)).toEqual(['p']);
  });

  it('names the member who received clone access and finds the grant under that person', () => {
    const principal = '01K0ANNANNANNANNANNANNANN1';
    const grant = entry('grant', {
      actor: '01JZ00000000000000000000SV', action: 'issueProjectClone',
      onBehalfOf: { tenantId: 't', principal },
    });
    const personName = (id: string) => id === principal ? 'ann@acme.com' : null;
    expect(entrySentence({ ...grant, after: { phase: 'intent' } }, appName)).toBe('requested read access to clone the source');
    expect(entryActorOf(grant, personName)).toMatchObject({ kind: 'person', name: 'ann@acme.com' });
    expect(filterEntries([grant], { kind: 'person', text: 'ann@', appName, personName })).toEqual([grant]);
  });

  it('names the person a service acted for, with the service beside them (#977)', () => {
    const DASH = '01JZ000000000000000000DASH';
    const ann = '01K0ANNANNANNANNANNANNANN1';
    const onBehalfOf = { principal: ann, tenantId: 't' };
    const personName = (p: string) => (p === ann ? 'ann@acme.com' : null);
    const attributed = entry('a', { actor: DASH, onBehalfOf });
    // The person, not the dashboard: the service is how the act reached the plane.
    expect(entryActorOf(attributed, personName)).toMatchObject({ kind: 'person', name: 'ann@acme.com', initials: 'AN' });
    expect(entryVia(attributed)).toBe('Dashboard');
    // A member the roster cannot name yet is still a person, never the service.
    expect(entryActorOf(attributed)).toMatchObject({ kind: 'person', name: 'Member 01K0…ANN1' });
    // A row that names nobody reads exactly as before.
    const bare = entry('b', { actor: DASH });
    expect(entryActorOf(bare, personName)).toMatchObject({ kind: 'job', name: 'Dashboard' });
    expect(entryVia(bare)).toBeNull();
    // So the People filter finds them, and so does their email.
    expect(filterEntries([attributed, bare], { kind: 'person', text: '', appName, personName }).map((e) => e.id)).toEqual(['a']);
    expect(filterEntries([attributed, bare], { kind: 'all', text: 'ann@', appName, personName }).map((e) => e.id)).toEqual(['a']);
  });

  it('diffs the changed keys, and never reads an unrecorded side as a value', () => {
    expect(entryDiff({ role: 'agent', team: 'x' }, { role: 'lead', team: 'x' })).toEqual([{ key: 'role', before: 'agent', after: 'lead' }]);
    expect(entryDiff(null, { key: 'builder' })).toEqual([{ key: 'key', before: null, after: 'builder' }]);
    expect(entryDiff({ ids: [1] }, { ids: [1, 2] })).toEqual([{ key: 'ids', before: '[1]', after: '[1,2]' }]);
    expect(entryDiff(null, null)).toEqual([]);
    expect(entryDiff('a', 'b')).toEqual([{ key: 'value', before: 'a', after: 'b' }]);
  });

  it('shows a change of type, quoting the string, and skips a value that did not change', () => {
    expect(entryDiff({ n: '1' }, { n: 1 })).toEqual([{ key: 'n', before: '"1"', after: '1' }]);
    expect(entryDiff({ on: 'true' }, { on: true })).toEqual([{ key: 'on', before: '"true"', after: 'true' }]);
    expect(entryDiff({ n: 1, s: 'x' }, { n: 1, s: 'x' })).toEqual([]);
    expect(entryDiff('1', 1)).toEqual([{ key: 'value', before: '"1"', after: '1' }]);
  });

  it('puts every admin action into the past tense', () => {
    expect(actionWords('issueProjectClone')).toBe('received read access to clone the source');
    const same = new Set(['set', 'reset', 'put']);
    for (const v of adminAction.options) {
      if (WRITTEN_SENTENCES.has(v)) continue;
      const words = actionKeyWords(v);
      const out = actionWords(v);
      expect(out, v).not.toMatch(/^admin action:/);
      // No suffix stacked on a past tense ("endeded", "createded").
      expect(out, v).not.toMatch(/eded\b|eed\b/);
      if (!same.has(words[0]!)) expect(out.split(' ')[0], v).not.toBe(words[0]);
      expect(out.split(' ').slice(1), v).toEqual(words.slice(1));
    }
    expect([actionWords('admitVersion'), actionWords('shredSubject'), actionWords('beginImpersonation')]).toEqual(['admitted version', 'shredded subject', 'began impersonation']);
    expect([actionWords('approveStoreDriverRelease'), actionWords('revokeStoreDriverRelease')]).toEqual([
      'approved store driver release', 'revoked store driver release',
    ]);
  });

  it('reads a subject access request as the act it was, from the app it was made in (D-74)', () => {
    expect(entrySentence({ action: 'subjectAccess', scopeId: 'a' }, appName)).toBe('downloaded personal data about one person from Acme HR');
  });

  it('reads a connected folder’s mode change as that, never as a bind (#4315)', () => {
    const change = (phase: string, mode: string) => ({ action: 'bindConnectionScope', scopeId: 'a', after: { phase, mode, connectionId: 'c1' } });
    expect(entrySentence(change('applied', 'read-write'), appName)).toBe('set a connected folder to read and upload on Acme HR');
    expect(entrySentence(change('intent', 'read'), appName)).toBe('requested: set a connected folder to read only on Acme HR');
    expect(entrySentence({ action: 'bindConnectionScope', scopeId: 'a', after: { phase: 'applied', connectionId: 'c1' } }, appName)).toBe('bound connection scope on Acme HR');
  });

  it('leaves an action it does not know untensed, and labelled', () => {
    expect(actionWords('frobnicateScope')).toBe('admin action: frobnicate scope');
    // #2401: a verb named like an Object.prototype key is one it does not know, not Object's.
    expect(actionWords('constructorScope')).toBe('admin action: constructor scope');
    expect(actionWords('constructor')).toBe('admin action: constructor');
  });

  it('is the same wording the Overview uses, and the Overview links to the entry', () => {
    expect(overviewActionWords).toBe(actionWords);
    const [row] = activityRows([entry('01X', { actor: 'service:control-plane' })], appName);
    expect(row).toMatchObject({ who: 'Substrat', text: 'assigned role on Acme HR', href: '/audit?app=a&entry=01X' });
    expect(activityRows([entry('01Y', { scopeId: null })], appName)[0]!.href).toBe('/audit?entry=01Y');
  });
});

describe('Audit page', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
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

  const apps = [{ app_scope_id: 'a', name: 'Acme HR' } as AppRow];
  const render = (entryId: string | null = null) =>
    act(async () => root.render(<AuditLog teamId="team-a" apps={apps} appsComplete scopeId={null} entryId={entryId} onScope={() => {}} />));
  const rows = () => [...container.querySelectorAll('[data-entry-id]')].map((r) => r.getAttribute('data-entry-id'));
  const expanded = () => [...container.querySelectorAll('[aria-expanded="true"]')].map((r) => r.closest('[data-entry-id]')!.getAttribute('data-entry-id'));
  const click = (el: Element) => act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

  it('renders sentences with the actor, the app tag and a count, and filters by kind', async () => {
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [entry('1'), entry('2', { actor: 'service:control-plane', action: 'bindScopeVersion', scopeId: null })], nextCursor: null });
    await render();
    expect(container.textContent).toContain('dana@acme.com assigned role on Acme HR');
    expect(container.textContent).toContain('Substrat bound scope version');
    expect(container.textContent).toContain('Team');
    expect(container.querySelector('[data-testid="audit-count"]')!.textContent).toBe('2 of 2 entries');
    await act(async () => choose(container.querySelector('wa-radio-group[label="Who acted"]')!, 'job'));
    expect(rows()).toEqual(['2']);
    expect(container.querySelector('[data-testid="audit-count"]')!.textContent).toBe('1 of 2 entries');
  });

  it('says from when the log is whole where the entries before it were not read (K-70)', async () => {
    const before = new Date(2026, 9, 1).toISOString();
    const read = vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [entry('1')], nextCursor: null, notRead: { half: 'lake', why: 'failed', before } });
    await render();
    expect(container.querySelector('[data-testid="audit-whole-from"]')!.textContent).toBe(
      `Older entries could not be read: this log is whole from ${new Date(before).toLocaleDateString()} on.`,
    );
    read.mockResolvedValue({ entries: [entry('1')], nextCursor: null });
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.querySelector('[data-testid="audit-whole-from"]')).toBeNull();
  });

  it('reads an attributed row as the person, via the dashboard, and says when staff acted as them (#977)', async () => {
    const ann = '01K0ANNANNANNANNANNANNANN1';
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({
      entries: [
        entry('1', { actor: '01JZ000000000000000000DASH', onBehalfOf: { principal: ann, tenantId: 't' } }),
        entry('2', {
          actor: '01JZ000000000000000000DASH',
          onBehalfOf: { principal: ann, tenantId: 't', impersonation: { session: 's', by: '01K0STAFFSTAFFSTAFFSTAFF01' } },
        }),
      ],
      nextCursor: null,
    });
    await act(async () =>
      root.render(
        <AuditLog teamId="team-a" apps={apps} appsComplete scopeId={null} onScope={() => {}} personName={(p) => (p === ann ? 'ann@acme.com' : null)} />,
      ),
    );
    expect(container.textContent).toContain('ann@acme.com assigned role on Acme HR · via Dashboard');
    expect(container.textContent).toContain('· while staff acted as them');
    await click(container.querySelector('[data-entry-id="1"] [role="button"]')!);
    expect(container.textContent).toContain('On behalf of');
    expect(container.textContent).toContain(ann);
  });

  it('expands an entry in place with its words, the app it touched and the diff', async () => {
    vi.spyOn(api, 'auditLogAll').mockResolvedValue({ entries: [entry('1', { before: { role: 'agent' }, after: { role: 'lead' } })], nextCursor: null });
    await render();
    await click(container.querySelector('[role="button"]')!);
    expect(expanded()).toEqual(['1']);
    expect(container.textContent).toContain('Assigned role');
    expect(container.querySelector('[data-diff-key="role"]')!.textContent).toBe('roleagent → lead');
    expect(container.querySelector('a[href="/apps/a"]')!.textContent).toBe('Acme HR');
  });

  it('opens a deep-linked entry, reading older pages until it is found', async () => {
    const read = vi
      .spyOn(api, 'auditLogAll')
      .mockResolvedValueOnce({ entries: [entry('3'), entry('2')], nextCursor: 'c1' })
      .mockResolvedValueOnce({ entries: [entry('1', { after: { role: 'lead' } })], nextCursor: 'c2' });
    await render('1');
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]!).toEqual(['team-a', { cursor: 'c1' }]);
    expect(rows()).toEqual(['3', '2', '1']);
    expect(expanded()).toEqual(['1']);
    expect(container.textContent).toContain('Load older entries');
  });

  it('stops after a bounded walk and says the entry was not found', async () => {
    const read = vi.spyOn(api, 'auditLogAll').mockImplementation(async (_team, o) => ({ entries: [entry(`e-${o?.cursor ?? 0}`)], nextCursor: `${Number(o?.cursor ?? 0) + 1}` }));
    await render('nope');
    expect(read).toHaveBeenCalledTimes(DEEP_LINK_PAGES);
    expect(container.querySelector('[role="status"]')!.textContent).toContain(`not in the latest ${DEEP_LINK_PAGES} pages`);
    expect(expanded()).toEqual([]);
  });

  it('opens the entry when Load older brings it in after the walk, and says so when the log ends without it', async () => {
    const pages = 2 * DEEP_LINK_PAGES;
    vi.spyOn(api, 'auditLogAll').mockImplementation(async (_team, o) => {
      const i = Number(o?.cursor ?? 0);
      return { entries: [entry(`e-${i}`)], nextCursor: i + 1 < pages ? `${i + 1}` : null };
    });
    const loadOlder = () => button('Load older entries', container);
    const notice = () => container.querySelector('[role="status"]')?.textContent ?? null;

    await render(`e-${DEEP_LINK_PAGES + 1}`);
    expect(notice()).toContain('Load older entries keeps reading');
    await click(loadOlder()!);
    expect(expanded()).toEqual([]);
    expect(notice()).toContain(`latest ${DEEP_LINK_PAGES + 1} pages`);
    await click(loadOlder()!);
    expect(expanded()).toEqual([`e-${DEEP_LINK_PAGES + 1}`]);
    expect(notice()).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await render('nope');
    while (loadOlder()) await click(loadOlder()!);
    expect(notice()).toContain('The linked entry is not in this log.');
    expect(notice()).not.toContain('Load older');
  });
});
