import { afterEach, describe, expect, it, vi } from 'vitest';
import { installApp, updateInstall } from '../src/install.js';

/**
 * #4599: `substrat install` and `substrat update` against a stubbed control plane — what each sends,
 * and how a refusal that needs the person's answer is put to them.
 */
const SCOPE = '01K00000000000000000000001';
const OTHER = '01K00000000000000000000002';
const auth = { controlPlaneUrl: 'http://cp', header: { authorization: 'Bearer t' }, tenantId: 'T1' };
const row = { app_scope_id: SCOPE, name: 'Todo', vertical: 'acme/todo', hostname: 'todo-acme.global.substrat.run', status: 'active', ownerSeat: 'reserved', problems: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, body: object) => new Response(JSON.stringify({ status, ...body }), { status, headers: { 'content-type': 'application/problem+json' } });

describe('substrat install and update (#4599)', () => {
  const orig = globalThis.fetch;
  let calls: { url: string; body: unknown }[];
  const answer = (respond: (url: string) => Response) => {
    calls = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body as string) : undefined });
      return respond(url);
    }) as unknown as typeof fetch;
  };
  afterEach(() => {
    globalThis.fetch = orig;
    vi.restoreAllMocks();
  });

  it('does not claim the first sign-in gets ownership after a resumed binding', async () => {
    answer(() => json({ ...row, ownerSeat: 'unknown' }, 201));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await installApp({ ...auth, slug: 'todo', config: [], use: [], json: false });
    const output = log.mock.calls.flat().join(' ');
    expect(output).toContain('reservation could not be verified');
    expect(output).not.toMatch(/first person|sign in first|waits for your sign-in/);
  });

  it('sends the settings and the contract choices, and prints the app row with --json', async () => {
    answer(() => json(row, 201));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await installApp({ ...auth, slug: 'todo', config: ['GREETING=a=b'], use: ['@acme/shop.hooks@1=' + OTHER], peopleMaster: SCOPE, json: true });
    expect(calls).toEqual([{
      url: 'http://cp/tenants/T1/installs',
      body: { vertical: 'todo', config: { GREETING: 'a=b' }, peopleMaster: SCOPE, uses: { '@acme/shop.hooks@1': OTHER } },
    }]);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual(row);
  });

  it('puts a choice it was not given to the person: the flag, then the installs it may name', async () => {
    answer(() => problem(409, {
      detail: "'acme/todo' takes its people from 'people', which this workspace has 2 installs of: pass --people-master <scopeId>, …",
      reason: 'choice_needed', field: 'peopleMaster', candidates: [{ scopeId: SCOPE, name: 'Sales' }, { scopeId: OTHER, name: 'Support' }],
    }));
    const refused = installApp({ ...auth, slug: 'todo', config: [], use: [], json: false });
    await expect(refused).rejects.toThrow(/--people-master <scopeId>[\s\S]*01K00000000000000000000001 {2}Sales\n {2}01K00000000000000000000002 {2}Support/);
  });

  it('refuses a malformed setting before calling anything', async () => {
    answer(() => json(row, 201));
    await expect(installApp({ ...auth, slug: 'todo', config: ['GREETING'], use: [], json: false })).rejects.toThrow(/--config takes KEY=VALUE/);
    expect(calls).toEqual([]);
  });

  it('resolves the home by slug even when child scopes and copies share its vertical', async () => {
    const base = { status: 'active', vertical: 'acme/todo', forkedFrom: null, kind: 'scope', parentScopeId: null };
    const entries = [
      { ...base, id: SCOPE, scopeType: 'home' },
      { ...base, id: OTHER, parentScopeId: SCOPE },
      { ...base, id: OTHER, scopeType: 'child' },
      { ...base, id: OTHER, kind: 'preview' },
      { ...base, id: OTHER, forkedFrom: SCOPE },
    ];
    answer((url) => url.endsWith('/update') ? json({ app_scope_id: SCOPE, updated: false }) : json({ entries, nextCursor: null }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await updateInstall({ ...auth, target: 'todo', snapshot: false, ackExportBreak: false, json: true });
    expect(calls.at(-1)?.url).toBe(`http://cp/tenants/T1/installs/${SCOPE}/update`);
  });

  it('updates the one live install of an app, and refuses to pick among several', async () => {
    const scopes = (n: number) => ({ entries: [SCOPE, OTHER].slice(0, n).map((id) => ({ id, name: id.slice(-1), status: 'active', vertical: 'acme/todo', forkedFrom: null })), nextCursor: null });
    let installs = 1;
    answer((url) => (url.includes('/installs/') ? json({ app_scope_id: SCOPE, updated: true, version: '1.1', previousVersion: '1.0', hostname: null }) : json(scopes(installs))));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await updateInstall({ ...auth, target: 'todo', snapshot: true, ackExportBreak: false, json: false });
    expect(calls.at(-1)).toEqual({ url: `http://cp/tenants/T1/installs/${SCOPE}/update`, body: { snapshot: true } });

    installs = 2;
    await expect(updateInstall({ ...auth, target: 'todo', snapshot: false, ackExportBreak: false, json: false })).rejects.toThrow(/2 installs of 'todo'/);
    expect(calls.filter((c) => c.url.endsWith('/update'))).toHaveLength(1);
  });

  it('refuses an update that breaks another app with the apps it breaks, and the flag that moves it anyway', async () => {
    answer(() => problem(409, {
      detail: 'the bind drops 1 exported event type that 1 app here imports',
      exportBreaks: { affected: [{ tenantId: 'T1', scopeId: OTHER, vertical: 'acme/desk', type: 'todo.item-done', schemaVersion: 1 }] },
    }));
    await expect(updateInstall({ ...auth, target: SCOPE, snapshot: false, ackExportBreak: false, json: false })).rejects.toThrow(/acme\/desk[\s\S]*--ack-export-break/);
  });
});
