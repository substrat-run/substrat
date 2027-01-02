/**
 * D-84: Notes inside Todo, from install to removal, over HTTP alone: the platform's calls with the platform's
 * secret, and two people with a session at Todo, whose screens' routes read and write the notes.
 */
import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { PLATFORM_PLUGINS_KEY, PLUGIN_SCOPE_BINDING, pluginSetting, principalId, scopeId, tenantId, type PrincipalId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { NOTEPAD_CONTRACT } from '../../spec/model.js';

interface Directory {
  authWiring(scopeId: string): Promise<{ sessionSecret: string }>;
  getScopeConfig(scopeId: string): Promise<Record<string, string>>;
  setScopeConfig(scopeId: string, entries: { key: string; value: string }[]): Promise<void>;
}
const e = env as unknown as { AUTH: DurableObjectNamespace; PLATFORM_SECRET: string; ROUTER_SECRET: string } & Record<typeof PLUGIN_SCOPE_BINDING, DurableObjectNamespace>;
const PLUGIN = 'notes@0';
const NOTES = '/api/plugins/notes/notes';

interface Answer {
  status: number;
  body: any;
}
const answered = async (res: Response): Promise<Answer> => ({ status: res.status, body: await res.json() });
const platform = async (path: string, body?: object): Promise<Answer> =>
  answered(
    await SELF.fetch(`https://todo.test/internal/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );

/** A session as Todo's own sign-in would set it: signed with the key its directory keeps. */
async function session(secret: string, sub: string): Promise<string> {
  const text = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
  const now = Math.floor(Date.now() / 1000);
  const signed = `${text({ alg: 'HS256' })}.${text({ sub, email: `${sub}@acme.test`, email_verified: true, name: sub, iat: now, exp: now + 3600 })}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signed)));
  return `sb_session=${signed}.${btoa(String.fromCharCode(...mac)).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_')}`;
}

