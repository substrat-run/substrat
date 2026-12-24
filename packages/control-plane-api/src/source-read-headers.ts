import {
  SOURCE_HEADER_CHECK_KEY,
  SOURCE_HEADER_CHECK_TIMEOUT_MS,
  fileSourceRoot,
  judgeSourceReadLink,
  resolvedInsideRoot,
  sourceHeaderCheck,
  sourceHeaderCheckDue,
  sourceHeaderCheckHonoured,
  sourceHeaderCheckRespond,
  sourceHeadersVerified,
  sourceItemIdRefusal,
  typedHostRefusal,
  type Connection,
  type ConnectionFact,
  type SourceHeaderCheck,
  type SourceHeaderCheckOutcome,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import type { SourcePresignPrepared } from './vertical-connectors.js';

/**
 * The header check (#4315, `docs/rfc/source-item-presign.md` §4.9): whether the server behind a
 * connection's typed host honours the response headers a read link binds. A server that ignores
 * `response-content-type` and `response-content-disposition` would serve a stored type, so a third
 * party's `.html` could run as a page on the customer's origin. Until a connection passes, it gets no
 * browser link.
 *
 * The check asks the connector for one file under a bound folder (`presign-sample`), has it sign that
 * file with values no stored object carries, judges the link as every read link is judged, and reads one
 * byte of it itself. That read is an outbound call to an address a tenant chose, so it is held to D-98's
 * rule for a typed host at the moment it is sent, not when the address was saved:
 *
 * - `https` on port 443 to the connection's own typed host, a public DNS name that is not the
 *   platform's (`typedHostRefusal`, the rule the egress worker holds every such request to);
 * - the name is resolved by the platform's network at the fetch, which refuses a private address, so a
 *   name that now points somewhere private gets no answer and the check does not pass;
 * - no redirect is followed (`redirect: 'manual'`): a redirect is a new request under D-98, and a
 *   server that redirects its signed reads does not pass;
 * - `GET` with `Range: bytes=0-0`, a time limit, and the body cancelled unread.
 *
 * The link and the item never leave this function: the stored result is the typed host, the time and
 * the outcome, and a failure is an outcome, never the runtime's error text (which can carry the URL).
 */

/** The one request the check sends: what it needs of the runtime's `fetch`, and nothing a connector holds. */
export type SourceHeaderCheckFetch = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal },
) => Promise<Pick<Response, 'status' | 'type' | 'headers' | 'body'>>;

export interface SourceHeaderCheckDeps {
  host: ScopeHost;
  /** The platform's own fetch. Called once per check, only after the rule above admitted the link. */
  fetch: SourceHeaderCheckFetch;
  /** The platform's own domains, as the egress worker names them; none named refuses every host. */
  platformDomains: readonly string[];
  /** The platform's clock, in milliseconds. */
  now(): number;
  /** The check's nonce; random by default. */
  nonce?(): string;
  timeoutMs?: number;
  /** A link the connector signed and the platform refused: the connector-fault counter. Never handed the link. */
  linkRefused?(connection: Connection, why: string): void;
}

