import PostalMime, { type Address, type Attachment } from 'postal-mime';
import {
  MAIL_IN_MAX_ATTACHMENTS,
  MAIL_IN_MAX_BYTES_PER_DAY,
  MAIL_IN_MAX_MESSAGES_PER_HOUR,
  MAIL_IN_MAX_MESSAGE_BYTES,
  MAIL_IN_MAX_TEXT_CHARS,
  instant,
  mailInChange,
  mailInMessageAnswer,
  type ConnectionId,
} from '@substrat-run/contracts';
import { bytesStream, connectorUploadBody, ulid, type ByteBody } from '@substrat-run/kernel';
import type { MailInConnection, MailInRecipients, MailInState } from './connection.js';
import {
  FORWARDING_KEY,
  MESSAGE_PREFIX,
  QUOTA_KEY,
  bumpStats,
  localPartOf,
  messageEntries,
  readBinding,
  type MailInBinding,
  type MailInMessageEntry,
  type MailInUploaded,
} from './address.js';
import {
  allowed,
  authVerdict,
  envelopeFromProven,
  firstAddress,
  firstHeader,
  forwardingConfirmationOf,
  headerFields,
  headerFromProven,
  withoutSubaddress,
  type AuthVerdict,
} from './headers.js';
import type { MailInStore } from './store.js';

/**
 * Receiving one message (#2611), in the two halves the issue asks for: an **accept** that runs while
 * the sending server waits and either refuses or makes the message durable, and a **delivery** that
 * runs after, as often as it takes.
 *
 * ## Accept: refuse at SMTP time, or keep it
 *
 * Every refusal is an SMTP rejection (`setReject`), so a sender learns at once and nothing is
 * stored: an address that is not one the platform minted, one that is revoked or never existed,
 * a message over the size cap, and — when the address has an allowlist — a sender off it or not
 * proven to be who it says. The answers are deliberately few and plain; an unknown address and a
 * revoked one read the same, so the bounce is no oracle for which addresses were ever live.
 *
 * Last, the address's **abuse limits** (`MailInLimits`): messages per clock hour and bytes per UTC
 * day. Email Routing sets no inbound rate of its own, so without them an address with no allowlist
 * that leaked could be flooded — every message stored, then delivered into the scope. They are
 * judged after every other check, so a refusal tells a sender nothing acceptance would not, and a
 * redelivered duplicate never counts against them.
 *
 * What passes is written to the store and recorded `pending` on the address's connection, keyed by
 * the hash of its `Message-ID` (or of its bytes when it carries none). A redelivery of the same
 * message finds the key and is accepted without storing it again, which is what makes "the same
 * `Message-ID` lands once" true.
 *
 * ## Deliver: the job half
 *
 * Parse the MIME, land a `message` change through the vertical's declared operation as the
 * connection, then each attachment's bytes on the entity it answered, each with its own
 * `attachment` change — preceded, when the operation answered `raw: true`, by the original message
 * itself as `message.eml` and a `raw` change. Progress is written after every step, so a retry resumes where the last
 * attempt stopped instead of landing a file twice. A delivery that fails is retried with backoff by
 * the connector sweep; after {@link MAX_DELIVERY_ATTEMPTS} it is dead-lettered and its raw message
 * kept for an operator.
 *
 * A delivery claims its message first, because the one started at acceptance and the sweep can
 * otherwise reach the same pending message together and each store the files. Every write of the
 * entry, the claim among them, is a compare-and-set (`swapConnectorState`) from the value this run
 * last read or wrote: of two runs that read the same entry, one claims it and the other stops, and a
 * run another has overtaken writes nothing over it. The claim also counts the attempt, so a run
 * killed outright, which never reaches its `catch`, still spends one and the message cannot be
 * retried forever.
 *
 * ## The sender check
 *
 * Cloudflare already refuses mail that fails the sender's DMARC policy, or passes neither SPF nor
 * DKIM. With no allowlist that is the whole check. An allowlist narrows it to named senders, and
 * then a name is not enough: the `From:` address must be proven by DMARC (or an aligned DKIM
 * signature), or the envelope sender by SPF, as the receiving MX stamped them. Only that MX's
 * topmost result is read (`authVerdict`), since a sender can write any result into its own headers.
 */

