/**
 * `substrat serve` (#3525): the config a local run hands wrangler, and the platform's half of it
 * over a stand-in entry. The entry itself is the generated one, run in workerd; what is held here
 * is what this process says to it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_NODE_SCOPE_ID, DEV_NODE_TENANT_ID, EMAIL_SENT, PLATFORM_SECRET_HEADER, SHARED_ISSUER_CONFIG_KEY, SIGN_IN_UNAVAILABLE_DETAIL, principalId, scopeId, verticalSlug } from '@substrat-run/contracts';
import { LOCAL_CLIENT_ID, LocalPlatformError, childTypesOnce, chooseInnerPorts, loadState, localClientIds, localConfigFor, localPlatform, localUlid, servedIdentity, type LocalChild } from '../src/serve.js';

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-serve-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NODE = { tenantId: DEV_NODE_TENANT_ID, scopeId: DEV_NODE_SCOPE_ID };
const SECRET = 'local-secret';

interface Call {
  method: string;
  path: string;
  secret: string | null;
  body: unknown;
}

/** A stand-in entry: records each call, answers from `answers` by path (200 `{}` otherwise). */
function fakeEntry(answers: Record<string, { status: number; body: unknown }> = {}) {
  const calls: Call[] = [];
  const fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const path = url.pathname;
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? 'GET',
      path: path + url.search,
      secret: headers.get(PLATFORM_SECRET_HEADER),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const answer = answers[path] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const AUTH = { owner: principalId.parse(localUlid()), issuer: 'http://localhost:8879', clientId: LOCAL_CLIENT_ID, clientSecret: 's', sharedIssuer: false, contractBindings: [] };

// D-89 Q2: the uses a dependency entry names, which a local run binds to that app alone.
describe('servedIdentity', () => {
  it('reads the app each contract a dependency entry names is used with, and none without an entry', () => {
    const dir = scratch();
    const write = (substrat: object) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'crm', substrat: { slug: 'crm', ...substrat } }));
    write({ dependencies: [{ app: 'todo', uses: ['@todo/lists@1'] }] });
    expect(servedIdentity(dir)).toMatchObject({ slug: 'crm', calls: ['todo'], usedWith: { '@todo/lists@1': 'todo' } });
    write({ calls: ['todo'] });
    expect(servedIdentity(dir).usedWith).toEqual({});
  });
});

