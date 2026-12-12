/**
 * `substrat serve` (#3525): the config a local run hands wrangler, and the platform's half of it
 * over a stand-in entry. The entry itself is the generated one, run in workerd; what is held here
 * is what this process says to it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_NODE_SCOPE_ID, DEV_NODE_TENANT_ID, EMAIL_SENT, PLATFORM_SECRET_HEADER, SHARED_ISSUER_CONFIG_KEY, principalId, scopeId, verticalSlug } from '@substrat-run/contracts';
import { LOCAL_CLIENT_ID, LocalPlatformError, chooseInnerPorts, localClientIds, localConfigFor, localPlatform, localUlid } from '../src/serve.js';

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
  });
});

describe('localPlatform.bootstrap: the node an un-routed request reaches (#4592)', () => {
  /**
   * A stand-in entry that keeps what `/internal/configure` delivered per node, and answers an
   * un-routed request from the node it carries: the contracts' dev node, or one of its own, as a
   * worker written before `DEV_NODE_*` existed did. Its sign-in door redirects to the issuer the
   * node was given, or answers the 503 of an instance with no sign-in.
   */
  function entryWithNode(ownNode: { tenantId: string; scopeId: string }) {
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
        if (!given) return new Response(JSON.stringify({ detail: 'this instance has no sign-in configured' }), { status: 503 });
        return new Response(null, { status: 302, headers: { location: `${given.issuer}/authorize?client_id=${given.clientId}&response_type=code` } });
      }
      if (url.pathname === '/internal/seed-world') return new Response('{}', { status: 501 });
      return new Response('{}', { status: 200 });
    }) as typeof globalThis.fetch;
    return fetch;
  }
  const said = async (ownNode: { tenantId: string; scopeId: string }) => {
    const lines: string[] = [];
    const platform = localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: scratch(), fetch: entryWithNode(ownNode), log: (l) => lines.push(l) });
    await platform.bootstrap({ ...AUTH, fresh: false });
    return lines;
  };

  it('says nothing when the entry answers from the contracts\' dev node, and says so plainly when it carries its own', async () => {
    expect(await said(NODE)).toEqual([]);
    const lines = await said({ tenantId: '01JZ0000000000000000000PC1', scopeId: '01JZ0000000000000000000PC2' });
    expect(lines).toEqual([expect.stringContaining('the entry answers un-routed requests from a different node than DEV_NODE_*')]);
    expect(lines[0]).toContain('answers 503');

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

describe('localPlatform.drainMail', () => {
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
    const written = await localPlatform({ origin: 'http://entry', secret: SECRET, outboxDir: outbox, fetch: entry.fetch, log: () => {} }).drainMail();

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

describe("the workers' inner ports", () => {
  it('are drawn again while they are a public port, a peer’s, the issuer’s or each other', async () => {
    const draws = [8891, 5001, 8892, 8879, 5001, 5002, 5003];
    const ports = await chooseInnerPorts([8891, 8892, undefined], 'http://localhost:8879', async () => draws.shift()!);
    expect(ports).toEqual([5001, 5002, 5003]);
  });
});