/** Todo with its owner and one member, and Notes inside it, which the owner may use. */
async function world() {
  const [t, home, notes] = [tenantId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  const at = { tenantId: t, scopeId: home };
  expect((await platform('provision', { ...at, owner: ulid() })).status).toBe(201);
  const auth = { mode: 'oidc', issuer: 'https://issuer.invalid', clientId: 'todo', clientSecret: 'unused' };
  expect((await platform('configure', { ...at, entries: [{ key: 'substrat:auth', value: JSON.stringify(auth) }] })).status).toBe(200);
  const { sessionSecret } = await (e.AUTH.get(e.AUTH.idFromName(t)) as unknown as Directory).authWiring(home);
  const as = async (sub: string) => {
    const cookie = await session(sessionSecret, sub);
    return async (path: string, body?: object, method = body ? 'POST' : 'GET'): Promise<Answer> =>
      answered(
        await SELF.fetch(`https://todo.test${path}`, {
          method,
          headers: { 'x-substrat-tenant': t, 'x-substrat-scope': home, 'x-substrat-router': e.ROUTER_SECRET, cookie, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );
  };
  const [owner, member] = [await as('owner'), await as('member')];
  const ownerId = principalId.parse((await owner('/api/me')).body.principal);
  const list = (await owner('/api/lists', { name: 'Groceries' })).body;
  expect((await owner(`/api/lists/${list.id}/invites`, { email: 'member@acme.test' })).status).toBe(200);
  const memberId = principalId.parse((await member('/api/me')).body.principal);
  const access = async (who: PrincipalId, may: boolean) => expect((await owner(`/api/members/${who}/plugin-access`, may ? {} : undefined, may ? 'POST' : 'DELETE')).status).toBe(200);
  await access(ownerId, true);
  const ref = { tenantId: t, scopeId: notes, home, plugin: PLUGIN };
  const install = (over: object = {}) => platform('plugins/provision', { ...ref, app: 'todo', contracts: [NOTEPAD_CONTRACT], resolve: 'todo/resolve-person', ...over });
  expect(await install()).toMatchObject({ status: 201, body: { scopeId: notes, plugin: PLUGIN } });
  const texts = async (who = owner) => {
    const read = await who(NOTES);
    return read.status === 200 ? (read.body.entries as { text: string }[]).map((n) => n.text).sort() : read.status;
  };
  const write = async (text: string, who = owner) => (await who(NOTES, { text })).status;
  return { home, notes, at, owner, member, ownerId, memberId, access, ref, install, texts, write };
}

const carried = globalThis as unknown as Record<symbol, unknown>;
const PLUGINS = carried[Symbol.for(PLATFORM_PLUGINS_KEY)];
afterEach(() => {
  carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = PLUGINS;
});

describe('Notes inside Todo', () => {
  it('is written and read by the person signed in to Todo, as long as Todo says they may', async () => {
    const { owner, member, ownerId, memberId, access, texts, write, notes } = await world();
    expect(await owner(NOTES, { text: 'milk is out' })).toMatchObject({ status: 200, body: { author_id: ownerId, text: 'milk is out' } });
    expect((await owner('/api/plugins/notes/item-notes')).body).toEqual({ entries: [], capped: false });

    expect([await texts(member), await write('not mine to write', member)]).toEqual([403, 403]);
    await access(memberId, true);
    expect(await member(NOTES, { text: 'bought some' })).toMatchObject({ status: 200, body: { author_id: memberId } });
    await access(memberId, false);
    expect(await texts(member)).toBe(403);
    expect(await texts()).toEqual(['bought some', 'milk is out']);

    // Nothing of it runs but these calls: its object has no wake set.
    const object = e[PLUGIN_SCOPE_BINDING].get(e[PLUGIN_SCOPE_BINDING].idFromName(notes));
    expect(await runInDurableObject(object, (_instance, state) => state.storage.getAlarm())).toBeNull();
  });

  it("keeps its notes when Todo's data is loaded back, and is copied and loaded back by itself", async () => {
    const { at, home, notes, ref, install, texts, write } = await world();
    const todo = (await platform(`export?scopeId=${home}`)).body;
    await write('first');
    expect((await platform('restore', { ...at, tables: todo })).status).toBe(200);
    expect(await texts()).toEqual(['first']);

    const copy = (await platform('plugins/export', ref)).body;
    expect(copy.version, 'the version of Notes whose data it is').toMatch(/^0\.\d+\.\d+$/);
    await write('second');
    // A load is held to the store as the removal before it left it, so one that lands after another's is refused.
    const { marker } = (await platform('plugins/remove', ref)).body;
    const load = () => platform('plugins/restore', { ...ref, tables: copy.tables, expect: marker });
    expect((await load()).status).toBe(200);
    expect((await install({ existing: true })).status).toBe(201);
    await write('after');
    expect((await load()).status, 'late').toBe(412);
    expect(await texts()).toEqual(['after', 'first']);
    expect((await platform('plugins/restore', { ...ref, tables: copy.tables })).status).toBe(200);
    expect(await texts(), 'shut until it is bound again').toBe(403);
    expect((await install({ existing: true })).status).toBe(201);
    expect(await texts()).toEqual(['first']);
  });

  it('is removed with its data kept, comes back with it, and is deleted only once it is out', async () => {
    const { at, notes, ref, install, texts, write } = await world();
    await write('kept');
    const record = (await (e.AUTH.get(e.AUTH.idFromName(at.tenantId)) as unknown as Directory).getScopeConfig(at.scopeId))[pluginSetting(PLUGIN)]!;
    expect((await platform('plugins/delete-scope', ref)).status).toBe(409);
    expect((await platform('plugins/remove', ref)).body).toEqual({ removed: true, unbound: true, marker: { loadStamp: null, revision: expect.any(String) } });
    // The contract is no longer answered here, so the call goes the way to another app, which needs more than this session.
    expect(await texts()).toBe(401);
    // And the plugin's own scope refuses its old home, whatever that home's settings say.
    await (e.AUTH.get(e.AUTH.idFromName(at.tenantId)) as unknown as Directory).setScopeConfig(at.scopeId, [{ key: pluginSetting(PLUGIN), value: record }]);
    expect(await texts()).toBe(403);
    await install({ existing: true });
    expect(await texts()).toEqual(['kept']);

    await platform('plugins/remove', ref);
    expect((await platform('plugins/delete-scope', ref)).status).toBe(200);
    expect((await platform(`plugins/state?scopeId=${notes}&plugin=${PLUGIN}`)).body).toMatchObject({ plugin: PLUGIN, deleted: true });
    expect((await install()).status, 'a deleted scope is not opened again').toBe(409);
  });

  it("answers for a person's data and erases it, inside or taken out, and only under its own home and script", async () => {
    const { ref, home, notes, install, write, ownerId } = await world();
    const other = await world();
    await write('kept');
    // Notes keys no event to a person, so its one event is made to name one, through the plugin's own copy.
    const who = ulid();
    const copy = (await platform('plugins/export', ref)).body.tables as { name: string; columns: string[]; rows: unknown[][] }[];
    const outbox = copy.find((table) => table.name === '_substrat_outbox')!;
    for (const [column, value] of [['subject_id', who], ['pii_class', 'pseudonymous']] as const) outbox.rows[0]![outbox.columns.indexOf(column)] = value;
    expect((await platform('plugins/restore', { ...ref, tables: copy })).status).toBe(200);
    await install({ existing: true });
    const read = async () => (await platform('plugins/read-subject', { ...ref, subjectId: who })).body;
    const erase = (over: object = {}) => platform('plugins/redact-subject', { ...ref, subjectId: who, ...over });

    // What the access page says of such a module: its records are not in the copy, what its history says is.
    expect(await read()).toMatchObject({
      undeclared: [expect.stringMatching(/notes/)],
      records: [],
      events: [{ type: 'notes.note-added', payload: { author_id: ownerId } }],
    });
    for (const wrong of [{ home: other.home }, { tenantId: other.at.tenantId }, { tenantId: other.at.tenantId, home: other.home }]) expect((await erase(wrong)).status).toBe(409);
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = {};
    expect((await erase()).status, 'never an answer that it holds nothing').toBe(503);
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = PLUGINS;

    await platform('plugins/remove', ref);
    // Notes does not say which of its rows are a person's, and the answer says that.
    expect(await erase()).toMatchObject({ status: 200, body: { events: 1, vertical: { remaining: { undeclared: [expect.stringMatching(/notes/)] } } } });
    expect((await read()).events).toEqual([expect.objectContaining({ payload: null })]);
    // The app's own scope was asked nothing by either.
    expect((await platform('redact-subject', { scopeId: home, subjectId: who })).body).toMatchObject({ events: 0 });
  });

  it('is put back as the directory records it with every reconcile, and an install names the version that was reviewed', async () => {
    const { at, notes, install, texts, write } = await world();
    await write('kept');
    const settings = e.AUTH.get(e.AUTH.idFromName(at.tenantId)) as unknown as Directory;
    const recorded = { plugin: PLUGIN, scopeId: notes, app: 'todo', contracts: [NOTEPAD_CONTRACT], resolve: 'todo/resolve-person' };
    const reconcile = (plugins?: object[]) => platform('reconcile', { ...at, ...(plugins ? { plugins } : {}) });

    await settings.setScopeConfig(at.scopeId, [{ key: pluginSetting(PLUGIN), value: '' }]);
    expect((await reconcile([{ ...recorded, state: 'installed' }])).status).toBe(200);
    expect(await texts()).toEqual(['kept']);
    expect((await reconcile()).status).toBe(200);
    expect(await texts(), 'a platform that sends no plugins changes none').toEqual(['kept']);
    // An install that has not finished is its own to finish: neither shut here nor, below, opened.
    expect((await reconcile([{ ...recorded, state: 'installing' }])).status).toBe(200);
    expect(await texts()).toEqual(['kept']);
    expect((await reconcile([{ ...recorded, state: 'removed' }])).status).toBe(200);
    expect((await reconcile([{ ...recorded, state: 'installing' }])).status).toBe(200);
    expect((await settings.getScopeConfig(at.scopeId))[pluginSetting(PLUGIN)]).toBe('');

    // One its script cannot open is the plugin's trouble: the app's own reconcile is done.
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = {};
    expect((await reconcile([{ ...recorded, state: 'installed' }])).status).toBe(200);
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = PLUGINS;
    expect((await install({ version: '99.0.0', existing: true })).status).toBe(409);
    expect(await texts()).toBe(401);
  });

  it('is removed and deleted only under its own home and tenant, whether the script carries it or not', async () => {
    const { ref, texts, write } = await world();
    const other = await world();
    await write('kept');
    const wrong = [{ ...ref, home: other.home }, { ...ref, home: scopeId.parse(ulid()) }, { ...ref, tenantId: other.at.tenantId, home: other.home }, { ...ref, tenantId: other.at.tenantId }];
    for (const script of [PLUGINS, {}]) {
      carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = script;
      for (const body of wrong) {
        for (const route of ['remove', 'delete-scope']) expect((await platform(`plugins/${route}`, body)).status, `${route} ${JSON.stringify(body)}`).toBe(409);
      }
    }
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = PLUGINS;
    expect([await texts(), await other.texts()]).toEqual([['kept'], []]);
  });

  it('is shut, not looked for elsewhere, while the script does not carry it, and can still be removed and deleted', async () => {
    const { ref, install, texts, write } = await world();
    await write('kept');
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = {};
    expect([await texts(), (await install()).status]).toEqual([503, 503]);
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = PLUGINS;
    expect(await texts()).toEqual(['kept']);
    carried[Symbol.for(PLATFORM_PLUGINS_KEY)] = {};
    expect((await platform('plugins/remove', ref)).body).toEqual({ removed: true, unbound: false });
    expect((await platform('plugins/delete-scope', ref)).status).toBe(200);
  });

  it('is not installed for a contract it does not offer, nor in a second scope of the same home', async () => {
    const { install, texts } = await world();
    expect((await install({ contracts: ['@notes/diary@1'] })).status).toBe(400);
    expect((await install({ scopeId: scopeId.parse(ulid()) })).status).toBe(409);
    expect(await texts()).toEqual([]);
  });
});