describe('localConfigFor', () => {
  it("is the push's derived config, run from the data directory, with a dev node and this run's secret", () => {
    const project = scratch();
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({
        name: 'demo',
        substrat: {
          runtimeNeeds: {
            entry: 'src/worker.generated.ts',
            build: 'pnpm --dir app build',
            stores: [{ binding: 'SCOPE', class: 'ScopeDO' }],
            assets: { directory: 'app/dist', notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*'] },
          },
        },
      }),
    );
    const cfg = localConfigFor(project, SECRET);
    expect(cfg).toMatchObject({
      main: join(project, 'src/worker.generated.ts'),
      // In the project's own directory: a peer's build must not run in the directory of the app serving it.
      build: { command: 'pnpm --dir app build', cwd: project },
      durable_objects: { bindings: [{ name: 'SCOPE', class_name: 'ScopeDO' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['ScopeDO'] }],
      vars: { ALLOW_DEV_NODE: 'true', PLATFORM_SECRET: SECRET },
      // The dev node's attachment store, under the name the host reads it by (#1995).
      r2_buckets: [{ binding: `ATTACHMENTS__${DEV_NODE_TENANT_ID}`, bucket_name: 'substrat-local-attachments' }],
      // The declared assets, served as the upload routes them: the platform's prefixes worker-first too.
      assets: { directory: join(project, 'app/dist'), not_found_handling: 'single-page-application', run_worker_first: ['/api/*', '/.well-known/*'] },
    });
    // With a model relay (#3420): its two values join the vars, and never displace this run's own.
    const relay = { CLOUDFLARE_AI_BASE_URL: 'http://127.0.0.1:4100/v1', CLOUDFLARE_AI_API_TOKEN: 'relay-key', PLATFORM_SECRET: 'not-this' };
    expect(localConfigFor(project, SECRET, relay).vars).toEqual({
      CLOUDFLARE_AI_BASE_URL: 'http://127.0.0.1:4100/v1',
      CLOUDFLARE_AI_API_TOKEN: 'relay-key',
      ALLOW_DEV_NODE: 'true',
      PLATFORM_SECRET: SECRET,
    });
    expect(() => localConfigFor(scratch(), SECRET)).toThrow(/nothing to serve/);
  });

  it("resolves an authored wrangler.jsonc's relative paths against the project, not the data directory", () => {
    const project = scratch();
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
    writeFileSync(
      join(project, 'wrangler.jsonc'),
      JSON.stringify({ name: 'demo', main: 'src/worker.generated.ts', assets: { directory: './app/dist', run_worker_first: ['/api/*'] } }),
    );
    expect(localConfigFor(project, SECRET)).toMatchObject({
      main: join(project, 'src/worker.generated.ts'),
      assets: { directory: join(project, 'app/dist'), run_worker_first: ['/api/*', '/.well-known/*'] },
    });
  });

  it('refuses an authored bucket under the attachment store\'s name rather than replacing it, and keeps any other', () => {
    const project = scratch();
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
    const write = (binding: string) =>
      writeFileSync(
        join(project, 'wrangler.jsonc'),
        JSON.stringify({ name: 'demo', main: 'src/worker.ts', r2_buckets: [{ binding, bucket_name: 'own' }] }),
      );
    write(`ATTACHMENTS__${DEV_NODE_TENANT_ID}`);
    expect(() => localConfigFor(project, SECRET)).toThrow(/Rename the binding/);
    write('MEDIA');
    expect(localConfigFor(project, SECRET).r2_buckets).toEqual([
      { binding: 'MEDIA', bucket_name: 'own' },
      { binding: `ATTACHMENTS__${DEV_NODE_TENANT_ID}`, bucket_name: 'substrat-local-attachments' },
    ]);
  });

  it("binds a supervised entry's facet and loader (#3466), refusing an authored binding under either name", () => {
    const project = scratch();
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
    const write = (extra: Record<string, unknown>) =>
      writeFileSync(join(project, 'wrangler.jsonc'), JSON.stringify({ name: 'demo', main: 'src/worker.ts', ...extra }));
    write({ worker_loaders: [{ binding: 'OWN' }] });
    // An object-form entry gets neither: its config is what it was.
    expect(localConfigFor(project, SECRET)).not.toHaveProperty('vars.SCOPE_FACET');
    expect(localConfigFor(project, SECRET).worker_loaders).toEqual([{ binding: 'OWN' }]);
    const cfg = localConfigFor(project, SECRET, {}, 'export class ScopeFacet {}');
    expect(cfg.worker_loaders).toEqual([{ binding: 'OWN' }, { binding: 'SCOPE_LOADER' }]);
    expect(cfg.vars).toEqual({ SCOPE_FACET: 'export class ScopeFacet {}', ALLOW_DEV_NODE: 'true', PLATFORM_SECRET: SECRET });
    write({ worker_loaders: [{ binding: 'SCOPE_LOADER' }] });
    expect(() => localConfigFor(project, SECRET, {}, 'x')).toThrow(/binds 'SCOPE_LOADER' or 'SCOPE_FACET'[^]*Rename the binding/);
    write({ vars: { SCOPE_FACET: 'own' } });
    expect(() => localConfigFor(project, SECRET, {}, 'x')).toThrow(/Rename the binding/);
  });
});

describe('localPlatform.bootstrap', () => {
  it('provisions, marks a clean room, seats the world and delivers the issuer, each as the platform', async () => {
    const entry = fakeEntry({
      '/internal/seed-world': { status: 200, body: { personas: [{ sub: 'dev|ada', name: 'Ada', email: 'ada@example.com' }] } },
    });
    const personas = await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch }).bootstrap({ ...AUTH, fresh: true });

    expect(personas?.map((p) => p.sub)).toEqual(['dev|ada']);
    expect(entry.calls.map((c) => c.path)).toEqual(['/internal/provision', '/internal/mark-copy', '/internal/seed-world', '/internal/configure', '/api/auth/login?returnTo=%2F']);
    // The platform verbs carry the secret; the node check asks as a browser does, un-routed.
    expect(entry.calls.map((c) => c.secret)).toEqual([SECRET, SECRET, SECRET, SECRET, null]);
    // No binding is delivered as an empty list, which takes back what an earlier run bound.
    expect(entry.calls[0]!.body).toEqual({ ...NODE, owner: AUTH.owner, contractBindings: [] });
    expect(entry.calls[1]!.body).toEqual({ scopeId: DEV_NODE_SCOPE_ID, lineage: { kind: 'preview', forkedFrom: null } });
    expect(entry.calls[2]!.body).toEqual({ ...NODE, build: true });
    const configured = entry.calls[3]!.body as { entries: { key: string; value: string }[] };
    expect(configured.entries).toHaveLength(2);
    expect(configured.entries[0]!.key).toBe('substrat:auth');
    expect(JSON.parse(configured.entries[0]!.value)).toEqual({ mode: 'oidc', issuer: AUTH.issuer, clientId: AUTH.clientId, clientSecret: AUTH.clientSecret });
    // Alone, the issuer is not marked shared, so the bearer path is what it always was.
    expect(configured.entries[1]).toEqual({ key: SHARED_ISSUER_CONFIG_KEY, value: '' });
  });

  it('marks the issuer shared for an app served with peers, so its bearer path takes its own tokens only', async () => {
    const entry = fakeEntry({ '/internal/seed-world': { status: 501, body: { detail: 'no world' } } });
    await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch }).bootstrap({
      ...AUTH,
      clientId: 'notes',
      sharedIssuer: true,
      fresh: false,
    });
    const configured = entry.calls.at(-2)!.body as { entries: { key: string; value: string }[] };
    expect(JSON.parse(configured.entries[0]!.value)).toMatchObject({ clientId: 'notes' });
    expect(configured.entries[1]).toEqual({ key: SHARED_ISSUER_CONFIG_KEY, value: 'true' });
  });

  it('delivers the bindings of the apps served beside it on its provision, and says when the entry cannot take them', async () => {
    const contractBindings = [{ callerScopeId: scopeId.parse(NODE.scopeId), vertical: verticalSlug.parse('notes'), contracts: ['@todo/access@1'] }];
    const said = async (provision: { status: number; body: unknown }) => {
      const entry = fakeEntry({ '/internal/provision': provision, '/internal/seed-world': { status: 501, body: {} } });
      const lines: string[] = [];
      const platform = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch, log: (l) => lines.push(l) });
      await platform.bootstrap({ ...AUTH, contractBindings, fresh: false });
      expect(entry.calls[0]!.body).toMatchObject({ contractBindings });
      return lines;
    };
    expect(await said({ status: 200, body: { ok: true, contractBindings: { bound: 1, unbound: 0 } } })).toEqual([]);
    expect(await said({ status: 200, body: { ok: true } })).toEqual([expect.stringContaining('did not take the contract bindings of notes')]);
  });

  it('signs in at the issuer with nobody seated when the entry names no world, and stops on any other refusal', async () => {
    const worldless = fakeEntry({ '/internal/seed-world': { status: 501, body: { detail: 'no world' } } });
    const platform = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: worldless.fetch });
    await expect(platform.bootstrap({ ...AUTH, fresh: false })).resolves.toBeNull();
    expect(worldless.calls.at(-2)!.path).toBe('/internal/configure');

    const refused = fakeEntry({ '/internal/provision': { status: 403, body: { detail: 'not a platform call' } } });
    const failing = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: refused.fetch }).bootstrap({ ...AUTH, fresh: true });
    await expect(failing).rejects.toBeInstanceOf(LocalPlatformError);
    await expect(failing).rejects.toThrow('/internal/provision answered 403: not a platform call');
    expect(refused.calls).toHaveLength(1);

    for (const [status, body, said] of [[500, { code: 'internal' }, 'internal error'], [409, { error: 'only the twin' }, '{"error":"only the twin"}']] as const) {
      const entry = fakeEntry({ '/internal/provision': { status, body } });
      const run = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch }).bootstrap({ ...AUTH, fresh: true });
      await expect(run).rejects.toThrow(`/internal/provision answered ${status}: ${said}`);
    }
  });
});

