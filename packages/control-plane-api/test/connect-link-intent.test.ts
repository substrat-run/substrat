import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  CONNECT_LINK_SEND_REFUSED,
  CONNECT_LINK_SENT,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { assertAllowed, requestConnectLink, ulid, undeclaredOperations, type ConsumerHandler, type OperationHandler } from '@substrat-run/kernel';
import {
  CONNECT_LINK_SEND_OFF,
  CONNECT_LINK_SEND_RETRY_BASE_MS,
  VerticalClient,
  connectLinkUrlOf,
  connectLinkSendHandler,
  drainScopePlatformRequests,
  mintConnectLinkUrl,
  relayConnectLinkRevoke,
  verifyConnectState,
  type ConnectLinkSendDeps,
} from '../src/index.js';

/**
 * #3374 (b) end to end: an operation asks for a mailed connect link by writing, the drain mints the
 * link with the relay's own core and mails it through the platform's sender, and the outcome comes
 * back as an event. A real SQLite host (directory and scope) behind the real platform surface; only
 * the mail transport is a fake, recording what it was handed.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const MANAGE = permissionKey.parse('books:manage');
const CONNECT_STATE = { connectStateKey: 'connect-state-key-of-its-own-32-chars', platformSecret: 'platform-secret-value-32-bytes-min' };
const OPTIONS = {
  connectOrigin: 'https://app.substrat.example',
  connectState: CONNECT_STATE,
  flows: { fortnox: { startPath: '/api/integrations/fortnox/connect' } },
};

const booksMod = {
  manifest: moduleManifest.parse({
    id: '@test/books',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'books:manage', description: 'manage the books' }],
    events: { emits: [], consumes: [CONNECT_LINK_SENT, CONNECT_LINK_SEND_REFUSED].map((type) => ({ type, schemaVersion: 1 })) },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'books',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE heard (type TEXT NOT NULL, payload TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'books/invite-admin': (async (ctx, input: never) => {
      assertAllowed(await ctx.check(MANAGE));
      return requestConnectLink(ctx, input);
    }) as OperationHandler<never, unknown>,
    'books/heard': ((ctx) => ctx.sql.query<{ type: string; payload: string }>('SELECT type, payload FROM heard')) as OperationHandler<never, unknown>,
  }),
  consumers: Object.fromEntries(
    [CONNECT_LINK_SENT, CONNECT_LINK_SEND_REFUSED].map((type) => [
      type,
      ((ctx, event) => {
        ctx.sql.exec('INSERT INTO heard (type, payload) VALUES (?, ?)', [event.type, JSON.stringify(event.payload)]);
      }) as ConsumerHandler,
    ]),
  ),
};

const ASK = {
  provider: 'fortnox',
  to: 'admin@client.example',
  subject: 'Connect your books',
  message: 'The bureau asks you to connect <b>Client AB</b>.\n\nThank you.',
  subjectRef: 'client-42',
};

describe('a mailed connect link, asked for by writing (#3374 (b))', () => {
  let dir: string | undefined;
  let host: SqliteScopeHost | undefined;
  afterEach(async () => {
    await host?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    host = undefined;
    dir = undefined;
  });

  const world = async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-connect-link-intent-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(booksMod);
    const staff = platformActorId.parse(ulid());
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const clerk: PrincipalId = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `books-${ulid().toLowerCase()}`, name: 'Books' });
    await host.admin.grantEntitlement(staff, t, 'books');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'books' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'clerk', permissions: [MANAGE], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t, scopeId: s } });

    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'clerk',
    });
    const client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) => app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });

    let clock = new Date();
    const mails: { to: string; subject: string; html: string; text: string; fromName?: string }[] = [];
    let sendFails: Error | null = null;
    const relayActor = platformActorId.parse(ulid());
    const deps: ConnectLinkSendDeps = {
      enabled: true,
      mint: (input) => mintConnectLinkUrl(host!, relayActor, input, OPTIONS),
      resign: (key) => connectLinkUrlOf(host!, relayActor, key, OPTIONS),
      revoke: (key) => relayConnectLinkRevoke(host!, relayActor, key),
      mayEmail: async () => true,
      sendAsPlatform: async (mail) => {
        if (sendFails) throw sendFails;
        mails.push(mail);
        return { messageId: `m-${mails.length}` };
      },
      now: () => clock,
      maxAttempts: 3,
    };
    const drain = () =>
      drainScopePlatformRequests(
        client,
        { tenantId: t, scopeId: s, vertical: 'books', scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
        { 'connect-link-send': connectLinkSendHandler(deps) },
      );
    const stub = await host.getScope(clerk, t, s);
    const heard = async () =>
      (await stub.invoke<{ type: string; payload: string }[]>('books/heard')).map((h) => ({ type: h.type, ...(JSON.parse(h.payload) as object) }));
    const intent = async (id: string) => (await host!.listPlatformRequestHistory(t, s)).find((r) => r.id === id)!;
    const links = () => host!.admin.listConnectLinks(staff, { tenantId: t, scopeId: s });
    return {
      stub, t, s, clerk, deps, mails, drain, heard, intent, links,
      failSend: (e: Error | null) => (sendFails = e),
      advance: (ms: number) => (clock = new Date(clock.getTime() + ms)),
    };
  };

  it('mints the link as the person who asked, mails it, and keeps the URL out of the scope', async () => {
    const w = await world();
    const id = await w.stub.invoke<string>('books/invite-admin', ASK);
    expect(w.mails).toEqual([]); // nothing leaves inside the operation

    expect(await w.drain()).toMatchObject({ drained: 1, done: 1 });
    const [link] = await w.links();
    expect(link).toMatchObject({ provider: 'fortnox', status: 'outstanding', createdBy: w.clerk, subjectRef: 'client-42', vertical: 'books' });

    // The mail carries the link: its state names this row, as the person whose check passed.
    expect(w.mails).toHaveLength(1);
    const mail = w.mails[0]!;
    expect(mail).toMatchObject({ to: ASK.to, subject: ASK.subject });
    const url = mail.text.match(/https:\/\/\S+/)![0];
    expect(url.startsWith('https://app.substrat.example/api/integrations/fortnox/connect?token=')).toBe(true);
    const token = new URL(url).searchParams.get('token')!;
    expect(await verifyConnectState(CONNECT_STATE, token, Date.now())).toMatchObject({ linkId: link!.id, principal: w.clerk, scopeId: w.s });
    // The vertical's words are text: escaped in the HTML part, so they cannot pose as a second link.
    expect(mail.html).toContain('&lt;b&gt;Client AB&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>');

    expect(await w.heard()).toEqual([
      { type: CONNECT_LINK_SENT, request: id, attempts: 1, provider: 'fortnox', linkId: link!.id, expiresAt: link!.expiresAt, code: null, status: null, gaveUp: false },
    ]);
    const journal = JSON.stringify([await w.intent(id), await w.heard()]);
    expect(journal).not.toContain(token);
    expect(journal).not.toContain('token=');
    expect(await w.drain()).toMatchObject({ drained: 0 });
  });

  it('a transient mail failure waits and mails the same link; a refused mail revokes the link it minted', async () => {
    const w = await world();
    w.failSend(Object.assign(new Error('throttled'), { status: 503 }));
    const flaky = await w.stub.invoke<string>('books/invite-admin', ASK);
    expect(await w.drain()).toMatchObject({ pending: 1 });
    const [minted] = await w.links();
    expect(await w.intent(flaky)).toMatchObject({ status: 'pending', result: { linkId: minted!.id } });

    // Inside the wait: deferred, no attempt counted.
    w.advance(CONNECT_LINK_SEND_RETRY_BASE_MS / 2);
    await w.drain();
    expect((await w.intent(flaky)).attempts).toBe(1);

    w.failSend(null);
    w.advance(CONNECT_LINK_SEND_RETRY_BASE_MS);
    expect(await w.drain()).toMatchObject({ done: 1 });
    expect(await w.links()).toHaveLength(1); // the same link, signed again, not a second one
    expect((await w.heard()).at(-1)).toMatchObject({ type: CONNECT_LINK_SENT, linkId: minted!.id, attempts: 2 });

    w.failSend(Object.assign(new Error('mailbox does not exist'), { status: 400 }));
    const bounced = await w.stub.invoke<string>('books/invite-admin', ASK);
    expect(await w.drain()).toMatchObject({ failed: 1 });
    const second = (await w.links()).find((l) => l.id !== minted!.id)!;
    expect(second.status).toBe('revoked');
    expect((await w.heard()).at(-1)).toEqual(
      expect.objectContaining({ type: CONNECT_LINK_SEND_REFUSED, request: bounced, linkId: null, status: 400, gaveUp: false }),
    );
  });

  it('off, a request is refused with an event, and nothing is minted or mailed', async () => {
    const w = await world();
    w.deps.enabled = false;
    const id = await w.stub.invoke<string>('books/invite-admin', ASK);
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect([await w.links(), w.mails]).toEqual([[], []]);
    expect(await w.intent(id)).toMatchObject({ status: 'failed', lastError: CONNECT_LINK_SEND_OFF });
    expect(await w.heard()).toEqual([expect.objectContaining({ type: CONNECT_LINK_SEND_REFUSED, code: 'unavailable', status: 503 })]);
  });
});