/** Deliveries tried before a message is dead-lettered. */
export const MAX_DELIVERY_ATTEMPTS = 8;
/**
 * How long one delivery holds a message: past any run the platform lets finish. A delivery runs in
 * the `waitUntil` after acceptance (about 30 s) or in the connector sweep's cron (up to 15 minutes).
 */
const CLAIM_MS = 20 * 60 * 1000;
/** The longest wait between two attempts. */
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
/** Messages one sweep of one address delivers, at most. */
export const SWEEP_BATCH = 10;
/** How long a delivered message's dedupe record is kept. */
export const DEDUPE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The progress slot the original message lands under, beside each attachment's index. */
const RAW_SLOT = 'raw';

/** What every refusal says to the sending server. Plain, and no oracle. */
export const SMTP_REFUSALS = {
  unknown: 'No such address',
  tooLarge: 'Message too large',
  notAllowed: 'Sender not allowed for this address',
  malformed: 'Malformed message',
  overLimit: 'Too much mail for this address right now; send it again later',
} as const;

/** One address's abuse limits. Both default to the platform's (`MAIL_IN_MAX_*` in contracts). */
export interface MailInLimits {
  /** Messages accepted per clock hour, UTC. */
  messagesPerHour: number;
  /** Raw bytes accepted per UTC day. */
  bytesPerDay: number;
}

export const DEFAULT_MAIL_IN_LIMITS: MailInLimits = {
  messagesPerHour: MAIL_IN_MAX_MESSAGES_PER_HOUR,
  bytesPerDay: MAIL_IN_MAX_BYTES_PER_DAY,
};

/**
 * What an address's quota row holds: the hour and day it counts, what it counted in each, and which
 * messages it charged that day — the first {@link CHARGE_TAG_CHARS} of each one's id — so a message
 * is charged once however often it is offered.
 */
interface MailInQuota {
  hour: string;
  messages: number;
  day: string;
  bytes: number;
  charged: string[];
}

/** How much of a message's id the quota row keeps to know it charged it: 64 bits. */
const CHARGE_TAG_CHARS = 16;

/** Compare-and-set tries before a quota take gives up as contended. */
const QUOTA_TRIES = 8;

export interface MailInInboundDeps {
  store: MailInStore;
  /** The receiving domain. Absent ⇒ every message is refused as an unknown address. */
  domain: string | undefined;
  /** Whose `Authentication-Results` are trusted. Defaults to Cloudflare Email Routing's. */
  authservId?: string;
  /** The abuse limits every address is held to. Defaults to {@link DEFAULT_MAIL_IN_LIMITS}. */
  limits?: Partial<MailInLimits>;
  now?: () => Date;
}

/** One message as Email Routing hands it over. */
export interface InboundMessage {
  /** The envelope recipient (`RCPT TO`). */
  to: string;
  /** The envelope sender (`MAIL FROM`). */
  envelopeFrom: string;
  rawSize: number;
  /** The raw message, read only once the address is known to be live. */
  raw: () => Promise<Uint8Array>;
}

export type AcceptOutcome =
  | {
      accepted: true;
      connectionId: ConnectionId;
      messageId: string;
      duplicate: boolean;
      /**
       * Accepted and kept on the address rather than stored for delivery: Gmail's proven forwarding
       * confirmation (#3563). There is nothing to deliver.
       */
      held?: 'forwarding-confirmation';
    }
  | { accepted: false; smtp: string; reason: string; connectionId?: ConnectionId };

const nowOf = (deps: { now?: () => Date }) => (deps.now ?? (() => new Date()))();

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let out = '';
  for (const b of digest) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * The live address a recipient names, with its connection — or null for anything else. The tag is
 * held to the shape the platform mints before the platform is asked for its connection.
 */
