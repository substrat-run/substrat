import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { EmailError, type EmailTransport } from '@substrat-run/adapter-email';
import type { FetchLike } from '@substrat-run/kernel';
import { createAdminApi } from '../src/admin-api.js';
import { emailTransportFor, readEmailProvider } from '../src/email-provider.js';
import type { SqlExec } from '../src/introspect.js';

/**
 * The issuer's own email provider, through the admin API an administrator uses and the transport
 * the issuer's mail goes through, against a scripted Microsoft (Entra's token endpoint and Graph).
 * What Microsoft itself accepts is the connector's suite's question; this one asks what the issuer
 * does with the answers.
 */

const NOW = new Date('2026-12-01T09:00:00Z');
const FROM = 'no-reply@acme.example';
const ADMIN_EMAIL = 'admin@acme.example';

type Answer = { status: number; body: unknown };

/** Microsoft, as the case sets it: the token endpoint's and Graph's answers, and every call made. */
function microsoft() {
  const state = {
    token: { status: 200, body: { access_token: 'TOKEN' } } as Answer,
    send: { status: 202, body: {} } as Answer,
    calls: [] as { url: string; body: string }[],
  };
  const fetch: FetchLike = async (input, init) => {
    state.calls.push({ url: input, body: String(init?.body ?? '') });
    const r = input.includes('/oauth2/v2.0/token') ? state.token : input.endsWith('/sendMail') ? state.send : { status: 404, body: {} };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: new Headers(),
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
      arrayBuffer: async () => new ArrayBuffer(0),
    } as never;
  };
  return { state, fetch };
}

const notRegistered: Answer = {
  status: 400,
  body: { error: 'invalid_client', error_description: 'AADSTS700027: key not found', error_codes: [700027] },
};

function sqlExecOf(database: Database.Database): SqlExec {
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = database.prepare(query);
      if (!stmt.reader) {
        stmt.run(...(bindings as []));
        return { columnNames: [], toArray: () => [], raw: () => [][Symbol.iterator]() };
      }
      const objects = stmt.all(...(bindings as [])) as Record<string, unknown>[];
      return { columnNames: [], toArray: () => objects, raw: () => [][Symbol.iterator]() };
    },
  };
}

