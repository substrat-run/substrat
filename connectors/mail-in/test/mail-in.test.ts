import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAIL_IN_MAX_BYTES_PER_DAY,
  MAIL_IN_MAX_MESSAGES_PER_HOUR,
  MAIL_IN_MAX_MESSAGE_BYTES,
  MAIL_IN_PROVIDER,
  connectionId,
  mailInChange,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type MailInChange,
} from '@substrat-run/contracts';
import { assertAllowed, ulid, webCryptoSecretBox, type OperationHandler } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { testOperations } from '@substrat-run/contract-tests';
import { mintedConnectionBook, mintedConnectionDoor, mintedConnectionsByAccount } from '@substrat-run/control-plane-api';
import {
  BINDING_KEY,
  DEFAULT_MAIL_IN_LIMITS,
  MAX_DELIVERY_ATTEMPTS,
  MailInError,
  SMTP_REFUSALS,
  acceptInboundMail,
  addressOf,
  authVerdict,
  deliverInboundMail,
  headerFields,
  mailInAddressOf,
  mailInStandingOf,
  memoryMailInStore,
  messageEntries,
  mintLocalPart,
  probeMailInConnection,
  readBinding,
  runMailInCall,
  requestMailInAddress,
  revokeMailInAddress,
  rotateMailInAddress,
  sweepMailIn,
  type MailInLanding,
  type MailInLimits,
} from '../src/index.js';
import { MESSAGE_PREFIX, QUOTA_KEY, STATS_KEY, type MailInMessageEntry } from '../src/address.js';

/**
 * Inbound mail end to end on the pure adapter (#2611): a real scope running a vertical module that
 * declares a mail-in landing, an address minted for it, messages accepted the way the control
 * plane's `email()` handler hands them over, and delivery landing through the vertical's own
 * operation as the address's connection — attachment bytes included.
 */