export async function resolveRecipient(
  recipients: MailInRecipients,
  deps: Pick<MailInInboundDeps, 'domain'>,
  to: string,
): Promise<{ address: MailInConnection; binding: MailInBinding } | null> {
  if (!deps.domain) return null;
  const local = localPartOf(to, deps.domain);
  if (!local) return null;
  const address = await recipients(local);
  if (!address) return null;
  const binding = await readBinding(address.state);
  return binding ? { address, binding } : null;
}

/** Whether the allowlist admits this sender, proven. An empty allowlist admits everyone Cloudflare let through. */
export function senderAdmitted(binding: Pick<MailInBinding, 'allowlist'>, verdict: AuthVerdict, headerFrom: string | null, envelopeFrom: string): boolean {
  if (binding.allowlist.length === 0) return true;
  if (headerFrom && allowed(binding.allowlist, headerFrom) && headerFromProven(verdict, headerFrom)) return true;
  const envelope = envelopeFrom.toLowerCase();
  // A Gmail automatic forward's envelope is the forwarder's subaddress (#3563): `me+caf_=…@gmail.com`.
  const listed = allowed(binding.allowlist, envelope) || allowed(binding.allowlist, withoutSubaddress(envelope));
  return envelope.includes('@') && listed && envelopeFromProven(verdict, envelope);
}

/**
 * Charge one message of `bytes` to the address's hour and day, or say which limit it would cross.
 *
 * - **Once per message.** The row keeps which messages it charged today, and a message already
 *   charged passes without charging again: two copies of one `Message-ID` arriving together are
 *   charged once (the second becomes a duplicate), and a retry after an accept that failed to store
 *   the message reuses its charge instead of being refused at the limit it used itself.
 * - **Compare-and-set**, retried, so two messages arriving together cannot both slip under a limit
 *   only one of them fits.
 * - **Never an older window.** A message that read the clock before an hour or a day turned, and
 *   finds the row already in the newer one, is counted in the newer one, rather than writing its
 *   older window over it and wiping what was counted there.
 *
 * A take that loses every try throws: the handler answers that as a failure to accept, which the
 * sender retries, rather than guessing.
 */
async function takeQuota(
  state: MailInState,
  connectionId: ConnectionId,
  messageId: string,
  bytes: number,
  limits: MailInLimits,
  now: Date,
): Promise<'ok' | 'rate-limited' | 'over-daily-volume'> {
  const iso = now.toISOString();
  const tag = messageId.slice(0, CHARGE_TAG_CHARS);
  for (let i = 0; i < QUOTA_TRIES; i += 1) {
    const held = await state.get(QUOTA_KEY);
    const q = held && typeof held === 'object' ? (held as Partial<MailInQuota>) : {};
    // ISO prefixes order as the instants do.
    const hour = q.hour && q.hour > iso.slice(0, 13) ? q.hour : iso.slice(0, 13);
    const day = q.day && q.day > iso.slice(0, 10) ? q.day : iso.slice(0, 10);
    const charged = q.day === day ? (q.charged ?? []) : [];
    if (charged.includes(tag)) return 'ok';
    const messages = q.hour === hour ? (q.messages ?? 0) : 0;
    const used = q.day === day ? (q.bytes ?? 0) : 0;
    if (messages + 1 > limits.messagesPerHour) return 'rate-limited';
    if (used + bytes > limits.bytesPerDay) return 'over-daily-volume';
    const next: MailInQuota = { hour, messages: messages + 1, day, bytes: used + bytes, charged: [...charged, tag] };
    if (await state.swap(QUOTA_KEY, held, next)) return 'ok';
  }
  throw new Error(`mail-in: the quota of ${connectionId} was contended on every try`);
}

const objectKeyOf = (binding: MailInBinding, connectionId: ConnectionId, messageId: string) =>
  `mail-in/${binding.tenantId}/${connectionId}/${messageId}.eml`;

