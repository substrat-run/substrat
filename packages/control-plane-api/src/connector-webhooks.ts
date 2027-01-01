import {
  CONNECTOR_WEBHOOK_FORWARDED_HEADERS,
  CONNECTOR_WEBHOOK_MAX_AGE_SECONDS,
  CONNECTOR_WEBHOOK_MAX_BODY_BYTES,
  CONNECTOR_WEBHOOK_REPLAY_WINDOW_SECONDS,
  CONNECTOR_WEBHOOK_SEEN_MAX,
  PROBLEM_CONTENT_TYPE,
  VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY,
  connectionId as connectionIdSchema,
  connectorWebhookDelivery,
  connectorWebhookSeen,
  instant,
  isVerticalConnectorProvider,
  problemForStatus,
  substratError,
  toProblem,
  type Connection,
  type ConnectionId,
  type ConnectorWebhookScheme,
  type ConnectorWebhookSeen,
} from '@substrat-run/contracts';
import type { WebhookAdmission, WebhookPlace, WebhookTarget } from './connector-webhook-admission.js';
import { connectionOfWebhookAddress, markedWebhookPath } from './connector-webhook-address.js';
import { fileDeliveryOutcome } from './connector-webhook-failures.js';
import { openVerticalConnection, runVerticalConnectorWebhook, webhookFactsOf, type VerticalConnectorDeps, type WebhookNoted, type WebhookRunReport } from './vertical-connectors.js';

/**
 * #4806: webhook ingress for an app-defined connector (docs/architecture/vertical-connectors.md §6.5).
 *
 * The app declares the scheme its provider signs with and the credential field holding the signing
 * secret. The platform holds that secret: it reads the body up to a bound, verifies the signature in
 * constant time (Web Crypto's `verify`, never a string comparison), bounds a signed timestamp's age,
 * remembers each verified delivery so the same one again runs nothing, and answers the provider before
 * anything of the app's runs. Only then is the delivery handed to the app (`run`), as a `webhook` call.
 *
 * Every refusal is the same 404, so the answer is no oracle for which connections exist or which secret
 * one holds; the reason is for the log. The verification itself ({@link verifyConnectorWebhook}) knows
 * nothing of apps, so a first-party connector whose provider signs the same way uses it too (#3565).
 */

type Headers = { get(name: string): string | null };

/**
 * A verified call: the id it is remembered by, which is always derived from the signature (so from the
 * signed bytes), and Slack's `url_verification` challenge when it is one.
 */
export type WebhookVerdict = { ok: true; id: string; challenge?: string } | { ok: false; reason: string; /** No signature of the declared scheme that matches. */ unsigned?: true };

const enc = new TextEncoder();

function bytesOfHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** HMAC-SHA256 of `data` under `secret` against `signatureHex`, compared by Web Crypto in constant time. */
async function hmacMatches(secret: string, data: Uint8Array, signatureHex: string): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, bytesOfHex(signatureHex), new Uint8Array(data));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Slack's `url_verification` challenge in a verified body, or undefined. */
function slackChallengeOf(body: Uint8Array): string | undefined {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { type?: unknown; challenge?: unknown };
    return parsed.type === 'url_verification' && typeof parsed.challenge === 'string' && parsed.challenge.length <= 1024 ? parsed.challenge : undefined;
  } catch {
    return undefined;
  }
}

