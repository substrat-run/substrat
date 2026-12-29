import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  CONNECT_LINK_SEND_KIND,
  EMAIL_DEAD_LETTERED,
  dataSubjectId,
  EMAIL_REFUSED,
  EMAIL_SENT,
  EMAIL_VALIDITY_MAX_MS,
  MAX_PENDING_PLATFORM_REQUESTS,
  SEND_EMAIL_KIND,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type EmailOutcomePayload,
  type PrincipalId,
  type ScopeId,
  type SendEmailRequest,
  type TenantId,
} from '@substrat-run/contracts';
import {
  INERT_SCOPE_REASON,
  MAIL_FAILURE_WITHHELD,
  assertAllowed,
  liveIntentReceiver,
  messagesOf,
  requestEmail,
  ulid,
  webCryptoSecretBox,
  type ConsumerHandler,
  type OperationHandler,
  type OpsFailureInput,
  undeclaredOperations
} from '@substrat-run/kernel';
import {
  drainScopePlatformRequests,
  EMAIL_QUOTA_WAIT_MS,
  EMAIL_QUOTA_WAIT_ROOM,
  ENVIRONMENT_OWN_MAIL_UNWIRED,
  ENVIRONMENT_PLATFORM_MAIL_REFUSAL,
  MAX_EMAIL_SEND_ATTEMPTS,
  sendEmailHandler,
  VerticalClient,
  type SendEmailDeps,
} from '../src/index.js';
import { MAIL_ERROR_WITHHELD, withoutRecipient } from '../src/email-intent.js';

/**
 * #2102 end to end: an operation requests mail, the drain sends it, and the outcome comes back
 * as an event a consumer of the vertical receives — a real SQLite host behind the real platform
 * surface, so the settle and its event cross the same wire a hosted vertical speaks.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const SEND = permissionKey.parse('mailer:send');

const mailerMod = {
  manifest: moduleManifest.parse({
    id: '@test/mailer',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'mailer:send', description: 'send mail' }],
    events: {
      emits: [],
      consumes: [
        { type: EMAIL_SENT, schemaVersion: 1 },
        { type: EMAIL_REFUSED, schemaVersion: 1 },
        { type: EMAIL_DEAD_LETTERED, schemaVersion: 1 },
      ],
    },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'mailer',
  }),
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE delivery (request TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL)' },
  ],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'mailer/send': (async (ctx, input: SendEmailRequest) => {
      assertAllowed(await ctx.check(SEND));
      return requestEmail(ctx, input);
    }) as OperationHandler<never, unknown>,
    'mailer/send-then-throw': (async (ctx, input: SendEmailRequest) => {
      assertAllowed(await ctx.check(SEND));
      requestEmail(ctx, input);
      throw new Error('the operation failed after asking for the mail');
    }) as OperationHandler<never, unknown>,
    // Past `requestEmail`, which would refuse a malformed mail.
    'mailer/send-raw': (async (ctx, input: { payload: unknown }) => {
      assertAllowed(await ctx.check(SEND));
      return ctx.requestPlatform({ kind: SEND_EMAIL_KIND, payload: input.payload });
    }) as OperationHandler<never, unknown>,
    'mailer/deliveries': ((ctx) =>
      ctx.sql.query<{ request: string; type: string; payload: string }>(
        'SELECT request, type, payload FROM delivery',
      )) as OperationHandler<never, unknown>,
  }),
  consumers: Object.fromEntries(
    [EMAIL_SENT, EMAIL_REFUSED, EMAIL_DEAD_LETTERED].map((type) => [
      type,
      ((ctx, event) => {
        const payload = event.payload as EmailOutcomePayload;
        ctx.sql.exec('INSERT INTO delivery (request, type, payload) VALUES (?, ?, ?)', [
          payload.request,
          event.type,
          JSON.stringify(payload),
        ]);
      }) as ConsumerHandler,
    ]),
  ),
};

const MAIL: SendEmailRequest = { to: 'ada@example.com', subject: 'Kvitto', html: '<p>Tack</p>', text: 'Tack' };

/** A sender's refusal, shaped as a provider's: a status, and a `Retry-After` on a throttle. */
const providerError = (status: number, retryAfter?: number) =>
  Object.assign(new Error(`provider answered ${status}`), { status, ...(retryAfter ? { retryAfter } : {}) });