/**
 * The SMTP-time half: refuse, or make the message durable and pending. Never delivers. The platform
 * answers which address connection a recipient names (`recipients`); everything after is that one
 * connection's.
 */
export async function acceptInboundMail(recipients: MailInRecipients, deps: MailInInboundDeps, message: InboundMessage): Promise<AcceptOutcome> {
  const found = await resolveRecipient(recipients, deps, message.to);
  if (!found) return { accepted: false, smtp: SMTP_REFUSALS.unknown, reason: 'unknown-address' };
  const { address, binding } = found;
  const { state } = address;
  const connection = { id: address.connectionId };
  const refuse = async (smtp: string, reason: string): Promise<AcceptOutcome> => {
    const at = instant.parse(nowOf(deps).toISOString());
    await bumpStats(state, (s) => ({ ...s, rejected: s.rejected + 1, lastRejectedAt: at, lastRejectReason: reason }));
    return { accepted: false, smtp, reason, connectionId: connection.id };
  };
  if (message.rawSize > MAIL_IN_MAX_MESSAGE_BYTES) return refuse(SMTP_REFUSALS.tooLarge, 'too-large');
  const raw = await message.raw();
  if (raw.byteLength > MAIL_IN_MAX_MESSAGE_BYTES) return refuse(SMTP_REFUSALS.tooLarge, 'too-large');
  const fields = headerFields(raw);
  if (!fields) return refuse(SMTP_REFUSALS.malformed, 'malformed');
  const verdict = authVerdict(fields, deps.authservId);
  const headerFrom = firstAddress(firstHeader(fields, 'from'));
  const headerMessageId = firstHeader(fields, 'message-id')?.trim().toLowerCase();
  const messageId = await sha256Hex(headerMessageId ? new TextEncoder().encode(headerMessageId) : raw);
  const limits = { ...DEFAULT_MAIL_IN_LIMITS, ...deps.limits };

  // Gmail's forwarding confirmation, proven to be Google's (#3563): admitted whatever the allowlist
  // says, since without it no automatic forward can start, and kept on the address for whoever
  // manages it rather than landed in the app. Only the code and the asking address are kept; the
  // message, and the link in it, are not stored at all. A look-alike falls through to the checks
  // every other message meets.
  const confirmation = forwardingConfirmationOf(fields, verdict, headerFrom);
  if (confirmation) {
    const quota = await takeQuota(state, connection.id, messageId, raw.byteLength, limits, nowOf(deps));
    if (quota !== 'ok') return refuse(SMTP_REFUSALS.overLimit, quota);
    await state.put(FORWARDING_KEY, { ...confirmation, receivedAt: instant.parse(nowOf(deps).toISOString()) });
    return { accepted: true, connectionId: connection.id, messageId, duplicate: false, held: 'forwarding-confirmation' };
  }

  if (!senderAdmitted(binding, verdict, headerFrom, message.envelopeFrom)) {
    return refuse(SMTP_REFUSALS.notAllowed, verdict.stamped ? 'sender-not-allowed' : 'sender-unverified');
  }

  const key = `${MESSAGE_PREFIX}${messageId}`;
  const duplicate = { accepted: true, connectionId: connection.id, messageId, duplicate: true } as const;
  if (await state.get(key)) return duplicate;
  const quota = await takeQuota(state, connection.id, messageId, raw.byteLength, limits, nowOf(deps));
  if (quota !== 'ok') return refuse(SMTP_REFUSALS.overLimit, quota);
  const objectKey = objectKeyOf(binding, connection.id, messageId);
  // The bytes first: a state row that names an object that never landed would be a pending
  // message nothing can deliver, where a stored object with no row is only re-stored by a retry.
  await deps.store.put(objectKey, raw);
  const at = instant.parse(nowOf(deps).toISOString());
  const entry: MailInMessageEntry = {
    status: 'pending',
    receivedAt: at,
    size: raw.byteLength,
    objectKey,
    envelopeFrom: message.envelopeFrom.toLowerCase(),
    attempts: 0,
    nextAttemptAt: at,
    landed: {},
  };
  // Only if still absent: two copies accepted together both store the same object, and count once.
  if (!(await state.swap(key, undefined, entry))) return duplicate;
  await bumpStats(state, (s) => ({ ...s, received: s.received + 1, lastReceivedAt: at }));
  return { accepted: true, connectionId: connection.id, messageId, duplicate: false };
}

