/**
 * Recorded connector calls for a local run (#3379, the mock profiles of connector-scripts.md §4):
 * the exchanges a connector had with its provider, captured once and answered from afterwards, so
 * a dev loop or a suite can run the real connector without the provider or its credential.
 *
 * A recording holds whatever the provider answered, which is the tenant's data, and whatever the
 * connector sent, which includes its credential. So a recording is written raw only under the dev
 * server's data directory (`.data/`, which a scaffolded project ignores), and leaves it only through
 * {@link scrubRecording}: a replay from anywhere else refuses a recording that is not scrubbed.
 *
 * What the scrub does, and what it cannot: it redacts credential-bearing headers, query parameters
 * and body fields by name, every string it is told is a secret, every e-mail address, and every
 * binary body. It cannot know which other strings are a person's data. Read the scrubbed file
 * before committing it.
 */
import { z } from 'zod';
import { canonicalJson } from './idempotency.js';

/** The variable `substrat dev --connectors <mode>` hands a dev process its connector network mode in. */
export const DEV_CONNECTORS_ENV = 'SUBSTRAT_DEV_CONNECTORS';

/** `live`: the provider answers. `record`: it answers and each exchange is kept. `replay`: the recording answers. */
export const devConnectorMode = z.enum(['live', 'record', 'replay']);
export type DevConnectorMode = z.infer<typeof devConnectorMode>;

/** The mode a dev process was handed, `live` when none or an unknown one was. */
export function devConnectorModeOf(raw: string | undefined): DevConnectorMode {
  const parsed = devConnectorMode.safeParse(raw);
  return parsed.success ? parsed.data : 'live';
}

const headers = z.record(z.string(), z.string());

/** One body: text as it was, bytes as base64. `null`: there was none. */
export const recordedBody = z
  .object({ encoding: z.enum(['utf8', 'base64']), data: z.string() })
  .strict()
  .nullable();
export type RecordedBody = z.infer<typeof recordedBody>;

export const recordedCall = z
  .object({
    request: z.object({ method: z.string().min(1), url: z.string().min(1), headers, body: recordedBody }).strict(),
    response: z.object({ status: z.number().int().min(100).max(599), headers, body: recordedBody }).strict(),
  })
  .strict();
export type RecordedCall = z.infer<typeof recordedCall>;

export const connectorRecording = z
  .object({
    version: z.literal(1),
    /** True only on what {@link scrubRecording} wrote. */
    scrubbed: z.boolean(),
    calls: z.array(recordedCall),
  })
  .strict();
export type ConnectorRecording = z.infer<typeof connectorRecording>;

/** The most bytes one recording an app's environment holds may have, as compact JSON: it is a value in the directory's row. */
export const CONNECTOR_RECORDING_BYTES_MAX = 128 * 1024;
/** The most connectors one environment holds a recording for. */
export const CONNECTOR_RECORDINGS_PER_ENVIRONMENT_MAX = 8;

/** A connector's provider slug, as a recording is kept by it: `planima`, or `acme.docbox` for one an app defines. */
export const connectorRecordingProvider = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/, 'a provider is lower case, e.g. planima or acme.docbox');

/** A recording an app's environment may hold: a connector recording within {@link CONNECTOR_RECORDING_BYTES_MAX}. */
export const environmentConnectorRecording = connectorRecording.refine(
  (r) => new TextEncoder().encode(JSON.stringify(r)).byteLength <= CONNECTOR_RECORDING_BYTES_MAX,
  { message: `an environment holds a connector recording of at most ${CONNECTOR_RECORDING_BYTES_MAX} bytes as JSON: record a smaller account, or fewer calls` },
);

/** What answers a named environment's calls to one provider instead of the provider (D-93 Q4). */
export const recordedConnector = z
  .object({
    environment: z.string().min(1),
    /** Null when the environment holds no recording for the provider: every request is then refused. */
    recording: connectorRecording.nullable(),
  })
  .strict();
export type RecordedConnector = z.infer<typeof recordedConnector>;

/**
 * `PUT /verticals/:slug/environments/:name/connector-recordings/:provider`: keep `recording` for the
 * environment's calls to that connector (D-93 Q3). `DELETE` on the same path takes it away.
 */