describe('localPlatform.bootstrap: the node an un-routed request reaches (#4592)', () => {
  /**
   * A stand-in entry that keeps what `/internal/configure` delivered per node, and answers an
   * un-routed request from the node it carries: the contracts' dev node, or one of its own, as a
   * worker written before `DEV_NODE_*` existed did. Its sign-in door redirects to the issuer the
   * node was given, or answers the 503 of an instance with no sign-in.
   */
  function entryWithNode(ownNode: { tenantId: string; scopeId: string }, refusal: string) {
    const auth = new Map<string, { issuer: string; clientId: string }>();
    const fetch = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === '/internal/configure') {
        const body = JSON.parse(String(init?.body)) as { tenantId: string; scopeId: string; entries: { key: string; value: string }[] };
        const value = body.entries.find((e) => e.key === 'substrat:auth')!.value;
        auth.set(`${body.tenantId}/${body.scopeId}`, JSON.parse(value) as { issuer: string; clientId: string });
      }
      if (url.pathname === '/api/auth/login') {
        const given = auth.get(`${ownNode.tenantId}/${ownNode.scopeId}`);
        if (!given) return new Response(JSON.stringify({ detail: refusal }), { status: 503 });
        return new Response(null, { status: 302, headers: { location: `${given.issuer}/authorize?client_id=${given.clientId}&response_type=code` } });
      }
      if (url.pathname === '/internal/seed-world') return new Response('{}', { status: 501 });
      return new Response('{}', { status: 200 });
    }) as typeof globalThis.fetch;
    return fetch;
  }
  const said = async (ownNode: { tenantId: string; scopeId: string }, refusal: string = SIGN_IN_UNAVAILABLE_DETAIL, issuer = AUTH.issuer) => {
    const lines: string[] = [];
    const platform = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entryWithNode(ownNode, refusal), log: (l) => lines.push(l) });
    await platform.bootstrap({ ...AUTH, issuer, fresh: false });
    return lines;
  };

  it('says nothing when the entry answers from the contracts\' dev node, and says so plainly when it carries its own', async () => {
    expect(await said(NODE)).toEqual([]);
    const own = { tenantId: '01JZ0000000000000000000PC1', scopeId: '01JZ0000000000000000000PC2' };
    const lines = await said(own);
    expect(lines).toEqual([expect.stringContaining('the entry answers un-routed requests from a different node than DEV_NODE_*')]);
    expect(lines[0]).toContain('answers 503');
    // As a project pinned to a vertical-host from before #3462 refuses.
    expect(await said(own, 'this instance has no sign-in configured')).toEqual(lines);
    // The configured node refuses an issuer it does not accept in the same words, so that names no other node.
    expect(await said(own, SIGN_IN_UNAVAILABLE_DETAIL, 'http://id.example.test')).toEqual([]);

    // A refusal for another reason (an issuer not up yet) is not taken for another node.
    const busy = fakeEntry({ '/api/auth/login': { status: 503, body: { detail: 'the issuer did not answer' } }, '/internal/seed-world': { status: 501, body: {} } });
    const quiet: string[] = [];
    await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: busy.fetch, log: (l) => quiet.push(l) }).bootstrap({ ...AUTH, fresh: false });
    expect(quiet).toEqual([]);
  });

  it('gives up quietly on a sign-in door that never answers, so the run still starts', async () => {
    const entry = fakeEntry({ '/internal/seed-world': { status: 501, body: {} } });
    const hanging = (async (input: string, init?: RequestInit) =>
      new URL(input).pathname === '/api/auth/login'
        ? new Promise<Response>((_, fail) => init?.signal?.addEventListener('abort', () => fail(init.signal!.reason)))
        : entry.fetch(input, init)) as typeof globalThis.fetch;
    const lines: string[] = [];
    await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: hanging, nodeCheckMs: 20, log: (l) => lines.push(l) }).bootstrap({ ...AUTH, fresh: false });
    expect(lines).toEqual([]);
  });
});