const randomNonce = () => [...globalThis.crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Run the check for `connection` through the binding `prepared` was made for. Records nothing; see {@link checkSourceReadHeaders}. */
export async function runSourceHeaderCheck(
  deps: SourceHeaderCheckDeps,
  connection: Connection,
  prepared: Extract<SourcePresignPrepared, { ok: true }>,
): Promise<SourceHeaderCheckOutcome> {
  const sampled = await prepared.sample().catch(() => ({ ok: false }) as const);
  if (!sampled.ok) return 'unreachable';
  if (sampled.itemId === null) return 'no-file';
  if (sourceItemIdRefusal(sampled.itemId) !== null) return 'refused';
  const root = fileSourceRoot.safeParse(prepared.binding.options.fileSourceRoot);
  if (!root.success) return 'refused';

  const respond = sourceHeaderCheckRespond((deps.nonce ?? randomNonce)());
  const expiresInSeconds = 60;
  const signed = await prepared.sign({ itemId: sampled.itemId, method: 'GET', expiresInSeconds, respond }).catch(() => ({ ok: false }) as const);
  if (!signed.ok) return 'unreachable';
  const answer = signed.answer;
  if (!answer.ok) return answer.refused === 'unreachable' ? 'unreachable' : 'refused';
  if (!resolvedInsideRoot(root.data, answer.resolved, sampled.itemId)) return 'refused';
  const judged = judgeSourceReadLink(answer.url, {
    typedHost: prepared.typedHost,
    urlStyle: prepared.presign.urlStyle,
    bucket: root.data.bucket,
    key: answer.resolved.path,
    respond,
    now: deps.now(),
    expiresInSeconds,
    answeredExpiresAt: answer.expiresAt,
  });
  if (!judged.ok) {
    deps.linkRefused?.(connection, judged.why);
    return 'refused';
  }

  // D-98 at the moment of sending: the same rule the egress worker holds a typed-host request to.
  const url = new URL(answer.url);
  if (typedHostRefusal(url, deps.platformDomains) !== null) return 'unreachable';
  let response: Awaited<ReturnType<SourceHeaderCheckFetch>>;
  try {
    response = await deps.fetch(url.href, {
      method: 'GET',
      headers: { range: 'bytes=0-0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs ?? SOURCE_HEADER_CHECK_TIMEOUT_MS),
    });
  } catch {
    return 'unreachable';
  }
  await response.body?.cancel().catch(() => {});
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) return 'redirected';
  if (response.status !== 200 && response.status !== 206) return 'unreachable';
  return sourceHeaderCheckHonoured(
    { contentType: response.headers.get('content-type'), contentDisposition: response.headers.get('content-disposition') },
    respond,
  )
    ? 'verified'
    : 'ignored';
}

/** Run the check and record its result on the connection, against the typed host it ran for. */
export async function checkSourceReadHeaders(
  deps: SourceHeaderCheckDeps,
  connection: Connection,
  prepared: Extract<SourcePresignPrepared, { ok: true }>,
): Promise<SourceHeaderCheck> {
  const outcome = await runSourceHeaderCheck(deps, connection, prepared);
  const record = sourceHeaderCheck.parse({ host: prepared.typedHost, checkedAt: new Date(deps.now()).toISOString(), outcome });
  await deps.host.admin.putConnectorState(connection.id, SOURCE_HEADER_CHECK_KEY, record, { tenantId: connection.tenantId });
  return record;
}

/** The stored result for `connection`, as written; null when none is. */
export async function storedSourceHeaderCheck(host: ScopeHost, connection: Pick<Connection, 'id' | 'tenantId'>): Promise<unknown> {
  return host.admin.getConnectorState(connection.id, SOURCE_HEADER_CHECK_KEY, { tenantId: connection.tenantId });
}

/**
 * Whether a browser link may be issued for `connection` now (§4.13 row 6): a stored pass on its current
 * typed host within its age, or, when a check is due (none yet, an address change, a pass aged out, or a
 * failure older than the retry interval), one run now and recorded. A failure inside the retry interval
 * answers no without calling the server again.
 */
export async function sourceReadHeadersAdmit(
  deps: SourceHeaderCheckDeps,
  connection: Connection,
  prepared: Extract<SourcePresignPrepared, { ok: true }>,
): Promise<boolean> {
  const now = deps.now();
  const stored = await storedSourceHeaderCheck(deps.host, connection);
  if (sourceHeadersVerified(stored, prepared.typedHost, now)) return true;
  if (!sourceHeaderCheckDue(stored, prepared.typedHost, now)) return false;
  return (await checkSourceReadHeaders(deps, connection, prepared)).outcome === 'verified';
}

const SAID: Record<SourceHeaderCheckOutcome, string> = {
  verified: 'yes: the storage honours the headers a link sets',
  ignored: 'no: the storage ignores the headers a link sets, so files are not opened from a browser',
  redirected: 'no: the storage redirected a signed read, which the platform does not follow',
  unreachable: 'not checked: the storage did not answer the check',
  'no-file': 'not checked yet: the connected folder holds no file',
  refused: 'no: the connector did not sign a read link the platform accepts',
};

/** The check's result as a probe's fact, for the person pressing Test connection. Names no file or link. */
export function sourceHeaderCheckFact(check: SourceHeaderCheck): ConnectionFact {
  return { label: 'Files open in a browser', value: SAID[check.outcome] };
}
