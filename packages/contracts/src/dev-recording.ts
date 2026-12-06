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
  return scrubText(parsed.toString(), secrets);
}

function scrubHeaders(h: Record<string, string>, secrets: readonly string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SENSITIVE_NAME.test(k) ? REDACTED : scrubText(v, secrets)]));
}

function scrubBody(body: RecordedBody, secrets: readonly string[]): RecordedBody {
  if (body === null) return null;
  // Bytes are a file the provider holds: the scrub cannot read it, so it does not keep it.
  if (body.encoding === 'base64') return { encoding: 'base64', data: '' };
  try {
    return { encoding: 'utf8', data: JSON.stringify(scrubJson(JSON.parse(body.data), secrets)) };
  } catch {
    return { encoding: 'utf8', data: scrubText(body.data, secrets) };
  }
}

/**
 * A JSON value scrubbed as a recording's JSON body is: a field whose name says it carries a credential
 * redacted, every e-mail address and every string in `secrets` replaced. The peer recordings of D-83
 * (`peer-recording.ts`) scrub an operation's input and result with it, and a live input before matching.
 */
export function scrubJsonValue(value: unknown, options: ScrubOptions = {}): unknown {
  return scrubJson(value, [...(options.secrets ?? [])].sort((a, b) => b.length - a.length));
}

/** A copy of `recording` fit to leave the data directory, marked `scrubbed`. See the module note for its limits. */
export function scrubRecording(recording: ConnectorRecording, options: ScrubOptions = {}): ConnectorRecording {
  const secrets = [...(options.secrets ?? [])].sort((a, b) => b.length - a.length);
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