let sql: SqlExec;
let ms: ReturnType<typeof microsoft>;
let api: ReturnType<typeof createAdminApi>;

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  sql = sqlExecOf(db);
  ms = microsoft();
  api = createAdminApi({
    sql,
    session: async () => ({ sub: 'u1', email: ADMIN_EMAIL, name: null, role: 'admin' }),
    effectiveCfg: () => ({ PUBLIC_ORIGIN: 'https://login.acme.example' }),
    auth: () => ({}) as never,
    offeredProviders: () => [],
    transaction: (fn) => fn(),
    emailProvider: { fetch: ms.fetch, commonName: 'unused', now: () => NOW },
  });
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await api.request(`https://login.acme.example${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

const provider = (over: object = {}) => ({
  provider: 'microsoft365',
  from: FROM,
  tenantId: '11111111-2222-3333-4444-555555555555',
  clientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  signInWith: 'certificate',
  enabled: false,
  ...over,
});

const fallback = (): EmailTransport => ({
  send: async () => {
    throw new Error('the fallback sender was used');
  },
});

const resetMail = { to: 'person@example.com', from: { email: 'ignored@platform.example', name: 'Acme' }, subject: 'Reset', html: '<p>x</p>', text: 'x' };

describe('setting up the provider', () => {
  it('generates a certificate to download, and refuses switching on until Microsoft accepts it', async () => {
    ms.state.token = notRegistered;
    const created = await call('PUT', '/email-provider', provider());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ from: FROM, signInWith: 'certificate', enabled: false, probe: { ok: false, refused: false } });
    expect(created.body.certificate.pem).toMatch(/^-----BEGIN CERTIFICATE-----\n/);
    expect(JSON.stringify(created.body)).not.toContain(readEmailProvider(sql)!.credential.privateKey!);

    // Not uploaded yet: switching on is refused, and nothing is switched on.
    const early = await call('PUT', '/email-provider', provider({ enabled: true }));
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/has not accepted this credential yet/);
    expect(readEmailProvider(sql)!.enabled).toBe(false);

    // Uploaded: the same credential is asked again, passes, and is switched on with the same certificate.
    ms.state.token = { status: 200, body: { access_token: 'TOKEN' } };
    const on = await call('PUT', '/email-provider', provider({ enabled: true }));
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, probe: { ok: true } });
    expect(on.body.certificate.thumbprint).toBe(created.body.certificate.thumbprint);
  });

  it('refuses half of an own certificate pair, and keeps the stored client secret on an edit', async () => {
    expect((await call('PUT', '/email-provider', provider({ signInWith: 'own-certificate', ownPrivateKey: 'KEY' }))).status).toBe(400);

    await call('PUT', '/email-provider', provider({ signInWith: 'client-secret', clientSecret: 'S3CRET' }));
    const edited = await call('PUT', '/email-provider', provider({ signInWith: 'client-secret', enabled: true }));
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ signInWith: 'client-secret', clientSecretSet: true, certificate: null, enabled: true });
    expect(JSON.stringify(edited.body)).not.toContain('S3CRET');
    expect(readEmailProvider(sql)!.credential.clientSecret).toBe('S3CRET');
  });
});

describe('the issuer’s mail', () => {
  it('goes through Microsoft 365 from the provider’s address once switched on, and through the fallback otherwise', async () => {
    await call('PUT', '/email-provider', provider());
    await expect(emailTransportFor(sql, fallback).send(resetMail)).rejects.toThrow(/fallback sender was used/);

    await call('PUT', '/email-provider', provider({ enabled: true }));
    const result = await emailTransportFor(sql, fallback, { fetch: ms.fetch, commonName: 'unused', now: () => NOW }).send(resetMail);
    expect(result.queued).toEqual(['person@example.com']);
    const send = ms.state.calls.find((c) => c.url.endsWith('/sendMail'))!;
    expect(send.url).toBe('https://graph.microsoft.com/v1.0/users/no-reply%40acme.example/sendMail');
    // The display name the issuer chose is kept; the address is the provider's, never the caller's.
    expect(JSON.parse(send.body).message.toRecipients).toEqual([{ emailAddress: { address: 'person@example.com' } }]);
  });

  it('a refused send fails without falling back, and the panel shows why until a send goes', async () => {
    await call('PUT', '/email-provider', provider({ enabled: true }));
    ms.state.send = { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } };
    const transport = () => emailTransportFor(sql, fallback, { fetch: ms.fetch, commonName: 'unused', now: () => NOW });

    const refused = transport().send(resetMail);
    await expect(refused).rejects.toBeInstanceOf(EmailError);
    await expect(refused).rejects.toThrow(/Microsoft 365 did not send the mail: .*outside the scope/);
    const failed = (await call('GET', '/email-provider')).body.emailProvider;
    expect(failed.lastFailure).toMatchObject({ ok: false, error: expect.stringMatching(/outside the scope/) });
    expect(JSON.stringify(failed.lastFailure)).not.toContain('person@example.com');

    ms.state.send = { status: 202, body: {} };
    await transport().send(resetMail);
    expect((await call('GET', '/email-provider')).body.emailProvider.lastFailure).toBeNull();
  });

  it('a test mail goes to the administrator asking, whether or not the provider is on', async () => {
    await call('PUT', '/email-provider', provider());
    const tested = await call('POST', '/email-provider/test-mail');
    expect(tested.status).toBe(200);
    expect(tested.body.testMail).toMatchObject({ ok: true });
    const send = JSON.parse(ms.state.calls.find((c) => c.url.endsWith('/sendMail'))!.body);
    expect(send.message.toRecipients).toEqual([{ emailAddress: { address: ADMIN_EMAIL } }]);
    expect(send.message.body.content).toContain('https://login.acme.example');

    expect((await call('DELETE', '/email-provider')).status).toBe(200);
    expect((await call('POST', '/email-provider/test-mail')).status).toBe(404);
  });
});