const RECEIVE = permissionKey.parse('docs:receive-mail');
const READ = permissionKey.parse('docs:read');
const DOMAIN = 'in.example.test';
const LANDING: MailInLanding = { operation: 'docs/receive-mail', permission: RECEIVE };

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A raw message, CRLF-joined, with Cloudflare's stamp first unless `auth` is null. */
function mail(o: {
  from?: string;
  to?: string;
  messageId?: string | null;
  subject?: string;
  auth?: string | null;
  extraHeaders?: string[];
  attachment?: { filename: string; contentType: string; bytes: Uint8Array };
  text?: string;
}): Uint8Array {
  const boundary = 'b0undary';
  const auth =
    o.auth === null
      ? []
      : [`Authentication-Results: ${o.auth ?? 'mx.cloudflare.net; dkim=pass header.d=supplier.example header.s=s1; spf=pass smtp.mailfrom=billing@supplier.example; dmarc=pass header.from=supplier.example'}`];
  const head = [
    ...auth,
    ...(o.extraHeaders ?? []),
    `From: Supplier Billing <${o.from ?? 'billing@supplier.example'}>`,
    `To: ${o.to ?? 'someone@example.test'}`,
    `Subject: ${o.subject ?? 'Invoice 1042'}`,
    'Date: Mon, 26 Oct 2026 09:00:00 +0000',
    ...(o.messageId === null ? [] : [`Message-ID: ${o.messageId ?? '<inv-1042@supplier.example>'}`]),
    'MIME-Version: 1.0',
  ];
  const text = o.text ?? 'Please find the invoice attached.';
  if (!o.attachment) {
    return new TextEncoder().encode([...head, 'Content-Type: text/plain; charset=utf-8', '', text, ''].join('\r\n'));
  }
  const b64 = Buffer.from(o.attachment.bytes).toString('base64');
  return new TextEncoder().encode(
    [
      ...head,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
      `--${boundary}`,
      `Content-Type: ${o.attachment.contentType}; name="${o.attachment.filename}"`,
      `Content-Disposition: attachment; filename="${o.attachment.filename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      b64,
      `--${boundary}--`,
      '',
    ].join('\r\n'),
  );
}

const PDF = new TextEncoder().encode('%PDF-1.7 a supplier invoice, as bytes');

async function world(opts: { landing?: MailInLanding | null; failTimes?: number; failAttachmentTimes?: number; raw?: unknown; noEntity?: boolean; failRawTimes?: number } = {}) {
  dir = mkdtempSync(join(tmpdir(), 'substrat-mail-in-'));
  const landed: MailInChange[] = [];
  const fail = { times: opts.failTimes ?? 0, attachmentTimes: opts.failAttachmentTimes ?? 0, rawTimes: opts.failRawTimes ?? 0 };
  /** Runs inside the operation as a `message` change lands, while the delivery is mid-run. */
  const during: { message?: (change: MailInChange) => Promise<void> } = {};
  const docsMod = {
    manifest: moduleManifest.parse({
      id: '@test/docs',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [
        { key: 'docs:receive-mail', description: 'land a mailed document' },
        { key: 'docs:read', description: 'read a document and its files' },
      ],
      events: { emits: [{ type: 'attachment.added', schemaVersion: 1 }, { type: 'attachment.removed', schemaVersion: 1 }], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [{ entityType: 'document', readPermission: 'docs:read', writePermission: 'docs:receive-mail' }],
      entitlementKey: 'docs',
    }),
    ...testOperations({
      'docs/receive-mail': (async (ctx, input: unknown) => {
        assertAllowed(await ctx.check(RECEIVE));
        const change = mailInChange.parse(input);
        if (change.change === 'message' && fail.times > 0) {
          fail.times -= 1;
          throw new Error('the vertical could not take it this time');
        }
        if (change.change === 'attachment' && fail.attachmentTimes > 0) {
          fail.attachmentTimes -= 1;
          throw new Error('the vertical could not record the file this time');
        }
        if (change.change === 'raw' && fail.rawTimes > 0) {
          fail.rawTimes -= 1;
          throw new Error('the vertical could not record the original this time');
        }
        landed.push(change);
        if (change.change === 'message') {
          await during.message?.(change);
          if (opts.noEntity) return { raw: true };
          return { entity: { entityType: 'document', entityId: `doc-${change.messageId.slice(0, 12)}` }, ...(opts.raw !== undefined ? { raw: opts.raw } : {}) };
        }
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
  host.registerModule(docsMod);
  const actor = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const reader = principalId.parse(ulid());
  await host.admin.createTenant(actor, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(actor, t, 'docs');
  await host.provisionScope(actor, { tenantId: t, scopeId: s, vertical: 'docs' });
  await host.admin.activateScope(actor, t, s);
  await host.admin.defineRole(actor, t, { key: 'reader', permissions: [READ], source: 'vertical' });
  await host.admin.assignRole(actor, { principalId: reader, roleKey: 'reader', node: { tenantId: t, scopeId: s } });
  await host.provisionBlobStore(actor, { tenantId: t, vertical: 'docs', binding: 'ATTACHMENTS' });

  const clock = { now: new Date('2026-10-26T09:00:00.000Z') };
  const store = memoryMailInStore();
  const landing = opts.landing === undefined ? LANDING : opts.landing;
  const deps = {
    actor,
    store,
    domain: DOMAIN,
    landingOf: async () => landing,
    now: () => clock.now,
  };
  // The connector is handed what the control plane hands it (#3377): the platform's own doors.
  const book = (tenant = t) => mintedConnectionBook(host, actor, tenant, MAIL_IN_PROVIDER);
  const door = (id: string) => mintedConnectionDoor(host, id);
  const recipients = mintedConnectionsByAccount(host, actor, MAIL_IN_PROVIDER);
  const request = (allowlist?: string[]) => requestMailInAddress(book(), deps, { scopeId: s, createdBy: reader, ...(allowlist ? { allowlist } : {}) });
  const send = (to: string, raw: Uint8Array, envelopeFrom = 'billing@supplier.example') =>
    acceptInboundMail(recipients, deps, { to, envelopeFrom, rawSize: raw.byteLength, raw: async () => raw });
  const advance = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  const files = async (entityId: string) => (await host.attachments(reader, t, s)).list({ entityType: 'document', entityId });
  const live = async () => (await host.admin.listConnections(actor, { tenantId: t, provider: MAIL_IN_PROVIDER })).filter((c) => !c.revokedAt);
  /** A second live address on the scope, as two requests racing to mint leave one before they settle. */
  const duplicate = async (of: { connectionId: string }) => {
    const binding = (await readBinding(door(of.connectionId).state))!;
    const local = mintLocalPart('docs');
    const id = connectionId.parse(ulid());
    const address = addressOf(local, DOMAIN);
    await host.admin.createConnection(actor, { id, tenantId: t, vertical: 'docs', provider: MAIL_IN_PROVIDER, label: address, externalAccountRef: local, secret: { address }, createdBy: reader });
    await host.admin.grantToConnection(actor, { connectionId: id, permission: RECEIVE, node: { tenantId: t, scopeId: s }, grantedBy: actor });
    await host.admin.putConnectorState(id, BINDING_KEY, { ...binding, address });
    return address;
  };
  return { host, deps, actor, t, s, reader, store, landed, fail, during, book, door, recipients, request, send, advance, files, live, duplicate };
}

describe('the address', () => {
  it('is minted once per scope, as its own connection holding the declared key on that scope', async () => {
    const w = await world();
    const first = await w.request();
    expect(first.address).toMatch(/^mail\+docs-[a-z2-7]{16}@in\.example\.test$/);
    expect(first.operation).toBe('docs/receive-mail');
    const again = await w.request();
    expect(again.address).toBe(first.address);

    const [conn, ...others] = await w.host.admin.listConnections(w.actor, { tenantId: w.t, provider: MAIL_IN_PROVIDER });
    expect(others).toHaveLength(0);
    expect(conn!.label).toBe(first.address);
    expect(conn!.createdBy).toBe(w.reader);
    const grants = await w.host.connectionGrantsInScope(w.t, w.s);
    expect(grants.filter((g) => g.connectionId === conn!.id).map((g) => g.permission)).toEqual([RECEIVE]);
  });

  it('stands as the settings screen reads it: the address, the declared landing, whether mail is received', async () => {
    const w = await world();
    const standing = () => mailInStandingOf(w.book(w.t), w.deps, w.s);
    expect(await standing()).toEqual({ address: null, landing: LANDING, receiving: true });
    const a = await w.request();
    expect(await standing()).toMatchObject({ address: { address: a.address }, landing: LANDING, receiving: true });
    expect(await mailInStandingOf(w.book(w.t), { ...w.deps, domain: undefined }, w.s)).toMatchObject({ receiving: false });
    // Not this tenant's scope, or none at all: the same 404.
    await expect(mailInStandingOf(w.book(tenantId.parse(ulid())), w.deps, w.s)).rejects.toMatchObject({ status: 404 });
    await expect(mailInStandingOf(w.book(w.t), w.deps, scopeId.parse(ulid()))).rejects.toMatchObject({ status: 404 });
    expect(await mailInStandingOf(w.book(w.t), { ...w.deps, landingOf: async () => null }, w.s)).toMatchObject({ landing: null });
  });

  it('is one address when two requests race to mint, and both answer it', async () => {
    const w = await world();
    const [a, b] = await Promise.all([w.request(), w.request()]);
    expect(a.address).toBe(b.address);
    expect(await w.live()).toHaveLength(1);
  });

  it('is refused for a vertical that declares no mail-in landing, and on a deployment with no domain', async () => {
    const w = await world({ landing: null });
    await expect(w.request()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/declares no mail-in landing/) });
    await expect(requestMailInAddress(w.book(), { ...w.deps, domain: undefined }, { scopeId: w.s, createdBy: w.reader })).rejects.toBeInstanceOf(MailInError);
  });

  it('rotates: the old address is refused, the new one delivers, and mail in flight moves with it', async () => {
    const w = await world({ failTimes: 1 });
    const old = await w.request(['@supplier.example']);
    expect((await w.send(old.address, mail({ to: old.address }))).accepted).toBe(true);
    const oldConn = (await w.send(old.address, mail({ to: old.address }))) as { connectionId: string };
    // Fails once, so it is still pending when the address rotates.
    await sweepMailIn(w.door(oldConn.connectionId as never), w.deps);

    const next = await rotateMailInAddress(w.book(), w.deps, { scopeId: w.s, createdBy: w.reader });
    expect(next.address).not.toBe(old.address);
    expect(next.allowlist).toEqual(['@supplier.example']);
    expect(next.stats.pending).toBe(1);
    expect(await w.send(old.address, mail({ to: old.address, messageId: '<other@supplier.example>' }))).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.unknown });

    w.advance(60 * 60 * 1000);
    expect(await sweepMailIn(w.door(next.connectionId), w.deps)).toMatchObject({ delivered: 1 });
    expect(w.landed.filter((c) => c.change === 'message')).toHaveLength(1);
    expect((await mailInAddressOf(w.book(), w.s))!.address).toBe(next.address);
  });

  it('rotates and revokes every live address the scope holds, not only the first', async () => {
    const w = await world();
    const a = await w.request();
    const extra = await w.duplicate(a);
    expect(await w.send(extra, mail({ to: extra }))).toMatchObject({ accepted: true });

    const next = await rotateMailInAddress(w.book(), w.deps, { scopeId: w.s, createdBy: w.reader });
    expect((await w.live()).map((c) => c.id)).toEqual([next.connectionId]);
    expect(next.stats.pending).toBe(1);
    for (const old of [a.address, extra]) {
      expect(await w.send(old, mail({ to: old, messageId: '<after-rotate@supplier.example>' }))).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.unknown });
    }

    const again = await w.duplicate(next);
    expect(await revokeMailInAddress(w.book(), w.deps, { scopeId: w.s })).toBe(true);
    expect(await w.live()).toHaveLength(0);
    expect(await w.send(again, mail({ to: again, messageId: '<after-revoke@supplier.example>' }))).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.unknown });
  });

  it('revokes: mail is refused from then on, and what was waiting is deleted', async () => {
    const w = await world();
    const a = await w.request();
    await w.send(a.address, mail({ to: a.address }));
    expect(w.store.keys()).toHaveLength(1);
    expect(await revokeMailInAddress(w.book(), w.deps, { scopeId: w.s })).toBe(true);
    expect(w.store.keys()).toHaveLength(0);
    expect(await mailInAddressOf(w.book(), w.s)).toBeNull();
    expect(await w.send(a.address, mail({ to: a.address, messageId: '<later@supplier.example>' }))).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.unknown });
    expect(await revokeMailInAddress(w.book(), w.deps, { scopeId: w.s })).toBe(false);
  });
});

describe('over the call contract (#3377)', () => {
  it('serves both probes, reading the address it is handed, and refuses every other call', async () => {
    const w = await world();
    const a = await w.request();
    const state = w.door(a.connectionId).state;
    const connection = { id: a.connectionId, tenantId: w.t, vertical: 'docs', provider: MAIL_IN_PROVIDER, externalAccountRef: 'x', expiresAt: null, secret: { address: a.address } };
    const probe = { role: 'probe', provider: MAIL_IN_PROVIDER, connection, state: [], config: {} };
    expect(await runMailInCall(probe, { state })).toEqual({ status: 200, body: { ok: true, result: await probeMailInConnection(state), state: [], uses: [] } });
    expect(await runMailInCall({ role: 'probe-candidate', provider: MAIL_IN_PROVIDER, secret: { address: 'pasted' } })).toMatchObject({
      status: 200,
      body: { ok: true, result: { ok: false, refused: true }, uses: [] },
    });
    // Refused as the platform's failure: a probe handed no state, another provider, a role it does not serve, no call at all.
    expect(await runMailInCall(probe)).toMatchObject({ status: 400, body: { error: expect.stringContaining('handed none') } });
    expect(await runMailInCall({ ...probe, provider: 'planima', connection: { ...connection, provider: 'planima' } }, { state })).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('not planima') },
    });
    expect(await runMailInCall({ role: 'bind', provider: MAIL_IN_PROVIDER, connection, scopeId: w.s, options: {} }, { state })).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('bind is not served') },
    });
    expect(await runMailInCall({ role: 'nope' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('not a connector call') } });
  });
});

describe('accepting at SMTP time', () => {
  it('refuses an address nobody minted, one at another domain, and one that is not ours in shape', async () => {
    const w = await world();
    await w.request();
    const raw = mail({});
    const a = await mailInAddressOf(w.book(), w.s);
    const tag = a!.address.slice('mail+'.length, a!.address.indexOf('@'));
    for (const to of [
      'mail+docs-aaaaaaaaaaaaaaaa@in.example.test',
      'mail+docs-abc@in.example.test',
      'mail@in.example.test',
      'postmaster@in.example.test',
      // The minted tag, but not under the one address the routing rule names.
      `${tag}@in.example.test`,
      `other+${tag}@in.example.test`,
    ]) {
      expect(await w.send(to, raw)).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.unknown, reason: 'unknown-address' });
    }
    expect(await w.send(a!.address.replace('in.example.test', 'elsewhere.test'), raw)).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.unknown });
    expect(w.store.keys()).toHaveLength(0);
  });

  it('accepts its address in any case, and with a further +tag a sender added', async () => {
    const w = await world();
    const a = await w.request();
    const [local, domain] = a.address.split('@');
    expect(await w.send(`${local}+invoices@${domain}`, mail({ to: a.address }))).toMatchObject({ accepted: true });
    expect(await w.send(a.address.toUpperCase(), mail({ to: a.address, messageId: '<upper@supplier.example>' }))).toMatchObject({ accepted: true });
  });

  it('refuses a message over the size cap before reading it', async () => {
    const w = await world();
    const a = await w.request();
    let read = false;
    const outcome = await acceptInboundMail(w.recipients, w.deps, {
      to: a.address,
      envelopeFrom: 'x@supplier.example',
      rawSize: MAIL_IN_MAX_MESSAGE_BYTES + 1,
      raw: async () => {
        read = true;
        return new Uint8Array();
      },
    });
    expect(outcome).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.tooLarge });
    expect(read).toBe(false);
    expect((await mailInAddressOf(w.book(), w.s))!.stats).toMatchObject({ rejected: 1, lastRejectReason: 'too-large' });
  });

  it('holds an allowlist to proven senders: a miss, an unproven From and a forged stamp are all refused', async () => {
    const w = await world();
    const a = await w.request(['billing@supplier.example', '@owner.example']);

    // On the list, and DMARC passed for its domain.
    expect(await w.send(a.address, mail({ to: a.address }))).toMatchObject({ accepted: true });
    // Off the list.
    expect(
      await w.send(a.address, mail({ to: a.address, from: 'mallory@else.example', messageId: '<m1@else.example>', auth: 'mx.cloudflare.net; dkim=pass header.d=else.example; spf=pass smtp.mailfrom=mallory@else.example; dmarc=pass header.from=else.example' }), 'mallory@else.example'),
    ).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.notAllowed, reason: 'sender-not-allowed' });
    // On the list by name, but nothing proves the From: DMARC passed for another domain.
    expect(
      await w.send(a.address, mail({ to: a.address, messageId: '<m2@x>', auth: 'mx.cloudflare.net; dkim=pass header.d=else.example; spf=pass smtp.mailfrom=bounce@else.example; dmarc=pass header.from=else.example' }), 'bounce@else.example'),
    ).toMatchObject({ accepted: false, reason: 'sender-not-allowed' });
    // A stamp the sender wrote itself, under the receiver's real one, is never read.
    expect(
      await w.send(
        a.address,
        mail({
          to: a.address,
          messageId: '<m3@x>',
          auth: 'mx.cloudflare.net; dkim=fail; spf=fail smtp.mailfrom=billing@supplier.example; dmarc=fail header.from=supplier.example',
          extraHeaders: ['Authentication-Results: mx.cloudflare.net; dkim=pass header.d=supplier.example; spf=pass smtp.mailfrom=billing@supplier.example; dmarc=pass header.from=supplier.example'],
        }),
      ),
    ).toMatchObject({ accepted: false, reason: 'sender-not-allowed' });
    // No stamp at all.
    expect(await w.send(a.address, mail({ to: a.address, messageId: '<m4@x>', auth: null }))).toMatchObject({ accepted: false, reason: 'sender-unverified' });
    // A domain entry, proven by SPF on the envelope (a forward from the owner's own mailbox).
    expect(
      await w.send(
        a.address,
        mail({ to: a.address, messageId: '<m5@x>', auth: 'mx.cloudflare.net; dkim=none; spf=pass smtp.mailfrom=me@owner.example; dmarc=none' }),
        'me@owner.example',
      ),
    ).toMatchObject({ accepted: true });
  });

  describe('forwarding from Gmail (#3563)', () => {
    /** What Cloudflare stamps on a Gmail automatic forward: the supplier's DKIM survives, SPF judges Gmail's rewritten envelope. */
    const forwardEnvelope = (local: string, to: string) => `${local}+caf_=${to.replace('@', '=')}@gmail.com`;
    const forwardAuth = (envelope: string) =>
      `mx.cloudflare.net; dkim=pass header.d=supplier.example header.s=s1; spf=pass smtp.mailfrom=${envelope}; dmarc=pass header.from=supplier.example`;

    it("admits an automatic forward by the forwarder's own address on the list, and no other mailbox's", async () => {
      const w = await world();
      const a = await w.request(['me@gmail.com']);
      const mine = forwardEnvelope('me', a.address);
      // The supplier's From is not on the list; the envelope Gmail rewrote, proven by SPF, is the forwarder's.
      expect(await w.send(a.address, mail({ to: a.address, messageId: '<fw1@x>', auth: forwardAuth(mine) }), mine)).toMatchObject({ accepted: true });
      // Another Gmail user's forward is not admitted by my entry.
      const theirs = forwardEnvelope('mallory', a.address);
      expect(await w.send(a.address, mail({ to: a.address, messageId: '<fw2@x>', auth: forwardAuth(theirs) }), theirs)).toMatchObject({
        accepted: false,
        reason: 'sender-not-allowed',
      });
      // My subaddress with SPF failing proves nothing.
      expect(
        await w.send(a.address, mail({ to: a.address, messageId: '<fw3@x>', auth: `mx.cloudflare.net; dkim=none; spf=fail smtp.mailfrom=${mine}; dmarc=none` }), mine),
      ).toMatchObject({ accepted: false, reason: 'sender-not-allowed' });
    });

    const confirmation = (to: string, auth: string, messageId = '<confirm-1@google.com>') =>
      mail({
        to,
        from: 'forwarding-noreply@google.com',
        messageId,
        subject: '(#123456789) Gmail Forwarding Confirmation - Receive Mail from me@gmail.com',
        auth,
        text: 'me@gmail.com has requested to automatically forward mail to your email address.\r\nConfirmation code: 123456789\r\nhttps://mail-settings.google.com/mail/vf-abc',
      });
    const GOOGLE_AUTH = 'mx.cloudflare.net; dkim=pass header.d=google.com header.s=20230601; spf=pass smtp.mailfrom=forwarding-noreply@google.com; dmarc=pass header.from=google.com';

    it("holds Google's proven forwarding confirmation for the address's owner, past an allowlist, and never lands it", async () => {
      const w = await world();
      const a = await w.request(['@supplier.example']);
      const out = await w.send(a.address, confirmation(a.address, GOOGLE_AUTH), 'forwarding-noreply@google.com');
      expect(out).toMatchObject({ accepted: true, held: 'forwarding-confirmation' });
      expect(w.store.keys()).toHaveLength(0);
      await sweepMailIn(w.door(a.connectionId), w.deps);
      expect(w.landed).toHaveLength(0);
      const view = (await mailInAddressOf(w.book(), w.s))!;
      expect(view.forwardingConfirmation).toEqual({ code: '123456789', requestedBy: 'me@gmail.com', receivedAt: '2026-10-26T09:00:00.000Z' });
      // The link in the message is never carried: the code is entered in Gmail.
      expect(JSON.stringify(view)).not.toContain('http');
    });

    it('lets a look-alike confirmation no further than any other mail: refused by a list, an ordinary message without one', async () => {
      const w = await world();
      const a = await w.request(['@supplier.example']);
      const forged = 'mx.cloudflare.net; dkim=pass header.d=evil.example; spf=pass smtp.mailfrom=x@evil.example; dmarc=fail header.from=google.com';
      expect(await w.send(a.address, confirmation(a.address, forged), 'x@evil.example')).toMatchObject({ accepted: false, reason: 'sender-not-allowed' });
      await w.request([]);
      const open = await w.send(a.address, confirmation(a.address, forged, '<confirm-2@x>'), 'x@evil.example');
      expect(open).toMatchObject({ accepted: true, duplicate: false });
      expect(open).not.toHaveProperty('held');
      expect((await mailInAddressOf(w.book(), w.s))!.forwardingConfirmation).toBeNull();
    });
  });

  it('accepts the same Message-ID once, and it lands once', async () => {
    const w = await world();
    const a = await w.request();
    const first = await w.send(a.address, mail({ to: a.address }));
    const again = await w.send(a.address, mail({ to: a.address, subject: 'Invoice 1042 (resent)' }));
    expect(first).toMatchObject({ accepted: true, duplicate: false });
    expect(again).toMatchObject({ accepted: true, duplicate: true });
    expect(w.store.keys()).toHaveLength(1);
    await sweepMailIn(w.door(a.connectionId), w.deps);
    await sweepMailIn(w.door(a.connectionId), w.deps);
    expect(w.landed.filter((c) => c.change === 'message')).toHaveLength(1);
    // A message with no Message-ID dedupes on its bytes.
    const bare = mail({ to: a.address, messageId: null });
    expect(await w.send(a.address, bare)).toMatchObject({ duplicate: false });
    expect(await w.send(a.address, bare)).toMatchObject({ duplicate: true });
  });

  describe('abuse limits', () => {
    type World = Awaited<ReturnType<typeof world>>;
    const offer = (host: World['host'], deps: World['deps'], limits: Partial<MailInLimits>, to: string, raw: Uint8Array) =>
      acceptInboundMail(mintedConnectionsByAccount(host, deps.actor, MAIL_IN_PROVIDER), { ...deps, limits }, { to, envelopeFrom: 'billing@supplier.example', rawSize: raw.byteLength, raw: async () => raw });
    const sendWith = (w: World, limits: Partial<MailInLimits>, to: string, raw: Uint8Array) => offer(w.host, w.deps, limits, to, raw);
    /**
     * The scope host, except that the first read of `key` runs `during` before it answers: another
     * accept lands between this one's read and its write.
     */
    const interleaved = (w: World, key: string, during: () => Promise<void>) => {
      let pending = true;
      const bound = (target: object, prop: string | symbol) => {
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (v as (...args: unknown[]) => unknown).bind(target) : v;
      };
      const admin = new Proxy(w.host.admin, {
        get(target, prop) {
          if (prop !== 'getConnectorState') return bound(target, prop);
          return async (id: never, k: string) => {
            const held = await target.getConnectorState(id, k);
            if (k === key && pending) {
              pending = false;
              await during();
            }
            return held;
          };
        },
      });
      return new Proxy(w.host, { get: (target, prop) => (prop === 'admin' ? admin : bound(target, prop)) });
    };
    const quotaOf = async (w: World, connectionId: string) => (await w.host.admin.getConnectorState(connectionId as never, QUOTA_KEY)) as { hour: string; messages: number; day: string; bytes: number };

    it('holds an address to its messages per hour: a duplicate does not count, and a slot taken mid-count is not taken twice', async () => {
      expect(DEFAULT_MAIL_IN_LIMITS).toEqual({ messagesPerHour: MAIL_IN_MAX_MESSAGES_PER_HOUR, bytesPerDay: MAIL_IN_MAX_BYTES_PER_DAY });
      expect(MAIL_IN_MAX_BYTES_PER_DAY).toBe(10 * MAIL_IN_MAX_MESSAGE_BYTES);
      const w = await world();
      const a = await w.request();
      const limits = { messagesPerHour: 2 };
      const nth = (n: number) => mail({ to: a.address, messageId: `<n${n}@supplier.example>` });

      expect(await sendWith(w, limits, a.address, nth(1))).toMatchObject({ accepted: true, duplicate: false });
      expect(await sendWith(w, limits, a.address, nth(1))).toMatchObject({ accepted: true, duplicate: true });
      // Message 3 reads the count (1 of 2), and before it writes, message 2 takes the last slot.
      const host = interleaved(w, QUOTA_KEY, async () => {
        expect(await sendWith(w, limits, a.address, nth(2))).toMatchObject({ accepted: true });
      });
      expect(await offer(host, w.deps, limits, a.address, nth(3))).toMatchObject({ accepted: false, smtp: SMTP_REFUSALS.overLimit, reason: 'rate-limited' });
      // The refused message was not stored, and is counted as a refusal.
      expect(w.store.keys()).toHaveLength(2);
      expect((await mailInAddressOf(w.book(), w.s))!.stats).toMatchObject({ received: 2, rejected: 1, lastRejectReason: 'rate-limited' });

      w.advance(60 * 60 * 1000);
      expect(await sendWith(w, limits, a.address, nth(4))).toMatchObject({ accepted: true });
    });

    it('charges a message once: two copies arriving together, and a retry after the store failed', async () => {
      const w = await world();
      const a = await w.request();
      const first = mail({ to: a.address, messageId: '<c1@supplier.example>' });
      // Room for exactly one message, in both counters.
      const limits = { messagesPerHour: 1, bytesPerDay: first.byteLength };

      // A copy of the same message lands between this one's quota read and its write: one charge,
      // and this copy is the duplicate rather than refused at the limit the other used.
      const host = interleaved(w, QUOTA_KEY, async () => {
        expect(await sendWith(w, limits, a.address, first)).toMatchObject({ accepted: true, duplicate: false });
      });
      expect(await offer(host, w.deps, limits, a.address, first)).toMatchObject({ accepted: true, duplicate: true });
      expect(await quotaOf(w, a.connectionId)).toMatchObject({ messages: 1, bytes: first.byteLength });

      // The next message's store fails after its charge; the sender's retry is not refused for it.
      w.advance(24 * 60 * 60 * 1000);
      const next = mail({ to: a.address, messageId: '<c2@supplier.example>' });
      const failing = { ...w.deps, store: { ...w.deps.store, put: () => Promise.reject(new Error('R2 is down')) } };
      await expect(offer(w.host, failing, limits, a.address, next)).rejects.toThrow('R2 is down');
      expect(await sendWith(w, limits, a.address, next)).toMatchObject({ accepted: true, duplicate: false });
      expect(await quotaOf(w, a.connectionId)).toMatchObject({ messages: 1, bytes: next.byteLength });
    });

    it('counts in the newer window when the hour turns mid-count, never writing the older one over it', async () => {
      const w = await world();
      const a = await w.request();
      const limits = { messagesPerHour: 5 };
      // This accept read the clock at 09:59; while it counts, one at 10:00 lands.
      const before = { ...w.deps, now: () => new Date('2026-10-26T09:59:59.000Z') };
      const after = { ...w.deps, now: () => new Date('2026-10-26T10:00:00.000Z') };
      const host = interleaved(w, QUOTA_KEY, async () => {
        expect(await offer(w.host, after, limits, a.address, mail({ to: a.address, messageId: '<h2@supplier.example>' }))).toMatchObject({ accepted: true });
      });
      expect(await offer(host, before, limits, a.address, mail({ to: a.address, messageId: '<h1@supplier.example>' }))).toMatchObject({ accepted: true });
      expect(await quotaOf(w, a.connectionId)).toMatchObject({ hour: '2026-10-26T10', messages: 2 });
    });

    it('holds an address to its bytes per UTC day, and counts two refusals arriving together', async () => {
      const w = await world();
      const a = await w.request();
      const first = mail({ to: a.address, messageId: '<d1@supplier.example>' });
      const limits = { bytesPerDay: first.byteLength + 10 };

      expect(await sendWith(w, limits, a.address, first)).toMatchObject({ accepted: true });
      const over = (n: number) => mail({ to: a.address, messageId: `<d${n}@supplier.example>` });
      // A second refusal is counted between this one's read of the counts and its write.
      const host = interleaved(w, STATS_KEY, async () => {
        expect(await sendWith(w, limits, a.address, over(3))).toMatchObject({ accepted: false });
      });
      expect(await offer(host, w.deps, limits, a.address, over(2))).toMatchObject({
        accepted: false,
        smtp: SMTP_REFUSALS.overLimit,
        reason: 'over-daily-volume',
      });
      expect((await mailInAddressOf(w.book(), w.s))!.stats).toMatchObject({ rejected: 2 });
      w.advance(24 * 60 * 60 * 1000);
      expect(await sendWith(w, limits, a.address, over(4))).toMatchObject({ accepted: true });
    });
  });
});

describe('delivery', () => {
  it('lands the message through the declared operation as the connection, then the attachment bytes', async () => {
    const w = await world();
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'invoice-1042.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    expect(await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).toEqual({ status: 'delivered', attachments: 1 });

    const [message, attachment] = w.landed;
    expect(message).toMatchObject({
      change: 'message',
      to: a.address,
      envelopeFrom: 'billing@supplier.example',
      from: { address: 'billing@supplier.example', name: 'Supplier Billing' },
      recipients: { to: [a.address], cc: [] },
      subject: 'Invoice 1042',
      headerMessageId: '<inv-1042@supplier.example>',
      authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      attachments: [{ index: 0, filename: 'invoice-1042.pdf', contentType: 'application/pdf', size: PDF.byteLength, lands: true }],
    });
    expect(message!.change === 'message' && message!.text).toContain('invoice attached');
    expect(attachment).toMatchObject({ change: 'attachment', index: 0, attachment: { filename: 'invoice-1042.pdf', size: PDF.byteLength } });

    const entityId = `doc-${accepted.messageId.slice(0, 12)}`;
    const [record] = await w.files(entityId);
    expect(record!.createdBy).toBe(accepted.connectionId);
    const opened = await (await w.host.attachments(w.reader, w.t, w.s)).open(record!.id);
    expect(new Uint8Array(opened!.body as Uint8Array)).toEqual(PDF);

    // The platform keeps no bytes once the scope has them, and no sender on the dedupe record.
    expect(w.store.keys()).toHaveLength(0);
    const [entry] = await messageEntries(w.door(accepted.connectionId).state);
    expect(entry!.entry).toMatchObject({ status: 'delivered' });
    expect(entry!.entry.envelopeFrom).toBeUndefined();
    expect((await probeMailInConnection(w.door(accepted.connectionId).state)).ok).toBe(true);
  });

  it('retries a failed delivery with backoff, and dead-letters it after the last attempt', async () => {
    const w = await world({ failTimes: MAX_DELIVERY_ATTEMPTS + 5 });
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address }));
    if (!accepted.accepted) throw new Error('refused');
    const first = await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId);
    expect(first).toMatchObject({ status: 'retrying', attempts: 1 });
    // Not due yet: the sweep leaves it.
    expect(await sweepMailIn(w.door(a.connectionId), w.deps)).toMatchObject({ delivered: 0, retrying: 0 });
    let last;
    for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++) {
      w.advance(7 * 60 * 60 * 1000);
      last = await sweepMailIn(w.door(a.connectionId), w.deps);
    }
    expect(last).toMatchObject({ deadLettered: 1, failed: [{ scopeId: w.s }] });
    // Kept for an operator, and no longer retried.
    expect(w.store.keys()).toHaveLength(1);
    w.advance(7 * 60 * 60 * 1000);
    expect(await sweepMailIn(w.door(a.connectionId), w.deps)).toMatchObject({ retrying: 0, deadLettered: 0 });
    expect((await mailInAddressOf(w.book(), w.s))!.stats).toMatchObject({ deadLettered: 1, pending: 0 });
  });

  it('lands once when two deliveries reach the same message together', async () => {
    const w = await world({});
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    // The second run reads the unclaimed entry, then acts on it only once the first has delivered:
    // no overlap a write and a read-back could see.
    const key = `${MESSAGE_PREFIX}${accepted.messageId}`;
    const admin = w.host.admin;
    const get = admin.getConnectorState.bind(admin);
    let reads = 0;
    let first: ReturnType<typeof deliverInboundMail> | undefined;
    admin.getConnectorState = async (id, k) => {
      const n = k === key ? reads++ : -1;
      const value = await get(id, k);
      if (n === 1) await first;
      return value;
    };
    first = deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId);
    const outcomes = await Promise.all([first, deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['delivered', 'skipped']);
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'attachment']);
    expect(await w.files(`doc-${accepted.messageId.slice(0, 12)}`)).toHaveLength(1);
  });

  it('stops without writing when another delivery took its message over mid-run', async () => {
    const w = await world({});
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    const key = `${MESSAGE_PREFIX}${accepted.messageId}`;
    // As a run that outlasted its claim finds it: a later delivery has claimed the message since.
    const newer = { token: 'newer', until: '2026-10-26T10:00:00.000Z' };
    w.during.message = async () => {
      const entry = (await w.host.admin.getConnectorState(accepted.connectionId, key)) as MailInMessageEntry;
      await w.host.admin.putConnectorState(accepted.connectionId, key, { ...entry, claim: newer });
    };
    expect(await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).toMatchObject({ status: 'skipped' });
    expect(await w.host.admin.getConnectorState(accepted.connectionId, key)).toMatchObject({ status: 'pending', claim: newer });
    expect(w.landed.map((c) => c.change)).toEqual(['message']);
    expect(w.store.keys()).toHaveLength(1);
  });

  describe('a run killed before it could record its failure', () => {
    const killed = async (attempts: number) => {
      const w = await world({});
      const a = await w.request();
      const accepted = await w.send(a.address, mail({ to: a.address }));
      if (!accepted.accepted) throw new Error('refused');
      const key = `${MESSAGE_PREFIX}${accepted.messageId}`;
      const entry = (await w.host.admin.getConnectorState(accepted.connectionId, key)) as MailInMessageEntry;
      const until = new Date(Date.parse(entry.receivedAt) + 10 * 60 * 1000).toISOString();
      await w.host.admin.putConnectorState(accepted.connectionId, key, { ...entry, attempts, claim: { token: 'gone', until } });
      return { w, a };
    };

    it('holds the message until its claim lapses, then is retried', async () => {
      const { w, a } = await killed(1);
      expect(await sweepMailIn(w.door(a.connectionId), w.deps)).toMatchObject({ delivered: 0 });
      w.advance(11 * 60 * 1000);
      expect(await sweepMailIn(w.door(a.connectionId), w.deps)).toMatchObject({ delivered: 1 });
    });

    it('dead-letters the message once it has used every attempt, keeping the bytes', async () => {
      const { w, a } = await killed(MAX_DELIVERY_ATTEMPTS);
      w.advance(11 * 60 * 1000);
      expect(await sweepMailIn(w.door(a.connectionId), w.deps)).toMatchObject({ delivered: 0, deadLettered: 1 });
      expect(w.landed).toEqual([]);
      expect(w.store.keys()).toHaveLength(1);
    });
  });

  it('resumes after a failure without landing a message twice', async () => {
    const w = await world({ failTimes: 1 });
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    expect((await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).status).toBe('retrying');
    w.advance(60 * 60 * 1000);
    expect((await sweepMailIn(w.door(a.connectionId), w.deps)).delivered).toBe(1);
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'attachment']);
    expect(await w.files(`doc-${accepted.messageId.slice(0, 12)}`)).toHaveLength(1);
  });

  it('stores an attachment once when its change fails, and tells the scope again on the retry', async () => {
    const w = await world({ failAttachmentTimes: 2 });
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    expect((await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).status).toBe('retrying');
    for (let i = 0; i < 2; i++) {
      w.advance(7 * 60 * 60 * 1000);
      await sweepMailIn(w.door(a.connectionId), w.deps);
    }
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'attachment']);
    const stored = await w.files(`doc-${accepted.messageId.slice(0, 12)}`);
    expect(stored).toHaveLength(1);
    expect(w.landed[1]).toMatchObject({ change: 'attachment', attachment: { id: stored[0]!.id } });
    const [entry] = await messageEntries(w.door(accepted.connectionId).state);
    expect(entry!.entry).toMatchObject({ status: 'delivered', landed: { '0': stored[0]!.id } });
    expect(entry!.entry.uploaded).toBeUndefined();
  });

  it('lands the original message on the entity when the answer asks for it, before the attachments', async () => {
    const w = await world({ raw: true });
    const a = await w.request();
    const raw = mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } });
    const accepted = await w.send(a.address, raw);
    if (!accepted.accepted) throw new Error('refused');
    expect(await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).toEqual({ status: 'delivered', attachments: 1 });

    expect(w.landed.map((c) => c.change)).toEqual(['message', 'raw', 'attachment']);
    const original = (await w.files(`doc-${accepted.messageId.slice(0, 12)}`)).find((f) => f.contentType === 'message/rfc822');
    expect(w.landed[1]).toMatchObject({ change: 'raw', messageId: accepted.messageId, attachment: { id: original!.id, filename: 'message.eml', size: raw.byteLength } });
    const opened = await (await w.host.attachments(w.reader, w.t, w.s)).open(original!.id);
    expect(new Uint8Array(opened!.body as Uint8Array)).toEqual(raw);
  });

  it('still lands the attachments when the answer carries a raw field of its own', async () => {
    const w = await world({ raw: '<the source of a row>' });
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    expect(await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).toEqual({ status: 'delivered', attachments: 1 });
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'attachment']);
  });

  it('stores the original once when its change fails, and tells the scope again on the retry', async () => {
    const w = await world({ raw: true, failRawTimes: 1 });
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address }));
    if (!accepted.accepted) throw new Error('refused');
    expect((await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).status).toBe('retrying');
    w.advance(7 * 60 * 60 * 1000);
    expect((await sweepMailIn(w.door(a.connectionId), w.deps)).delivered).toBe(1);
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'raw']);
    const stored = await w.files(`doc-${accepted.messageId.slice(0, 12)}`);
    expect(stored).toHaveLength(1);
    expect(w.landed[1]).toMatchObject({ change: 'raw', attachment: { id: stored[0]!.id } });
  });

  it('fails the delivery, asking again and keeping the bytes, when raw: true names no entity', async () => {
    const w = await world({ noEntity: true });
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address }));
    if (!accepted.accepted) throw new Error('refused');
    expect(await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId)).toMatchObject({
      status: 'retrying',
      error: expect.stringContaining('named no entity'),
    });
    w.advance(7 * 60 * 60 * 1000);
    await sweepMailIn(w.door(a.connectionId), w.deps);
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'message']);
    expect(w.store.keys()).toHaveLength(1);
  });

  it('lands no original when the answer does not ask for it', async () => {
    const w = await world();
    const a = await w.request();
    const accepted = await w.send(a.address, mail({ to: a.address, attachment: { filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF } }));
    if (!accepted.accepted) throw new Error('refused');
    await deliverInboundMail(w.door(accepted.connectionId), w.deps, accepted.messageId);
    expect(w.landed.map((c) => c.change)).toEqual(['message', 'attachment']);
    expect((await w.files(`doc-${accepted.messageId.slice(0, 12)}`)).map((f) => f.contentType)).toEqual(['application/pdf']);
  });
});

describe('the receiving MX stamp', () => {
  it('reads only the topmost result of the trusted receiver', () => {
    const raw = new TextEncoder().encode(
      [
        'Authentication-Results: other.mx; spf=pass smtp.mailfrom=a@b.example',
        'ARC-Authentication-Results: i=1; mx.cloudflare.net;',
        ' dkim=pass header.d=b.example header.s=x;',
        ' spf=softfail (domain does not designate) smtp.mailfrom=a@b.example; dmarc=pass header.from=b.example',
        'Authentication-Results: mx.cloudflare.net; dkim=fail; spf=fail; dmarc=fail',
        'Subject: x',
        '',
        'body',
      ].join('\r\n'),
    );
    expect(authVerdict(headerFields(raw)!)).toMatchObject({ stamped: true, dkim: 'pass', spf: 'fail', dmarc: 'pass', dmarcDomain: 'b.example', dkimDomains: ['b.example'] });
  });
});