/** Verify one call by `scheme`, at `now` (ms). Nothing is decided from the body before its signature holds. */
export async function verifyConnectorWebhook(input: { scheme: ConnectorWebhookScheme; secret: string; body: Uint8Array; headers: Headers; now: number }): Promise<WebhookVerdict> {
  const { scheme, secret, body, headers, now } = input;
  if (secret.length === 0) return { ok: false, reason: 'the connection holds no signing secret' };
  if (scheme === 'github') {
    const sig = /^sha256=([0-9a-f]{64})$/i.exec(headers.get('x-hub-signature-256') ?? '');
    if (!sig) return { ok: false, unsigned: true, reason: 'no X-Hub-Signature-256 signature' };
    if (!(await hmacMatches(secret, body, sig[1]!))) return { ok: false, unsigned: true, reason: 'the signature does not match the body' };
    // Remembered by what the signature covers, never by an unsigned header: the same signed body is the
    // same delivery whatever `X-GitHub-Delivery` it arrives with.
    return { ok: true, id: `sha256=${sig[1]!.toLowerCase()}` };
  }
  const ts = headers.get('x-slack-request-timestamp') ?? '';
  const sig = /^v0=([0-9a-f]{64})$/i.exec(headers.get('x-slack-signature') ?? '');
  if (!sig) return { ok: false, unsigned: true, reason: 'no X-Slack-Signature signature' };
  if (!/^\d{1,12}$/.test(ts)) return { ok: false, unsigned: true, reason: 'no X-Slack-Request-Timestamp' };
  if (!(await hmacMatches(secret, concat(enc.encode(`v0:${ts}:`), body), sig[1]!))) return { ok: false, unsigned: true, reason: 'the signature does not match the body' };
  // Judged after the signature, so the timestamp is the provider's: an age past the bound is a replay or a clock fault.
  if (Math.abs(now / 1000 - Number(ts)) > CONNECTOR_WEBHOOK_MAX_AGE_SECONDS) return { ok: false, reason: `the signed timestamp's age is over ${CONNECTOR_WEBHOOK_MAX_AGE_SECONDS} s` };
  const challenge = slackChallengeOf(body);
  return { ok: true, id: `${ts}.${sig[1]!.toLowerCase()}`, ...(challenge !== undefined ? { challenge } : {}) };
}

/** A call whose declared length is past {@link CONNECTOR_WEBHOOK_MAX_BODY_BYTES}. */
function declaresOversize(headers: Headers): boolean {
  const declared = Number(headers.get('content-length') ?? '');
  return Number.isFinite(declared) && declared > CONNECTOR_WEBHOOK_MAX_BODY_BYTES;
}

/**
 * The body of a call, or `'too-large'` past {@link CONNECTOR_WEBHOOK_MAX_BODY_BYTES}: refused on a
 * declared length before anything is read, and otherwise as soon as what arrives passes the bound.
 */
export async function readConnectorWebhookBody(request: Request): Promise<Uint8Array | 'too-large'> {
  if (declaresOversize(request.headers)) return 'too-large';
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > CONNECTOR_WEBHOOK_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * Remember a verified delivery in the connection's one row of recent ids, by compare-and-set: the row
 * as it now stands the first time, `seen` when the row already holds it, `busy` when other deliveries kept winning the
 * row. Expired ids are dropped on every write and the oldest go past the cap, so the row never grows
 * with time.
 */
async function rememberDelivery(deps: Pick<VerticalConnectorDeps, 'host'>, connection: Connection, id: string, now: number, windowSeconds: number): Promise<ConnectorWebhookSeen | 'seen' | 'busy'> {
  const of = { tenantId: connection.tenantId };
  for (let attempt = 0; attempt < 5; attempt++) {
    const held = await deps.host.admin.getConnectorState(connection.id, VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY, of);
    const parsed = connectorWebhookSeen.safeParse(held);
    const live = parsed.success ? parsed.data.ids.filter((e) => Date.parse(e.until) > now) : [];
    if (live.some((e) => e.id === id)) return 'seen';
    const next: ConnectorWebhookSeen = { ...(parsed.data?.filed ? { filed: parsed.data.filed } : {}), ids: [...live, { id, until: instant.parse(new Date(now + windowSeconds * 1000).toISOString()) }].slice(-CONNECTOR_WEBHOOK_SEEN_MAX) };
    if (await deps.host.admin.swapConnectorState(connection.id, VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY, held, next, of)) return next;
  }
  return 'busy';
}

/** What the route answers the provider, and the delivery to run after the answer, when there is one. */
export interface ConnectorWebhookIngress {
  status: 200 | 404 | 413 | 429 | 503;
  body: Record<string, unknown>;
  /** Why, for the log; never sent, and never the address, which holds a mark. Null: no line, as a flood would write one a call. */
  log: string | null;
  /** Refused for the caller's own fault: no right signature, too large a body, or a connection gone for good. Absent for a fault of ours and for what a promote can cure. */
  callersFault?: true;
  /** Hand the verified delivery to the app. Absent: nothing of the app's runs. */
  run?: () => Promise<WebhookRunReport>;
}

const refused = (log: string): ConnectorWebhookIngress => ({ status: 404, body: { error: 'not found' }, log });
const limited = (log: string | null): ConnectorWebhookIngress => ({ status: 429, body: { error: 'too many requests' }, log });
const tooLarge = (log: string): ConnectorWebhookIngress => ({ status: 413, body: { error: 'too large' }, log, callersFault: true });

/** The headers the app is handed: the scheme's forwarded ones, never the signature. */
function forwardedHeaders(scheme: ConnectorWebhookScheme, headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of CONNECTOR_WEBHOOK_FORWARDED_HEADERS[scheme]) {
    const value = headers.get(name);
    if (value !== null) out[name] = value.slice(0, 1024);
  }
  return out;
}

