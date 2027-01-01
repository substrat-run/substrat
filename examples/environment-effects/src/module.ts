/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the
 * clock is `ctx.now()`, inputs parsed by the host against `spec/model.ts`, and the one mutation emits.
 *
 * `fixture/queue-mail` is the queued path of D-83's evidence: `requestEmail` writes a `send-email`
 * intent in this transaction, and the platform's drain delivers it afterwards. In the scope of a
 * named environment given connections of its own, a `from` is sent only through a mail connection
 * that scope owns, and no `from` at all is refused; in an install, as always.
 *
 * `fixture/request-connect` writes a `connect-credential` intent (K-58 step 6, #3374 decision (b)): the
 * platform's own form takes the sender addresses from the browser and stores the connection, so the
 * fixture makes no up-call and holds no platform credential.
 */
import { isPlatformRequest, listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, permissionKey, SEND_EMAIL_KIND } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, requestConnectCredential, requestEmail, ulid, type ModuleRegistration, type SqlMigration } from '@substrat-run/kernel';
import { fixtureEntities, fixtureOperations } from '../spec/model.js';

export const FIXTURE_PERM = {
  send: permissionKey.parse('fixture:send'),
  connect: permissionKey.parse('fixture:connect'),
};

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE fixture_mails (
      id           TEXT PRIMARY KEY,
      to_address   TEXT NOT NULL,
      from_address TEXT,
      created_at   TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/environment-effects',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(fixtureOperations, {
    permissions: {
      'fixture:send': 'Queue mail and read what became of it',
      'fixture:connect': "Ask the platform's form to store a loopback mail connection",
    },
  }),
  ...manifestEntities(fixtureEntities, {}),
  lists: listsDeclaredBy(fixtureOperations, fixtureEntities),
  // The SKU flag that gates loading (D-20): a tenant without this entitlement loads none of
  // these operations.
  entitlementKey: 'environment-effects',
});

/** The control-plane connector that delivers to the control plane's log (`LOOPBACK_MAIL=on`, TEST only). */
const LOOPBACK_MAIL = 'loopback-mail';

/** A value of an intent payload or result, read as a string when it is one. */
const field = (value: unknown, key: string): string | null => {
  if (typeof value !== 'object' || value === null) return null;
  const v = (value as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
};

const bound = operationsFor(fixtureOperations)({
  'fixture/queue-mail': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.send));
    const id = ulid();
    const now = ctx.now();
    ctx.sql.exec('INSERT INTO fixture_mails (id, to_address, from_address, created_at) VALUES (?, ?, ?, ?)', [id, input.to, input.from ?? null, now]);
    requestEmail(ctx, {
      to: input.to,
      ...(input.from ? { from: input.from } : {}),
      subject: `environment-effects fixture ${id}`,
      text: `A queued mail from the environment-effects fixture (${id}).`,
      html: `<p>A queued mail from the environment-effects fixture (${id}).</p>`,
      about: { entityType: 'mail', entityId: id },
    });
    ctx.emit({
      type: 'fixture.mail-queued',
      schemaVersion: 1,
      entity: { entityType: 'mail', entityId: id },
      piiClass: 'none',
      payload: { id },
    });
    return { id, to_address: input.to, from_address: input.from ?? null, created_at: now };
  },

  'fixture/mail-requests': async (ctx) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.send));
    const requests = ctx
      .platformRequests({ kind: SEND_EMAIL_KIND, limit: 50 })
      .filter(isPlatformRequest)
      .map((r) => ({
        id: r.id,
        status: r.status,
        attempts: r.attempts,
        from: field(r.payload, 'from'),
        to: field(r.payload, 'to'),
        lastError: r.lastError,
        messageId: field(r.result, 'messageId'),
        requestedAt: r.requestedAt,
        settledAt: r.settledAt,
      }));
    return { requests };
  },

  'fixture/request-connect': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.connect));
    const owner = input.owner ?? 'scope';
    const requestId = requestConnectCredential(ctx, {
      provider: LOOPBACK_MAIL,
      fields: [{ key: 'addresses', label: 'Sender addresses, comma-separated', secret: false, placeholder: 'fixture@example.test' }],
      label: `environment-effects fixture (${owner})`,
      owner,
      ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
    });
    return { requestId };
  },
});

export const fixtureModule: ModuleRegistration = { manifest, migrations, ...bound };