export const setEnvironmentConnectorRecordingBody = z.object({ recording: environmentConnectorRecording });
export type SetEnvironmentConnectorRecordingBody = z.infer<typeof setEnvironmentConnectorRecordingBody>;

/**
 * A recording answering instead of the provider: one function per run of calls. It answers a request by
 * its method and URL (a scrubbed recording's URL, scrubbed the same way), the calls for one request in
 * the order they were recorded, the last again once they run out, and throws for a request it has no
 * call for. Nothing is sent. `label` names the recording and `advice` says how to record more.
 */
export function replayRecording(recording: ConnectorRecording, label: string, advice: string): (method: string, url: string) => Response {
  const byKey = new Map<string, RecordedCall[]>();
  for (const call of recording.calls) {
    const key = `${call.request.method.toUpperCase()} ${call.request.url}`;
    byKey.set(key, [...(byKey.get(key) ?? []), call]);
  }
  const served = new Map<string, number>();
  return (method, url) => {
    const key = `${method.toUpperCase()} ${recording.scrubbed ? scrubUrl(url) : url}`;
    const calls = byKey.get(key);
    if (!calls) throw new Error(`${label} has no recorded answer for ${key}. ${advice}`);
    const n = served.get(key) ?? 0;
    served.set(key, n + 1);
    return recordedResponse(calls[Math.min(n, calls.length - 1)]!.response);
  };
}

/** Statuses whose response has no body. */
const NULL_BODY = new Set([101, 204, 205, 304]);

/** One recorded answer, as the provider's response read. */
export function recordedResponse({ status, headers, body }: RecordedCall['response']): Response {
  const bytes =
    body === null || NULL_BODY.has(status) ? null : body.encoding === 'utf8' ? body.data : Uint8Array.from(atob(body.data), (c) => c.charCodeAt(0));
  return new Response(bytes, { status, headers });
}

/** What stands in for a value the scrub removed. */
export const REDACTED = '<redacted>';
/** What stands in for an e-mail address the scrub removed. */
export const REDACTED_EMAIL = 'redacted@example.invalid';

/** A header, query parameter or body field whose name says it carries a credential. */
const SENSITIVE_NAME = /auth|token|secret|password|passwd|pwd|cookie|session|signature|api[-_]?key|^key$|credential/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export interface ScrubOptions {
  /** Values to remove wherever they appear: the connection's credential fields, say. */
  secrets?: readonly string[];
}

function scrubText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 0) out = out.split(secret).join(REDACTED);
  return out.replace(EMAIL, REDACTED_EMAIL);
}

function scrubJson(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === 'string') return scrubText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => scrubJson(v, secrets));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE_NAME.test(k) && v !== null ? REDACTED : scrubJson(v, secrets)]),
    );
  }
  return value;
}

/**
 * A URL as a scrubbed recording keys it: no user info, and a query parameter whose name says it
 * carries a credential redacted. A replay keys a live request the same way, so it still finds the
 * call a scrubbed recording kept.
 */
export function scrubUrl(url: string, secrets: readonly string[] = []): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return scrubText(url, secrets);
  }
  parsed.username = '';
  parsed.password = '';
  for (const key of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_NAME.test(key)) parsed.searchParams.set(key, REDACTED);
  }
  const clean = scrubText(parsed.toString(), secrets);
  // As a URL writes it, so scrubbing it again changes nothing.
  return URL.canParse(clean) ? new URL(clean).toString() : clean;
}

function scrubHeaders(h: Record<string, string>, secrets: readonly string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SENSITIVE_NAME.test(k) ? REDACTED : scrubText(v, secrets)]));
}

/** A form's name or value as it was before `application/x-www-form-urlencoded` wrote it, or as it stands when it is not one. */
function formDecoded(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
}

/** A form body scrubbed as a JSON one is: by field name, then by value, a value the scrub leaves alone kept as it was sent. */
function scrubForm(text: string, secrets: readonly string[]): string {
  return text
    .split('&')
    .map((pair) => {
      const at = pair.indexOf('=');
      if (at < 0) return scrubText(pair, secrets);
      const name = pair.slice(0, at);
      if (SENSITIVE_NAME.test(formDecoded(name))) return `${name}=${REDACTED}`;
      const value = pair.slice(at + 1);
      const plain = formDecoded(value);
      const clean = scrubText(plain, secrets);
      return `${scrubText(name, secrets)}=${clean === plain ? value : encodeURIComponent(clean)}`;
    })
    .join('&');
}