/**
 * What the provider is sent for an ingress answer. One refusal is one response, whatever was refused.
 */
export function connectorWebhookResponse(ingress: ConnectorWebhookIngress): Response {
  if (ingress.status === 200) return Response.json(ingress.body);
  const problem =
    ingress.status === 404
      ? toProblem(substratError('not_found', 'not found'))
      : problemForStatus(ingress.status, ingress.status === 413 ? 'the body is larger than a webhook may be' : ingress.status === 429 ? 'too many requests' : 'busy');
  // The counts' own minute. It asks the provider to wait; not every one sends again.
  const wait: Record<string, string> = ingress.status === 429 ? { 'retry-after': '60' } : {};
  return new Response(JSON.stringify(problem), { status: problem.status, headers: { 'content-type': PROBLEM_CONTENT_TYPE, ...wait } });
}

/**
 * What the directory says of a connection id: a live app-defined connection, owned by no named environment,
 * whose serving version declares a webhook. `lasting` marks a no that a promote cannot turn into a yes.
 */
async function webhookTargetOf(deps: VerticalConnectorDeps, id: ConnectionId): Promise<WebhookTarget | { refused: string; lasting?: true }> {
  const never = (why: string) => ({ refused: why, lasting: true as const });
  const tenantId = await deps.host.admin.connectionTenant({ connectionId: id });
  if (tenantId === null) return never('unknown connection');
  // The one connection, never the tenant's roster (#4806), and a live one only.
  const connection = (await deps.host.admin.listConnections(deps.actor, { tenantId, connectionId: id })).find((c) => c.id === id);
  if (!connection) return never('the connection is revoked');
  if (!isVerticalConnectorProvider(connection.provider)) return never('not an app-defined connection');
  // A named environment's own connection serves one scope on its own version, which no connection-level call reaches.
  if (connection.ownerScopeId !== null) return never("a named environment's own connection takes no webhook");
  const level = await deps.resolve({ tenantId, vertical: connection.vertical, scopeId: null, provider: connection.provider });
  if ('refused' in level) return { refused: level.refused };
  const { webhook } = level.declaration;
  return webhook ? { connection, webhook } : { refused: `the serving version declares no webhook for '${connection.provider}'` };
}

/**
 * The address a provider is pointed at for connection `id`, or null for one that takes no webhook now.
 * Calculated each time it is asked for, and stored nowhere.
 */