describe('localClientIds', () => {
  it('keeps the one local client for a project served alone, and gives each app its slug once peers are served', () => {
    expect([...localClientIds(['todo'])]).toEqual([['todo', LOCAL_CLIENT_ID]]);
    // Distinct, so a dependent can tell its master's token from its own (the person contract).
    expect([...localClientIds(['todo', 'notes'])]).toEqual([
      ['todo', 'todo'],
      ['notes', 'notes'],
    ]);
  });
});

describe('localPlatform.drain: mail', () => {
  it('writes each pending mail as an .eml, settles it sent, and leaves any other intent, or an undecoded one, pending', async () => {
    const mail = {
      id: '01M8PRJV16JHVFDV278KR6AGAQ',
      kind: 'send-email',
      status: 'pending',
      attempts: 0,
      requestedAt: '2026-11-30T10:00:00.000Z',
      requestedBy: '01M8PRJV16JHVFDV278KR6AGAS',
      impersonation: null,
      lastError: null,
      failure: null,
      result: null,
      settledAt: null,
      payload: { to: 'bjorn@example.com', subject: 'Join the list', html: '<p>Join</p>', text: 'Join' },
    };
    const other = { ...mail, id: '01M8PRJV16JHVFDV278KR6AGAR', kind: 'connector:scrive', payload: {} };
    const undecoded = { ...mail, id: '01M8PRJV16JHVFDV278KR6AGAT', decodeError: 'payload' };
    const entry = fakeEntry({ '/internal/platform-requests': { status: 200, body: [mail, other, undecoded] } });
    const outbox = scratch();
    const written = await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: outbox, fetch: entry.fetch, log: () => {} }).drain();

    expect(written).toEqual([join(outbox, `${mail.id}.eml`)]);
    expect(readdirSync(outbox)).toEqual([`${mail.id}.eml`]);
    expect(readFileSync(written[0]!, 'utf8')).toContain('To: bjorn@example.com\r\nSubject: Join the list');
    expect(entry.calls.map((c) => c.path)).toEqual([
      `/internal/platform-requests?tenantId=${DEV_NODE_TENANT_ID}&scopeId=${DEV_NODE_SCOPE_ID}`,
      '/internal/platform-requests/settle',
    ]);
    expect(entry.calls[1]!.body).toMatchObject({
      ...NODE,
      id: mail.id,
      status: 'done',
      result: { sent: true, sender: 'platform', outbox: written[0] },
      event: { type: EMAIL_SENT, entity: { entityType: 'platform-request', entityId: mail.id } },
    });
  });
});