function scrubBody(body: RecordedBody, secrets: readonly string[]): RecordedBody {
  if (body === null) return null;
  // Bytes are a file the provider holds: the scrub cannot read it, so it does not keep it.
  if (body.encoding === 'base64') return { encoding: 'base64', data: '' };
  try {
    return { encoding: 'utf8', data: JSON.stringify(scrubJson(JSON.parse(body.data), secrets)) };
  } catch {
    // A form has no white space: it writes one as `+` or `%20`.
    const form = body.data.includes('=') && !/\s/.test(body.data);
    return { encoding: 'utf8', data: form ? scrubForm(body.data, secrets) : scrubText(body.data, secrets) };
  }
}

/**
 * A JSON value scrubbed as a recording's JSON body is: a field whose name says it carries a credential
 * redacted, every e-mail address and every string in `secrets` replaced. The peer recordings of D-83
 * (`peer-recording.ts`) scrub an operation's result with it; an input, which is matched, takes
 * {@link digestScrubJsonValue} instead.
 */
export function scrubJsonValue(value: unknown, options: ScrubOptions = {}): unknown {
  return scrubJson(value, [...(options.secrets ?? [])].sort((a, b) => b.length - a.length));
}

/** What stands in for a value {@link digestScrubJsonValue} removed: the SHA-256 of the original, as canonical JSON. */
const DIGESTED = /^<redacted:[0-9a-f]{64}>$/;

async function digestOf(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(value))));
  return `<redacted:${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}>`;
}

async function digestScrubJson(value: unknown, secrets: readonly string[]): Promise<unknown> {
  if (typeof value === 'string') return DIGESTED.test(value) || scrubText(value, secrets) === value ? value : digestOf(value);
  if (Array.isArray(value)) return Promise.all(value.map((v) => digestScrubJson(v, secrets)));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value as Record<string, unknown>).map(async ([k, v]): Promise<[string, unknown]> => [
          k,
          !SENSITIVE_NAME.test(k) || v === null ? await digestScrubJson(v, secrets) : typeof v === 'string' && DIGESTED.test(v) ? v : await digestOf(v),
        ]),
      ),
    );
  }
  return value;
}

/**
 * A JSON value scrubbed for MATCHING rather than for reading: what {@link scrubJsonValue} would redact
 * (a field whose name says it carries a credential, a string holding an e-mail address or one of
 * `secrets`) is replaced by `<redacted:` + the SHA-256 of the original + `>`, not by one constant. Two
 * inputs that differed still differ once scrubbed, so a recording keyed by them answers each with its
 * own result, and an input the recording never saw finds nothing. A value already in that form is kept,
 * so scrubbing twice changes nothing. A digest hides a high-entropy value, not a guessable one: an
 * e-mail address can be found again by hashing a list of candidates.
 */
export function digestScrubJsonValue(value: unknown, options: ScrubOptions = {}): Promise<unknown> {
  return digestScrubJson(value, [...(options.secrets ?? [])].sort((a, b) => b.length - a.length));
}

/** Every spelling a secret may be recorded in, longest first: as it is, and as a URL and a form write it. */
function spellingsOf(secrets: readonly string[]): string[] {
  const all = secrets.flatMap((secret) => [secret, encodeURIComponent(secret), new URLSearchParams([['', secret]]).toString().slice(1)]);
  return [...new Set(all)].sort((a, b) => b.length - a.length);
}

/** A copy of `recording` fit to leave the data directory, marked `scrubbed`. See the module note for its limits. */
export function scrubRecording(recording: ConnectorRecording, options: ScrubOptions = {}): ConnectorRecording {
  const secrets = spellingsOf(options.secrets ?? []);
  return {
    version: 1,
    scrubbed: true,
    calls: recording.calls.map((call) => ({
      request: {
        method: call.request.method,
        url: scrubUrl(call.request.url, secrets),
        headers: scrubHeaders(call.request.headers, secrets),
        body: scrubBody(call.request.body, secrets),
      },
      response: {
        status: call.response.status,
        headers: scrubHeaders(call.response.headers, secrets),
        body: scrubBody(call.response.body, secrets),
      },
    })),
  };
}