export async function connectorWebhookAddress(deps: VerticalConnectorDeps, marks: { boxKey: Uint8Array; origin: string }, id: ConnectionId): Promise<string | null> {
  if ('refused' in (await webhookTargetOf(deps, id))) return null;
  return new URL(await markedWebhookPath(marks.boxKey, id), marks.origin).href;
}

/**
 * The first judgement of a call to `/connectors/webhooks/:address`, asking nobody: the mark, and only then
 * which count the call belongs to, so a right mark is never refused for what invented addresses used up.
 * Every address without a right mark is answered alike, a live connection's id among them. No `boxKey`:
 * no address is right.
 */
export async function enterConnectorWebhook(
  admission: WebhookAdmission,
  call: { boxKey: Uint8Array | undefined; address: string | undefined; source: string; now: number },
): Promise<{ connectionId: ConnectionId; place: WebhookPlace } | { refused: ConnectorWebhookIngress }> {
  const connectionId = call.boxKey && (await connectionOfWebhookAddress(call.boxKey, call.address));
  if (!connectionId) return { refused: admission.admitUnmarked(call.source, call.now) ? refused('an address without a right mark') : limited(null) };
  const place = admission.enter(call.source, connectionId, call.now);
  return place ? { connectionId, place } : { refused: limited(null) };
}

/** Cloudflare's rate-limit binding, as the runtime hands it over: one count per key, shared by the worker's copies in a location, and approximate. */
export interface WebhookFaultCounter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * After the answer: a refusal that was the caller's own fault is counted in the one place the worker's copies
 * share, and past the limit this copy stops that source at that connection for a while. Never asked for a call that verified, for a
 * fault of ours, or while the stop holds. Answers the line to log, one for each stop. A counter that is
 * absent or fails leaves each copy with its own limits: it never refuses a call.
 */
export async function countWebhookFault(
  admission: WebhookAdmission,
  counter: WebhookFaultCounter | undefined,
  call: { source: string; connectionId: ConnectionId; now: () => number },
  ingress: ConnectorWebhookIngress,
): Promise<string | null> {
  const { source, connectionId, now } = call;
  if (!ingress.callersFault || !counter || admission.isStopped(source, connectionId, now())) return null;
  let within: boolean;
  try {
    within = (await counter.limit({ key: `${source} ${connectionId}` })).success;
  } catch {
    return `${connectionId}: the shared count of refused calls could not be asked; this copy's own limit holds`;
  }
  // Asked again: several calls may have been under way when the first of them was told.
  // The clock is read now: a call may have taken longer than the stop holds.
  const at = now();
  if (within || admission.isStopped(source, connectionId, at)) return null;
  admission.stop(source, connectionId, at);
  return `${connectionId}: one caller is over the shared limit of refused calls and is stopped at this connection for a while`;
}

/**
 * One call to a rightly marked address ({@link enterConnectorWebhook}), judged: a declared length past the bound first, the
 * same for every id; then, under `admission`'s limits, the connection id is held to the ids the directory
 * recently did not know and to its own limit, which counts the calls that verified; then the connection must be a live app-defined one, owned by no named environment, whose serving version declares a webhook; `admission` holds such a connection for a minute. The
 * credential is opened for every call, so a revoked connection admits nothing from the moment it is
 * revoked. Only then is the body read, when `body` is a reader, and the call must verify against the
 * secret its credential holds. The delivery is built and
 * checked before it is remembered, so a body that cannot be handed on is never answered as seen. A
 * delivery already remembered is answered and runs nothing.
 */