export type DeliveryOutcome =
  | { status: 'delivered'; attachments: number }
  | { status: 'retrying'; attempts: number; error: string; nextAttemptAt: string }
  | { status: 'dead-lettered'; attempts: number; error: string }
  | { status: 'skipped'; why: string };

const mailbox = (a: Address | undefined) => {
  if (!a) return null;
  if (a.address) return { address: a.address.toLowerCase(), name: a.name || null };
  const first = a.group?.find((m) => m.address);
  return first ? { address: first.address.toLowerCase(), name: first.name || null } : null;
};

/** Every mailbox address a header names, groups flattened, lowercased. */
const addressesOf = (list: Address[] | undefined): string[] =>
  (list ?? []).flatMap((a) => (a.address ? [a.address] : (a.group ?? []).map((m) => m.address))).filter(Boolean).map((x) => x.toLowerCase());

const bytesOf = (content: Attachment['content']): Uint8Array =>
  typeof content === 'string' ? new TextEncoder().encode(content) : content instanceof Uint8Array ? content : new Uint8Array(content);

/** Thrown by a save that finds the entry changed under it: another delivery has the message, and this run stops. */
class ClaimLost extends Error {}

const isClaimed = (entry: MailInMessageEntry, now: number): boolean => entry.claim !== undefined && Date.parse(entry.claim.until) > now;