describe('localPlatform.drain: provision-child (#4592)', () => {
  const OWNER = principalId.parse(localUlid());
  const pending = (id: string, kind: string, payload: unknown, result: unknown = null) => ({
    id,
    kind,
    status: 'pending',
    attempts: 0,
    requestedAt: '2026-12-12T10:00:00.000Z',
    requestedBy: OWNER,
    impersonation: null,
    lastError: null,
    failure: null,
    result,
    settledAt: null,
    payload,
  });
  const signup = (id: string, extra: Record<string, unknown> = {}) =>
    pending(id, 'provision-child', { scopeType: 'site', slug: 'acme', name: 'Acme', owner: OWNER, ...extra });

  /**
   * A stand-in entry holding each scope's pending requests, which a settle other than `pending`
   * removes. Its provision answers back the type and the link, as an entry on today's packages does,
   * unless `predates` (one built after scope types and before child scopes, which answers the type alone).
   */
  function scopedEntry(requests: Record<string, unknown[]>, opts: { predates?: boolean } = {}) {
    const calls: { path: string; body: any }[] = [];
    const fetch = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path: url.pathname, body: body ?? Object.fromEntries(url.searchParams) });
      if (url.pathname === '/internal/platform-requests') return Response.json(requests[url.searchParams.get('scopeId')!] ?? []);
      if (url.pathname === '/internal/platform-requests/settle') {
        const list = requests[body.scopeId] ?? [];
        const at = list.findIndex((r: any) => r.id === body.id);
        if (body.status === 'pending') list[at] = { ...(list[at] as object), result: body.result, lastError: body.lastError };
        else list.splice(at, 1);
        return Response.json({});
      }
      if (url.pathname === '/internal/provision') {
        return Response.json(opts.predates ? { scopeId: body.scopeId, scopeType: body.scopeType } : { scopeId: body.scopeId, scopeType: body.scopeType, childOf: body.childOf }, { status: 201 });
      }
      return Response.json({});
    }) as typeof globalThis.fetch;
    return { calls, fetch };
  }

  it("provisions the child under the dev node, marks it a clean room, keeps it, settles done, and drains it from then on", async () => {
    const requests: Record<string, unknown[]> = { [DEV_NODE_SCOPE_ID]: [signup('01M8PRJV16JHVFDV278KR6AGB1')] };
    const entry = scopedEntry(requests);
    const saved: (readonly LocalChild[])[] = [];
    const platform = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch, log: () => {}, saveChildren: (c) => saved.push(c) });
    await platform.drain();

    const provision = entry.calls.find((c) => c.path === '/internal/provision')!.body;
    const child = scopeId.parse(provision.scopeId);
    expect(provision).toEqual({ ...NODE, scopeId: child, owner: OWNER, parentScopeId: DEV_NODE_SCOPE_ID, childOf: DEV_NODE_SCOPE_ID, slug: 'acme', name: 'Acme', scopeType: 'site' });
    expect(entry.calls.map((c) => c.path).slice(1)).toEqual(['/internal/provision', '/internal/mark-copy', '/internal/platform-requests/settle']);
    expect(entry.calls[2]!.body).toEqual({ scopeId: child, lineage: { kind: 'preview', forkedFrom: null } });
    expect(entry.calls[3]!.body).toMatchObject({ ...NODE, status: 'done', result: { scopeId: child } });
    // Reserved before the entry is asked, then recorded as provisioned before the request settles.
    const kept = { scopeId: child, parentScopeId: DEV_NODE_SCOPE_ID, scopeType: 'site', slug: 'acme', name: 'Acme' };
    expect(saved).toEqual([[{ ...kept, reserved: true }], [kept]]);

    // The next drain reads the child's requests too, under the child's own scope.
    entry.calls.length = 0;
    await platform.drain();
    expect(entry.calls.map((c) => c.body.scopeId)).toEqual([DEV_NODE_SCOPE_ID, child]);
  });

  it('keeps a request pending with its child id when the entry did not fix the link, and provisions that same child next time', async () => {
    const requests: Record<string, unknown[]> = { [DEV_NODE_SCOPE_ID]: [signup('01M8PRJV16JHVFDV278KR6AGB2')] };
    const old = scopedEntry(requests, { predates: true });
    const lines: string[] = [];
    await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: old.fetch, log: (l) => lines.push(l) }).drain();
    const first = old.calls.find((c) => c.path === '/internal/provision')!.body.scopeId;
    expect(requests[DEV_NODE_SCOPE_ID]).toEqual([expect.objectContaining({ result: { scopeId: first }, lastError: expect.stringMatching(/predates child scopes/) })]);
    expect(lines).toEqual([expect.stringMatching(/'acme' stays pending: .*predates child scopes — redeploy it/)]);

    const rebuilt = scopedEntry(requests);
    await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: rebuilt.fetch, log: () => {} }).drain();
    expect(rebuilt.calls.find((c) => c.path === '/internal/provision')!.body.scopeId).toBe(first);
    expect(requests[DEV_NODE_SCOPE_ID]).toEqual([]);
  });

  it('refuses a child asking for a child, in the control plane\'s words, and an entry\'s own refusal, as failed', async () => {
    const child: LocalChild = { scopeId: scopeId.parse(localUlid()), parentScopeId: scopeId.parse(DEV_NODE_SCOPE_ID), scopeType: 'site', slug: 'acme', name: 'Acme' };
    const requests: Record<string, unknown[]> = {
      [child.scopeId]: [signup('01M8PRJV16JHVFDV278KR6AGB3', { parent: 'home', slug: 'b' }), signup('01M8PRJV16JHVFDV278KR6AGB4', { slug: 'c' })],
      [DEV_NODE_SCOPE_ID]: [signup('01M8PRJV16JHVFDV278KR6AGB5', { scopeType: 'room' })],
    };
    const entry = scopedEntry(requests);
    const refusing = (async (input: string, init?: RequestInit) =>
      new URL(input).pathname === '/internal/provision'
        ? Response.json({ detail: "scope type 'room' is not a child of 'home'" }, { status: 422 })
        : entry.fetch(input, init)) as typeof globalThis.fetch;
    await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: refusing, children: [child], log: () => {} }).drain();
    const settled = entry.calls.filter((c) => c.path === '/internal/platform-requests/settle').map((c) => [c.body.scopeId, c.body.status, c.body.lastError]);
    expect(settled).toEqual([
      [DEV_NODE_SCOPE_ID, 'failed', expect.stringMatching(/422: scope type 'room' is not a child of 'home'/)],
      [child.scopeId, 'failed', `scope ${child.scopeId} is a child of ${DEV_NODE_SCOPE_ID}: its siblings are provisioned by its parent, through provision-child`],
      [child.scopeId, 'failed', `scope ${child.scopeId} is a child itself, and children are one level deep`],
    ]);
  });

  /** `entry`, with its provision answering 500 the first `failures` times. */
  const failingFirst = (entry: ReturnType<typeof scopedEntry>, failures: number) =>
    (async (input: string, init?: RequestInit) =>
      new URL(input).pathname === '/internal/provision' && failures-- > 0
        ? (entry.calls.push({ path: '/internal/provision', body: JSON.parse(String(init?.body)) }), Response.json({ detail: 'busy' }, { status: 500 }))
        : entry.fetch(input, init)) as typeof globalThis.fetch;

  it('provisions one child for two requests naming one slug, though the first one\'s provision failed', async () => {
    const [a, b] = ['01M8PRJV16JHVFDV278KR6AGB6', '01M8PRJV16JHVFDV278KR6AGB7'];
    const requests: Record<string, unknown[]> = { [DEV_NODE_SCOPE_ID]: [signup(a), signup(b)] };
    const entry = scopedEntry(requests);
    let kept: readonly LocalChild[] = [];
    const platform = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: failingFirst(entry, 1), log: () => {}, saveChildren: (c) => (kept = c) });
    await platform.drain();
    await platform.drain();
    const provisioned = new Set(entry.calls.filter((c) => c.path === '/internal/provision').map((c) => c.body.scopeId));
    const settled = entry.calls.filter((c) => c.path === '/internal/platform-requests/settle' && c.body.status === 'done');
    expect([provisioned.size, settled.map((c) => c.body.id).sort()]).toEqual([1, [a, b]]);
    expect(settled.map((c) => c.body.result.scopeId)).toEqual([...provisioned, ...provisioned]);
    expect(kept).toEqual([expect.objectContaining({ scopeId: [...provisioned][0], slug: 'acme' })]);
    expect(kept[0]).not.toHaveProperty('reserved');
  });

  it('refuses a child type the home type does not declare before anything is written, and provisions one it does', async () => {
    const requests: Record<string, unknown[]> = {
      [DEV_NODE_SCOPE_ID]: [signup('01M8PRJV16JHVFDV278KR6AGB8', { scopeType: 'room', slug: 'r' }), signup('01M8PRJV16JHVFDV278KR6AGB9')],
    };
    const entry = scopedEntry(requests);
    const saved: (readonly LocalChild[])[] = [];
    await localPlatform({
      origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch, log: () => {},
      saveChildren: (c) => saved.push(c), childTypes: async () => new Set(['site']),
    }).drain();
    const settled = entry.calls.filter((c) => c.path === '/internal/platform-requests/settle').map((c) => [c.body.status, c.body.lastError]);
    expect(settled).toEqual([['failed', "a 'home' scope holds no 'room' children (its type declares: site)"], ['done', undefined]]);
    expect(entry.calls.filter((c) => c.path === '/internal/provision').map((c) => c.body.scopeType)).toEqual(['site']);
    expect(saved.flat().map((c) => c.slug)).not.toContain('r');
  });

  it('keeps a request pending, and its child unprovisioned in memory, until the child is recorded', async () => {
    const requests: Record<string, unknown[]> = { [DEV_NODE_SCOPE_ID]: [signup('01M8PRJV16JHVFDV278KR6AGBA')] };
    const entry = scopedEntry(requests);
    let saves = 0;
    let kept: readonly LocalChild[] = [];
    // The reservation is saved, then the provisioned child's save fails once.
    const platform = localPlatform({
      origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entry.fetch, log: () => {},
      saveChildren: (c) => {
        if (++saves === 2) throw new Error('disk full');
        kept = c;
      },
    });
    await platform.drain();
    expect(requests[DEV_NODE_SCOPE_ID]).toEqual([expect.objectContaining({ lastError: expect.stringMatching(/could not be recorded.*disk full/) })]);
    expect(kept).toEqual([expect.objectContaining({ reserved: true })]);
    // Nothing is drained from a child only reserved.
    entry.calls.length = 0;
    await platform.drain();
    expect(entry.calls.filter((c) => c.path === '/internal/platform-requests').map((c) => c.body.scopeId)).toEqual([DEV_NODE_SCOPE_ID]);
    expect(requests[DEV_NODE_SCOPE_ID]).toEqual([]);
    expect(kept).toEqual([expect.not.objectContaining({ reserved: true })]);
  });

  it('reads the declared child types once, and again only after a read that failed', async () => {
    let reads = 0;
    const types = childTypesOnce('/app', (async () => {
      if (++reads === 1) throw new Error('not built');
      return { scopeTypes: [{ name: 'home', children: ['site'] }, { name: 'site', children: [] }] };
    }) as never);
    await expect(types()).rejects.toThrow('not built');
    expect([...(await types())]).toEqual(['site']);
    await types();
    expect(reads).toBe(2);
  });

  it('reads the children a run kept, and a state file from before children as holding none', () => {
    const dir = scratch();
    const file = join(dir, 'state.json');
    const owner = localUlid();
    writeFileSync(file, JSON.stringify({ owner }));
    expect(loadState(file)).toEqual({ state: { owner, children: [] }, fresh: false });
    const child = { scopeId: localUlid(), parentScopeId: DEV_NODE_SCOPE_ID, scopeType: 'site', slug: 'acme', name: 'Acme' };
    const reserved = { ...child, scopeId: localUlid(), slug: 'b', reserved: true };
    writeFileSync(file, JSON.stringify({ owner, children: [child, reserved] }));
    expect(loadState(file).state.children).toEqual([child, reserved]);
  });
});

describe("the workers' inner ports", () => {
  it('are drawn again while they are a public port, a peer’s, the issuer’s or each other', async () => {
    const draws = [8891, 5001, 8892, 8879, 5001, 5002, 5003];
    const ports = await chooseInnerPorts([8891, 8892, undefined], 'http://localhost:8879', async () => draws.shift()!);
    expect(ports).toEqual([5001, 5002, 5003]);
  });
});