export async function receiveConnectorWebhook(
  deps: VerticalConnectorDeps,
  input: {
    connectionId: string | undefined;
    body: Uint8Array | (() => Promise<Uint8Array | 'too-large'>);
    headers: Headers;
    admission?: WebhookAdmission;
    /** The call's place among those of its source and connection, given back once it verifies. */
    place?: WebhookPlace;
  },
): Promise<ConnectorWebhookIngress> {
  if (declaresOversize(input.headers)) return tooLarge('the declared body is larger than a webhook may be');
  const id = connectionIdSchema.safeParse(input.connectionId ?? '');
  if (!id.success) return refused('malformed connection id');
  const refusedFor = (why: string) => refused(`${id.data}: ${why}`);
  const callersFault = (why: string): ConnectorWebhookIngress => ({ ...refusedFor(why), callersFault: true });
  // Before the directory is asked anything: an id it recently did not know, and an id over its limit.
  const at = Date.parse(deps.now());
  if (input.admission?.isUnknown(id.data, at)) return callersFault('unknown or revoked connection (remembered)');
  const overLimit = () => limited(`connection ${id.data} is over its call limit`);
  if (input.admission?.isConnectionOver(id.data, at)) return overLimit();
  let target = input.admission?.targetOf(id.data, at);
  if (!target) {
    if (input.admission?.admitLookup(id.data, at) === false) return overLimit();
    const said = await webhookTargetOf(deps, id.data);
    if ('refused' in said) {
      if (!said.lasting) return refusedFor(said.refused);
      input.admission?.rememberUnknown(id.data, at);
      return callersFault(said.refused);
    }
    input.admission?.rememberTarget(id.data, said, at);
    target = said;
  }
  const { connection, webhook } = target;
  let secret: string;
  try {
    secret = (await openVerticalConnection(deps, connection)).secret[webhook.secretField] ?? '';
  } catch (e) {
    return refusedFor(e instanceof Error ? e.message : String(e));
  }
  const body = typeof input.body === 'function' ? await input.body() : input.body;
  if (body === 'too-large') return callersFault('the body is larger than a webhook may be');
  const now = Date.parse(deps.now());
  const verdict = await verifyConnectorWebhook({ scheme: webhook.scheme, secret, body, headers: input.headers, now });
  if (!verdict.ok) return verdict.unsigned ? callersFault(verdict.reason) : refusedFor(verdict.reason);
  input.place?.verified();
  if (input.admission?.admitConnection(id.data, now) === false) return overLimit();
  // Slack's handshake: answered by the platform, after the signature, and never the app's.
  if (verdict.challenge !== undefined) return { status: 200, body: { challenge: verdict.challenge }, log: `${connection.id}: url_verification answered` };
  // Built before it is remembered: a delivery remembered and then refused would answer the provider's
  // retry as already received, and the app would never see it. Bytes that are not UTF-8 are refused
  // rather than replaced, which would grow the text past the bound the bytes were held to.
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return refusedFor('the body is not UTF-8 text');
  }
  const delivery = connectorWebhookDelivery.safeParse({
    id: verdict.id,
    scheme: webhook.scheme,
    receivedAt: new Date(now).toISOString(),
    headers: forwardedHeaders(webhook.scheme, input.headers),
    body: text,
  });
  if (!delivery.success) return refusedFor('the delivery does not fit what an app is handed');
  const remembered = await rememberDelivery(deps, connection, verdict.id, now, CONNECTOR_WEBHOOK_REPLAY_WINDOW_SECONDS[webhook.scheme]);
  if (remembered === 'seen') return { status: 200, body: { ok: true }, log: `${connection.id}: delivery ${verdict.id} already received; nothing ran` };
  if (remembered === 'busy') return { status: 503, body: { error: 'busy' }, log: `${connection.id}: delivery ${verdict.id} could not be remembered; the provider may retry` };
  return {
    status: 200,
    body: { ok: true },
    log: `${connection.id}: delivery ${verdict.id} verified`,
    run: async () => {
      const noted: WebhookNoted = { failures: [], worked: [] };
      try {
        return await runVerticalConnectorWebhook(deps, connection, delivery.data, noted);
      } catch (err) {
        noted.failures.push({ scopeId: '*', ...webhookFactsOf(err) });
        throw err;
      } finally {
        await fileDeliveryOutcome(deps, connection, remembered, noted);
      }
    },
  };
}