const isoOrNull = (date: string | undefined): string | null => {
  if (!date) return null;
  const ms = Date.parse(date);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

/** Deliver one accepted message. Writes its progress after every step; never throws for the delivery's own failure. */
export async function deliverInboundMail(address: MailInConnection, deps: MailInInboundDeps, messageId: string): Promise<DeliveryOutcome> {
  const { connectionId, state } = address;
  const key = `${MESSAGE_PREFIX}${messageId}`;
  const stored = (await state.get(key)) as MailInMessageEntry | undefined;
  if (!stored || stored.status !== 'pending') return { status: 'skipped', why: stored ? stored.status : 'unknown message' };
  const binding = await readBinding(state);
  if (!binding) return { status: 'skipped', why: 'the address has no binding' };
  const now = nowOf(deps).getTime();
  if (isClaimed(stored, now)) return { status: 'skipped', why: 'another delivery holds it' };
  const uploads: Record<string, MailInUploaded> = { ...stored.uploaded };
  const entry: MailInMessageEntry = { ...stored, uploaded: uploads, landed: { ...stored.landed } };
  /** What the row held after this run's last read or write: every save swaps from it. */
  let held: unknown = stored;
  const save = async () => {
    const next: unknown = JSON.parse(JSON.stringify(entry));
    if (!(await state.swap(key, held, next))) throw new ClaimLost('another delivery took the message over');
    held = next;
  };
  /** A save that must not throw: false when another delivery has the message. */
  const saved = () => save().then(() => true, (err: unknown) => (err instanceof ClaimLost ? false : Promise.reject(err)));
  const taken: DeliveryOutcome = { status: 'skipped', why: 'another delivery took the message over' };
  const deadLetter = async (error: string): Promise<DeliveryOutcome> => {
    entry.status = 'dead-lettered';
    entry.lastError = error;
    delete entry.claim;
    if (!(await saved())) return taken;
    await address.recordUse({ ok: false, error }).catch(() => undefined);
    await bumpStats(state, (s) => ({ ...s, deadLettered: s.deadLettered + 1 }));
    return { status: 'dead-lettered', attempts: entry.attempts, error };
  };
  // Only a killed run leaves a pending message out of attempts: every other failure dead-letters it.
  if (entry.attempts >= MAX_DELIVERY_ATTEMPTS) return deadLetter(entry.lastError ?? 'the delivery was interrupted on every attempt');
  entry.claim = { token: ulid(), until: instant.parse(new Date(now + CLAIM_MS).toISOString()) };
  entry.attempts += 1;
  if (!(await saved())) return taken;
  try {
    const raw = await deps.store.get(entry.objectKey);
    if (!raw) throw new Error('the stored message is gone');
    const email = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
    const fields = headerFields(raw) ?? [];
    const verdict = authVerdict(fields, deps.authservId);
    const scope = await address.scope(binding.scopeId);
    const files = email.attachments;
    if (!entry.invoked) {
      const text = email.text ?? null;
      const change = mailInChange.parse({
        change: 'message',
        connectionId,
        messageId,
        headerMessageId: email.messageId ?? null,
        to: binding.address,
        envelopeFrom: entry.envelopeFrom ?? '',
        from: mailbox(email.from),
        replyTo: mailbox(email.replyTo?.[0]),
        recipients: { to: addressesOf(email.to), cc: addressesOf(email.cc) },
        subject: email.subject ?? null,
        date: isoOrNull(email.date),
        inReplyTo: email.inReplyTo ?? null,
        references: (email.references ?? '').split(/\s+/).filter(Boolean),
        text: text === null ? null : text.slice(0, MAIL_IN_MAX_TEXT_CHARS),
        textTruncated: text !== null && text.length > MAIL_IN_MAX_TEXT_CHARS,
        hasHtml: typeof email.html === 'string' && email.html.length > 0,
        authentication: { spf: verdict.spf, dkim: verdict.dkim, dmarc: verdict.dmarc },
        attachments: files.map((f, index) => ({
          index,
          filename: f.filename ?? `attachment-${index + 1}`,
          contentType: f.mimeType || 'application/octet-stream',
          size: bytesOf(f.content).byteLength,
          lands: index < MAIL_IN_MAX_ATTACHMENTS,
        })),
        receivedAt: entry.receivedAt,
      });
      const answer = mailInMessageAnswer.safeParse(await scope.invoke(binding.operation, change));
      const invoked = { entity: answer.success ? (answer.data.entity ?? null) : null, raw: answer.success && answer.data.raw === true };
      // Delivered with nowhere to land it, the only copy of what it asked to keep would be deleted
      // below. Thrown before the save, so a retry asks the operation again.
      if (invoked.raw && !invoked.entity) throw new Error('the answer asked to keep the original (raw: true) but named no entity');
      entry.invoked = invoked;
      await save();
    }
    const entity = entry.invoked.entity;
    if (entity) {
      let attachments: Awaited<ReturnType<MailInConnection['attachments']>> | undefined;
      // Two steps, each saved: the bytes are stored once, and a failed invoke retries the invoke.
      const uploadOnce = async (slot: string, filename: string, contentType: string, body: () => ByteBody): Promise<MailInUploaded> => {
        const done = uploads[slot];
        if (done) return done;
        attachments ??= await address.attachments(binding.scopeId);
        const record = await attachments.upload({ entity, filename, contentType, visibility: 'internal', body: body() });
        const uploaded = { id: record.id, filename: record.filename, contentType: record.contentType, size: record.size, sha256: record.sha256 };
        uploads[slot] = uploaded;
        await save();
        return uploaded;
      };
      if (entry.invoked.raw && !entry.landed[RAW_SLOT]) {
        // Always the streamed route: a buffered upload copies the whole file again on its way, where
        // the stream copies 1 MiB at a time. The bytes themselves stay held either way.
        const uploaded = await uploadOnce(RAW_SLOT, 'message.eml', 'message/rfc822', () => bytesStream(raw));
        await scope.invoke(binding.operation, mailInChange.parse({ change: 'raw', connectionId, messageId, attachment: uploaded }));
        entry.landed[RAW_SLOT] = uploaded.id;
        await save();
      }
      for (const [index, file] of files.entries()) {
        if (index >= MAIL_IN_MAX_ATTACHMENTS) break;
        if (entry.landed[String(index)]) continue;
        const uploaded = await uploadOnce(
          String(index),
          file.filename ?? `attachment-${index + 1}`,
          file.mimeType || 'application/octet-stream',
          () => connectorUploadBody(bytesOf(file.content)),
        );
        await scope.invoke(binding.operation, mailInChange.parse({ change: 'attachment', connectionId, messageId, index, attachment: uploaded }));
        entry.landed[String(index)] = uploaded.id;
        await save();
      }
    }
    entry.status = 'delivered';
    entry.deliveredAt = instant.parse(nowOf(deps).toISOString());
    delete entry.claim;
    delete entry.lastError;
    delete entry.envelopeFrom;
    delete entry.uploaded;
    await save();
    // The bytes now live in the scope, as the vertical chose to keep them; the platform keeps none.
    await deps.store.delete(entry.objectKey);
    await bumpStats(state, (s) => ({ ...s, delivered: s.delivered + 1 }));
    await address.recordUse({ ok: true }).catch(() => undefined);
    return { status: 'delivered', attachments: Object.keys(entry.landed).filter((slot) => slot !== RAW_SLOT).length };
  } catch (err) {
    if (err instanceof ClaimLost) return taken;
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    if (entry.attempts >= MAX_DELIVERY_ATTEMPTS) return deadLetter(error);
    delete entry.claim;
    entry.lastError = error;
    const wait = Math.min(60_000 * 2 ** entry.attempts, MAX_BACKOFF_MS);
    entry.nextAttemptAt = instant.parse(new Date(nowOf(deps).getTime() + wait).toISOString());
    if (!(await saved())) return taken;
    await address.recordUse({ ok: false, error }).catch(() => undefined);
    return { status: 'retrying', attempts: entry.attempts, error, nextAttemptAt: entry.nextAttemptAt };
  }
}

export interface MailInSweepResult {
  /** The address's binding count — one, or zero for a connection with none. */
  found: number;
  delivered: number;
  retrying: number;
  deadLettered: number;
  failed: { scopeId: string; error: string }[];
}

/**
 * One address's pass: deliver what is due, oldest first, at most {@link SWEEP_BATCH}; and forget the
 * dedupe records of messages delivered more than {@link DEDUPE_RETENTION_MS} ago.
 */
export async function sweepMailIn(address: MailInConnection, deps: MailInInboundDeps, opts: { batch?: number } = {}): Promise<MailInSweepResult> {
  const { state } = address;
  const binding = await readBinding(state);
  const result: MailInSweepResult = { found: binding ? 1 : 0, delivered: 0, retrying: 0, deadLettered: 0, failed: [] };
  if (!binding) return result;
  const now = nowOf(deps).getTime();
  const entries = await messageEntries(state);
  for (const { key, entry } of entries) {
    if (entry.status === 'delivered' && entry.deliveredAt && now - Date.parse(entry.deliveredAt) > DEDUPE_RETENTION_MS) {
      await state.put(key, null);
    }
  }
  const due = entries
    .filter((e) => e.entry.status === 'pending' && Date.parse(e.entry.nextAttemptAt) <= now && !isClaimed(e.entry, now))
    .sort((a, b) => a.entry.receivedAt.localeCompare(b.entry.receivedAt))
    .slice(0, opts.batch ?? SWEEP_BATCH);
  for (const { key } of due) {
    const outcome = await deliverInboundMail(address, deps, key.slice(MESSAGE_PREFIX.length));
    if (outcome.status === 'delivered') result.delivered += 1;
    if (outcome.status === 'retrying') result.retrying += 1;
    if (outcome.status === 'dead-lettered') {
      result.deadLettered += 1;
      result.failed.push({ scopeId: binding.scopeId, error: `a message was dead-lettered: ${outcome.error}` });
    }
  }
  return result;
}