/** The platform's mail service with the account's quota for the day spent: a code, and no status. */
const quotaSpent = () => Object.assign(new Error('account daily sending quota exceeded'), { code: 'E_DAILY_LIMIT_EXCEEDED' });

/** A tenant send that failed in the provider: the relay's 502, the provider's answer as `cause`. */
const relayed = (cause: Error) => Object.assign(new Error('the mail connection could not send', { cause }), { status: 502 });

interface Sent {
  as: 'platform' | 'tenant' | 'own';
  to: string;
  from?: string;
}

describe('send-email as a transactional platform intent (#2102)', () => {
  let dir: string | undefined;
  let host: SqliteScopeHost | undefined;
  afterEach(async () => {
    await host?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    host = undefined;
    dir = undefined;
  });

  let staffOf: ReturnType<typeof platformActorId.parse>;
  /** `aligned`: the drain's clock starts at the host's own, for a validity the request is judged against. */
  const world = async (options: { aligned?: boolean } = {}) => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-email-intent-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(3)) });
    host.registerModule(mailerMod);
    const staff = platformActorId.parse(ulid());
    staffOf = staff;
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const clerk: PrincipalId = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `mail-${ulid().toLowerCase()}`, name: 'Mail' });
    await host.admin.grantEntitlement(staff, t, 'mailer');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'mailer' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'clerk', permissions: [SEND], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t, scopeId: s } });

    // The real platform surface over the host, and the client the control plane drains with.
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'clerk',
    });
    const client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) =>
        app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });

    const sent: Sent[] = [];
    const filed: Omit<OpsFailureInput, 'actor'>[] = [];
    let clock = options.aligned ? new Date() : new Date('2026-10-07T12:00:00.000Z');
    const hooks: { beforeSend?: () => void } = {};
    const senders = {
      platform: async (_mail: { to: string; subject: string; html: string; text: string }): Promise<{ messageId?: string }> => ({ messageId: `cf-${sent.length}` }),
      tenant: async (): Promise<{ messageId?: string }> => ({}),
    };
    const deps: SendEmailDeps = {
      mayEmail: async (vertical) => {
        hooks.beforeSend?.();
        return vertical === 'mailer';
      },
      sendAsPlatform: async (mail) => {
        const out = await senders.platform(mail);
        sent.push({ as: 'platform', to: mail.to });
        return out;
      },
      sendAsTenant: async (input) => {
        const out = await senders.tenant();
        sent.push({ as: 'tenant', to: input.to, from: input.from });
        return out;
      },
      now: () => clock,
    };
    const drain = (deliveryPath?: 'broker-kick' | 'drain') =>
      drainScopePlatformRequests(
        client,
        {
          tenantId: t,
          scopeId: s,
          vertical: 'mailer',
          scope: { kind: 'app', forkedFrom: null },
          lifecycle: { scope: 'active', tenant: 'active' },
          ...(deliveryPath ? { deliveryPath } : {}),
        },
        // A fresh handler per pass, as the control plane builds one per drain.
        { [SEND_EMAIL_KIND]: sendEmailHandler(deps) },
        { recordFailure: (entry) => void filed.push(entry) },
      );
    // #3530 step 6: the same scope drained as a named environment's given connections of its own,
    // whose mail the drain lets through only when the control plane says so (`ownConnectionKind`).
    const ownDeps: SendEmailDeps = {
      ...deps,
      sendAsOwn: async (input) => {
        sent.push({ as: 'own', to: input.to, from: input.from });
        return { messageId: 'own-0' };
      },
    };
    const drainEnvironment = (o: { mailLetThrough: boolean; wired?: boolean }) =>
      drainScopePlatformRequests(
        client,
        {
          tenantId: t,
          scopeId: s,
          vertical: 'mailer',
          scope: { kind: 'preview', forkedFrom: null },
          lifecycle: { scope: 'active', tenant: 'active' },
          reach: 'own',
        },
        { [SEND_EMAIL_KIND]: sendEmailHandler(o.wired === false ? deps : ownDeps) },
        o.mailLetThrough ? { ownConnectionKind: (kind) => kind === SEND_EMAIL_KIND } : {},
      );
    const stub = await host.getScope(clerk, t, s);
    const deliveries = async () =>
      (await stub.invoke<{ request: string; type: string; payload: string }[]>('mailer/deliveries')).map((d) => ({
        type: d.type,
        ...(JSON.parse(d.payload) as EmailOutcomePayload),
      }));
    const intent = async (id: string) => (await host!.listPlatformRequestHistory(t, s)).find((r) => r.id === id)!;
    return {
      hooks,
      stub,
      t,
      s,
      drain,
      drainEnvironment,
      sent,
      filed,
      senders,
      deliveries,
      intent,
      advance: (ms: number) => (clock = new Date(clock.getTime() + ms)),
    };
  };

  it('an operation that throws after requesting a send delivers nothing', async () => {
    const w = await world();
    await expect(w.stub.invoke('mailer/send-then-throw', MAIL)).rejects.toThrow(/failed after asking/);
    expect(await w.drain()).toMatchObject({ drained: 0 });
    expect(w.sent).toEqual([]);
    expect(await w.deliveries()).toEqual([]);
  });

  it('a committed send goes once, as the platform, and the vertical hears `email.sent` with the message id', async () => {
    const w = await world();
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, about: { entityType: 'receipt', entityId: 'r1' } });
    expect(w.sent).toEqual([]); // nothing leaves inside the operation

    expect(await w.drain()).toMatchObject({ drained: 1, done: 1 });
    expect(w.sent).toEqual([{ as: 'platform', to: 'ada@example.com' }]);
    expect(await w.deliveries()).toEqual([
      {
        type: EMAIL_SENT,
        request: id,
        about: { entityType: 'receipt', entityId: 'r1' },
        sender: 'platform',
        messageId: 'cf-0',
        attempts: 1,
        code: null,
        status: null,
      },
    ]);
    // Over: the next pass finds nothing to send.
    expect(await w.drain()).toMatchObject({ drained: 0 });
    expect(w.sent).toHaveLength(1);
  });

  // #3473: the readiness read attributes a sent mail by this field alone, so it must be the drain's.
  it.each(['broker-kick', 'drain', undefined] as const)('a sent mail records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const w = await world();
    const id = await w.stub.invoke<string>('mailer/send', MAIL);

    expect(await w.drain(deliveryPath)).toMatchObject({ done: 1 });
    const { result } = await w.intent(id);
    expect(result).toMatchObject({ sent: true, sender: 'platform' });
    if (deliveryPath) expect(result).toMatchObject({ deliveryPath });
    else expect(result).not.toHaveProperty('deliveryPath');
  });

  it.each([
    ['platform', undefined],
    ['tenant', 'kansli@acme.example'],
  ] as const)('a throttled %s send waits out Retry-After, then is delivered', async (as, from) => {
    const w = await world();
    let throttle = true;
    w.senders[as] = async () => {
      if (throttle) throw as === 'tenant' ? relayed(providerError(429, 120)) : providerError(429, 120);
      return { messageId: 'm-1' };
    };
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, ...(from ? { from } : {}) });

    expect(await w.drain()).toMatchObject({ pending: 1 });
    expect(await w.intent(id)).toMatchObject({ status: 'pending', attempts: 1 });
    throttle = false;

    // Inside the provider's two minutes: not tried, and no attempt counted.
    w.advance(60_000);
    await w.drain();
    expect(w.sent).toEqual([]);
    expect((await w.intent(id)).attempts).toBe(1);

    w.advance(61_000);
    expect(await w.drain()).toMatchObject({ done: 1 });
    expect(w.sent).toEqual([{ as, to: 'ada@example.com', ...(from ? { from } : {}) }]);
    expect(await w.deliveries()).toMatchObject([{ type: EMAIL_SENT, request: id, sender: as, messageId: 'm-1', attempts: 2 }]);
  });

  it.each([
    ['platform', undefined],
    ['tenant', 'kansli@acme.example'],
  ] as const)('a permanently refused %s send is not retried and emits `email.refused`', async (as, from) => {
    const w = await world();
    w.senders[as] = async () => {
      throw as === 'tenant' ? relayed(providerError(403)) : providerError(400);
    };
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, ...(from ? { from } : {}) });

    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(await w.intent(id)).toMatchObject({ status: 'failed', attempts: 1 });
    expect(await w.deliveries()).toMatchObject([
      { type: EMAIL_REFUSED, request: id, sender: as, attempts: 1, status: as === 'tenant' ? 403 : 400 },
    ]);
  });

  it.each([
    ['platform', undefined],
    ['tenant', 'kansli@acme.example'],
  ] as const)('a %s send that never stops failing dead-letters after the bound', async (as, from) => {
    const w = await world();
    w.senders[as] = async () => {
      throw as === 'tenant' ? relayed(providerError(503)) : providerError(503);
    };
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, ...(from ? { from } : {}) });

    for (let pass = 1; pass < MAX_EMAIL_SEND_ATTEMPTS; pass++) {
      await w.drain();
      expect(await w.deliveries()).toEqual([]);
      w.advance(60 * 60_000); // past any backoff
    }
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(await w.intent(id)).toMatchObject({ status: 'failed', attempts: MAX_EMAIL_SEND_ATTEMPTS });
    expect(await w.deliveries()).toMatchObject([
      { type: EMAIL_DEAD_LETTERED, request: id, sender: as, attempts: MAX_EMAIL_SEND_ATTEMPTS, status: 503 },
    ]);
  });

  it('a mailbox that answers 429 is not tried again in the same pass', async () => {
    const w = await world();
    let calls = 0;
    w.senders.tenant = async () => {
      calls++;
      throw relayed(providerError(429, 30));
    };
    const from = 'kansli@acme.example';
    const first = await w.stub.invoke<string>('mailer/send', { ...MAIL, from });
    const second = await w.stub.invoke<string>('mailer/send', { ...MAIL, from });

    expect(await w.drain()).toMatchObject({ drained: 2, pending: 2 });
    expect(calls).toBe(1);
    expect((await w.intent(first)).attempts).toBe(1);
    expect((await w.intent(second)).attempts).toBe(0); // deferred, never tried
  });

  // #4374: ten attempts end within about three hours, and the quota is back within a day.
  it('a mail refused by the spent daily quota waits for the next day and is sent, on one counted attempt', async () => {
    const w = await world();
    let calls = 0;
    const open = w.senders.platform;
    w.senders.platform = async () => {
      calls++;
      throw quotaSpent();
    };
    const first = await w.stub.invoke<string>('mailer/send', MAIL);
    const second = await w.stub.invoke<string>('mailer/send', { ...MAIL, to: 'bo@example.com' });

    const passes = MAX_EMAIL_SEND_ATTEMPTS + 2;
    for (let pass = 0; pass < passes; pass++) {
      expect(await w.drain()).toMatchObject({ pending: 2, failed: 0 });
      w.advance(60 * 60_000);
    }
    // One call per pass learns it for every mail, and only the first refusal is an attempt.
    expect(calls).toBe(passes);
    expect(await w.intent(first)).toMatchObject({ status: 'pending', attempts: 1, lastError: expect.stringContaining('daily mail quota') });
    expect((await w.intent(second)).attempts).toBe(0);

    w.senders.platform = open;
    expect(await w.drain()).toMatchObject({ done: 2 });
    expect(w.sent.map((m) => m.to)).toEqual(['ada@example.com', 'bo@example.com']);
  });

  it('a mail still refused by the daily quota after 48 hours ends as dead-lettered, and says why', async () => {
    expect(EMAIL_QUOTA_WAIT_MS).toBe(48 * 60 * 60_000);
    const w = await world();
    w.senders.platform = async () => {
      throw quotaSpent();
    };
    const id = await w.stub.invoke<string>('mailer/send', MAIL);
    // The row is stamped by the scope's own clock, so the wait is measured from there.
    const left = Date.parse((await w.intent(id)).requestedAt) + EMAIL_QUOTA_WAIT_MS - w.advance(0).getTime();
    await w.drain();
    w.advance(left - 1);
    expect(await w.drain()).toMatchObject({ pending: 1 });

    w.advance(1);
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(await w.intent(id)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('still spent 48 hours after') });
    expect(await w.deliveries()).toMatchObject([{ type: EMAIL_DEAD_LETTERED, request: id, attempts: 2 }]);
  });

  // #5488: a link or a code says how long it works, and the mail waits for the quota as long as that.
  it('a mail that says how long it is valid waits for the quota until then, is sent when it returns, and is given up once it has passed', async () => {
    const w = await world({ aligned: true });
    const hours = (n: number) => new Date(w.advance(0).getTime() + n * 3_600_000).toISOString();
    let calls = 0;
    const open = w.senders.platform;
    w.senders.platform = async () => {
      calls++;
      throw quotaSpent();
    };
    const code = await w.stub.invoke<string>('mailer/send', { ...MAIL, clearOnSettle: true, expiresAt: hours(30) });
    const late = await w.stub.invoke<string>('mailer/send', { ...MAIL, to: 'bo@example.com', clearOnSettle: true, expiresAt: hours(15) });
    const plain = await w.stub.invoke<string>('mailer/send', { ...MAIL, to: 'cy@example.com', clearOnSettle: true });
    // Past ten attempts, the mail without a validity is over; the two with one still wait.
    for (let pass = 0; pass < MAX_EMAIL_SEND_ATTEMPTS + 1; pass++) {
      await w.drain();
      w.advance(60 * 60_000);
    }
    expect(await w.intent(plain)).toMatchObject({ status: 'failed' });
    expect(await w.intent(code)).toMatchObject({ status: 'pending', attempts: 1 });
    // The link or code stays in the waiting request, which is where the platform reads it from, until it is over.
    expect(JSON.stringify((await w.intent(code)).payload)).toContain(MAIL.html);
    // The one valid for 15 hours passes while the quota is still spent: given up, not sent.
    w.advance(5 * 3_600_000);
    expect(await w.drain()).toMatchObject({ pending: 1, failed: 1 });
    expect(await w.intent(late)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('only valid until') });
    expect((await w.deliveries()).find((d) => d.request === late)).toMatchObject({ type: EMAIL_REFUSED });
    // Over by a passed validity: the message is gone from the request, and only who and how it ended stays.
    expect(JSON.stringify((await w.intent(late)).payload)).not.toContain(MAIL.html);
    expect(JSON.stringify((await w.intent(late)).payload)).toContain('bo@example.com');
    w.senders.platform = open;
    expect(await w.drain()).toMatchObject({ done: 1 });
    expect(w.sent.map((m) => m.to)).toEqual(['ada@example.com']);
    // Over by being sent: cleared the same way.
    expect(JSON.stringify((await w.intent(code)).payload)).not.toContain(MAIL.html);
    expect(calls).toBeGreaterThan(0);
  });

  it('a mail whose validity has passed is not sent at all, whoever would send it and whatever the quota says', async () => {
    const w = await world({ aligned: true });
    const soon = new Date(w.advance(0).getTime() + 3_600_000).toISOString();
    const ids = [
      await w.stub.invoke<string>('mailer/send', { ...MAIL, expiresAt: soon }),
      await w.stub.invoke<string>('mailer/send', { ...MAIL, clearOnSettle: true, expiresAt: soon }),
      await w.stub.invoke<string>('mailer/send', { ...MAIL, from: 'kansli@acme.example', expiresAt: soon }),
    ];
    w.advance(2 * 3_600_000);
    expect(await w.drain()).toMatchObject({ failed: 3 });
    expect(w.sent).toEqual([]);
    for (const id of ids) expect(await w.intent(id)).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('checks the validity again right before the send: a mail that passes while its checks are awaited is not sent', async () => {
    const w = await world({ aligned: true });
    const soon = new Date(w.advance(0).getTime() + 3_600_000).toISOString();
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, clearOnSettle: true, expiresAt: soon });
    w.hooks.beforeSend = () => w.advance(2 * 3_600_000); // the time passes between picking the row up and the send
    w.advance(60_000);
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(w.sent).toEqual([]);
    expect(await w.intent(id)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('only valid until') });
  });

  it('refuses, in the operation, a validity that has passed or is more than 48 hours away; exactly 48 hours is allowed, and none is today\'s mail', async () => {
    const w = await world({ aligned: true });
    const at = (ms: number) => new Date(w.advance(0).getTime() + ms).toISOString();
    for (const expiresAt of [at(-1), at(0), at(EMAIL_VALIDITY_MAX_MS + 1_000), 'next week']) {
      await expect(w.stub.invoke('mailer/send', { ...MAIL, expiresAt })).rejects.toThrow();
    }
    await w.stub.invoke('mailer/send', { ...MAIL, expiresAt: at(EMAIL_VALIDITY_MAX_MS) });
    await w.stub.invoke('mailer/send', MAIL);
    expect(await w.drain()).toMatchObject({ done: 2 });
  });

  it('waiting mail takes a quarter of the scope’s places: the rest, a link or a code, and a tenant’s own sender keep the ten attempts', async () => {
    expect(EMAIL_QUOTA_WAIT_ROOM).toBe(MAX_PENDING_PLATFORM_REQUESTS / 4);
    const w = await world();
    w.senders.platform = async () => {
      throw quotaSpent();
    };
    w.senders.tenant = async () => {
      throw relayed(quotaSpent());
    };
    const code = await w.stub.invoke<string>('mailer/send', { ...MAIL, clearOnSettle: true });
    const own = await w.stub.invoke<string>('mailer/send', { ...MAIL, from: 'kansli@acme.example' });
    const waiting: string[] = [];
    for (let n = 0; n < EMAIL_QUOTA_WAIT_ROOM; n++) waiting.push(await w.stub.invoke<string>('mailer/send', MAIL));
    const past = await w.stub.invoke<string>('mailer/send', MAIL);

    for (let pass = 0; pass < MAX_EMAIL_SEND_ATTEMPTS; pass++) {
      await w.drain();
      w.advance(60 * 60_000); // past any backoff
    }
    for (const id of [code, own, past]) expect(await w.intent(id)).toMatchObject({ status: 'failed', attempts: MAX_EMAIL_SEND_ATTEMPTS });
    for (const id of waiting) expect((await w.intent(id)).status).toBe('pending');
  });

  it('a vertical without the email-sender grant is refused, and told so', async () => {
    const w = await world();
    const id = await w.stub.invoke<string>('mailer/send', MAIL);
    const outcome = await drainScopePlatformRequests(
      { listPlatformRequests: async () => [await w.intent(id)], settlePlatformRequest: async () => undefined },
      {
        tenantId: tenantId.parse(ulid()),
        scopeId: scopeId.parse(ulid()),
        vertical: 'someone-else',
        scope: { kind: 'app', forkedFrom: null },
        lifecycle: { scope: 'active', tenant: 'active' },
      },
      {
        [SEND_EMAIL_KIND]: sendEmailHandler({
          mayEmail: async () => false,
          sendAsPlatform: async () => ({}),
          sendAsTenant: async () => ({}),
        }),
      },
    );
    expect(outcome).toMatchObject({ failed: 1 });
    expect(w.sent).toEqual([]);
  });

  it("an environment's mail goes through its own mail connection alone, and only once the control plane lets it through (#3530 step 6)", async () => {
    const w = await world();
    const from = 'kansli@acme.example';
    const held = await w.stub.invoke<string>('mailer/send', { ...MAIL, from });

    // The default: an environment's mail is settled inert, as every preview's is.
    expect(await w.drainEnvironment({ mailLetThrough: false })).toMatchObject({ failed: 1 });
    expect(await w.intent(held)).toMatchObject({ status: 'failed', lastError: INERT_SCOPE_REASON });
    expect(w.sent).toEqual([]);

    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, from });
    expect(await w.drainEnvironment({ mailLetThrough: true })).toMatchObject({ done: 1 });
    // Through its own connection, never the tenant's and never as the platform.
    expect(w.sent).toEqual([{ as: 'own', to: 'ada@example.com', from }]);
    expect((await w.intent(id)).result).toMatchObject({ sent: true, sender: 'tenant', own: true, messageId: 'own-0' });
    expect(await w.deliveries()).toMatchObject([{ type: EMAIL_SENT, request: id, sender: 'tenant', messageId: 'own-0' }]);
  });

  it.each([
    ['with no `from`, which would send as the platform', undefined, true, ENVIRONMENT_PLATFORM_MAIL_REFUSAL],
    ['where no own-connection sender is wired', 'kansli@acme.example', false, ENVIRONMENT_OWN_MAIL_UNWIRED],
  ] as const)("an environment's mail %s is refused, final, and nothing is sent (#3530 step 6)", async (_, from, wired, error) => {
    const w = await world();
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, ...(from ? { from } : {}) });

    expect(await w.drainEnvironment({ mailLetThrough: true, wired })).toMatchObject({ failed: 1 });
    expect(w.sent).toEqual([]);
    expect(await w.intent(id)).toMatchObject({ status: 'failed', lastError: error });
    expect(await w.deliveries()).toMatchObject([{ type: EMAIL_REFUSED, request: id, code: 'precondition_failed' }]);
  });

  it('a subject erasure cancels a held send to that person and leaves no address in the row', async () => {
    const w = await world();
    const person = dataSubjectId.parse(ulid());
    const other = dataSubjectId.parse(ulid());
    const theirs = await w.stub.invoke<string>('mailer/send', { ...MAIL, subjectId: person });
    const kept = await w.stub.invoke<string>('mailer/send', { ...MAIL, to: 'bo@example.com', subjectId: other });

    await host!.admin.shredSubject(staffOf, w.t, w.s, person);

    const erased = await w.intent(theirs);
    expect(erased.status).toBe('failed'); // cancelled before it was ever sent
    expect(JSON.stringify(erased.payload)).not.toContain('ada@example.com');
    expect((await w.intent(kept)).status).toBe('pending');

    await w.drain();
    expect(w.sent).toEqual([{ as: 'platform', to: 'bo@example.com' }]);
  });

  it('keeps what a refusal quotes of the mail out of the row and the failure record', async () => {
    const w = await world();
    w.senders.platform = async () => {
      throw Object.assign(new Error('refused link https://app.example/r?t=s3cr3t42 to ada@example.com (code 918273), error 10021'), { status: 400 });
    };
    const id = await w.stub.invoke<string>('mailer/send', { ...MAIL, text: 'https://app.example/r?t=s3cr3t42 or 918273' });
    await w.drain();
    const row = await w.intent(id);
    expect(row.lastError).toContain('to [recipient]');
    expect(row.lastError).toContain('10021');
    expect(row.lastError).not.toMatch(/s3cr3t42|918273|ada@/);
  });

  it.each([
    ['a refusal', { status: 400 }, 'failed'],
    ['a transient answer', { status: 503 }, 'pending'],
  ])('%s that names the recipient is kept without the address, in any case and as a URL carries it', async (_what, extra, status) => {
    const w = await world();
    w.senders.platform = async () => {
      throw Object.assign(new Error('no mailbox Ada@Example.com, see https://provider.example/why?to=ada%40example.com'), extra);
    };
    const id = await w.stub.invoke<string>('mailer/send', MAIL);
    await w.drain();
    expect(await w.intent(id)).toMatchObject({
      status,
      lastError: 'no mailbox [recipient], see https://provider.example/why?to=[recipient]',
    });
  });

  it.each([
    ['any case, plain or in a URL', 'ADA@example.com and ada%40Example.com', '[recipient] and [recipient]'],
    ['any other address, but not the sending one', 'cc eve@other.example, eve%40other.example from Desk@acme.example', 'cc [address], [address] from Desk@acme.example'],
    ['the part before the @ where it stands for the address', 'mailbox ada is full; user "ada" <ada>', 'mailbox [recipient] is full; user "[recipient]" <[recipient]>'],
    ['not the same letters as a word', 'ada is not a parameter; account adapter', 'ada is not a parameter; account adapter'],
  ])('takes out of what a sender said: %s', (_what, said, kept) => {
    for (const kind of [SEND_EMAIL_KIND, CONNECT_LINK_SEND_KIND]) {
      expect(withoutRecipient(kind, { to: 'ada@example.com', from: 'desk@acme.example' }, said)).toBe(kept);
    }
    expect(withoutRecipient('connector:test', { to: 'ada@example.com' }, said)).toBe(said);
  });

  it('reads a sender\'s answer of any length without slowing down on it', () => {
    const said = 'a'.repeat(200_000);
    expect(withoutRecipient(SEND_EMAIL_KIND, { to: 'ada@example.com' }, said)).toBe(said);
  });

  it.each([
    ['an unpaired surrogate', '\ud800@example.com'],
    ['longer than any address', `${'a'.repeat(400)}@example.com`],
  ])('an address that cannot be looked for withholds the reason, and never holds up the mail behind it: %s', async (_what, to) => {
    expect(withoutRecipient(SEND_EMAIL_KIND, { to }, `no mailbox for ${to}`)).toBe(MAIL_ERROR_WITHHELD);
    const w = await world();
    w.senders.platform = async (mail) => {
      if (mail.to !== MAIL.to) throw Object.assign(new Error(`no mailbox for ${mail.to}`), { status: 400 });
      return { messageId: 'm' };
    };
    const bad = await w.stub.invoke<string>('mailer/send-raw', { payload: { ...MAIL, to } });
    const good = await w.stub.invoke<string>('mailer/send', MAIL);
    await w.drain();
    expect(await w.intent(bad)).toMatchObject({ status: 'failed', lastError: MAIL_ERROR_WITHHELD });
    expect((await w.intent(good)).status).toBe('done');
    expect(w.sent).toEqual([{ as: 'platform', to: MAIL.to }]);
  });

  it('a failure record says the code and the stage, and that the answer is on the request', async () => {
    const w = await world();
    w.senders.platform = async () => {
      throw Object.assign(new Error('no mailbox for Ada Lovelace'), { status: 400 });
    };
    const id = await w.stub.invoke<string>('mailer/send', MAIL);
    await w.drain();
    expect((await w.intent(id)).lastError).toContain('Ada Lovelace');
    expect(w.filed).toHaveLength(1);
    expect(JSON.stringify(w.filed)).not.toContain('Ada');
    expect(w.filed[0]).toMatchObject({ operation: `intent.${SEND_EMAIL_KIND}`, stage: 'terminal' });
    expect(JSON.stringify(w.filed)).toContain(MAIL_FAILURE_WITHHELD);
  });

  it('a mail handed to the broker is sent whole from its own row, after a failed attempt and a redelivery too', async () => {
    const w = await world();
    const got: unknown[] = [];
    w.senders.platform = async (mail) => {
      if (got.push({ subject: mail.subject, html: mail.html, text: mail.text, to: mail.to }) === 1) throw providerError(503);
      return { messageId: 'm' };
    };
    const id = await w.stub.invoke<string>('mailer/send', MAIL);
    const intent = await w.intent(id);
    const [message] = messagesOf(
      'intent',
      [{ id, kind: SEND_EMAIL_KIND, payload: JSON.stringify(intent.payload), requested_by: '{}', impersonation: null, requested_at: intent.requestedAt }],
      { tenantId: w.t, scopeId: w.s },
    );
    expect(message!.body).not.toMatch(/Tack|ada@/);
    const receiver = liveIntentReceiver({
      state: async (m) => ((await w.intent(m.id)).status === 'pending' ? 'pending' : 'settled'),
      drive: async () => {
        w.advance(24 * 60 * 60_000);
        await w.drain('broker-kick');
        return 'driven';
      },
      settleWaitsMs: [0],
      sleep: async () => {},
    });
    await expect(receiver.deliver(message!)).rejects.toThrow(/still pending/);
    expect((await w.intent(id)).payload).toMatchObject(MAIL);
    await receiver.deliver(message!);
    expect(got).toEqual([MAIL, MAIL]);
    expect((await w.intent(id)).status).toBe('done');
    // Settled, a late copy of the message asks for nothing.
    await receiver.deliver(message!);
    expect(got).toHaveLength(2);
  });

  it('module code is refused a malformed mail inside the operation, not at drain time', async () => {
    const w = await world();
    await expect(w.stub.invoke('mailer/send', { ...MAIL, to: 'not an address' })).rejects.toThrow();
    await expect(
      w.stub.invoke('mailer/send', { ...MAIL, attachments: [{ attachmentId: 'a1' }] }),
    ).rejects.toThrow(/attachments ride only with `from`/);
    expect(await w.drain()).toMatchObject({ drained: 0 });
  });
});
