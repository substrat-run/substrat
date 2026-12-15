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
 * and fields of a JSON, form or XML body by name, in a link inside an answer too; a credential its own
 * shape gives away (a provider's token prefix, a JSON Web Token, a webhook's address); every string it
 * is told is a secret, and every credential it removed by name, wherever else the recording repeats it;
 * every e-mail address, and every binary body. It cannot know a credential nothing names and no shape
 * gives away, nor which other strings are a person's data. Read the scrubbed file before committing it.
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
export function replayRecording(
  recording: ConnectorRecording,
  label: string,
  advice: string,
  /** The request as the refusal names it; the method and the whole URL when absent. */
  named?: (method: string, url: string) => string,
): (method: string, url: string) => Response {
  const byKey = new Map<string, RecordedCall[]>();
  for (const call of recording.calls) {
    const key = `${call.request.method.toUpperCase()} ${recording.scrubbed ? scrubUrl(call.request.url) : call.request.url}`;
    byKey.set(key, [...(byKey.get(key) ?? []), call]);
  }
  const served = new Map<string, number>();
  return (method, url) => {
    const key = `${method.toUpperCase()} ${recording.scrubbed ? scrubUrl(url) : url}`;
    const calls = byKey.get(key);
    if (!calls) throw new Error(`${label} has no recorded answer for ${named?.(method, url) ?? key}. ${advice}`);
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
/** {@link REDACTED} as markup writes it, so a scrubbed XML body still parses. */
const REDACTED_MARKUP = '&lt;redacted&gt;';
/** {@link REDACTED} as a URL writes it, so a `Link` header's address still ends at its own `>`. */
const REDACTED_URL = '%3Credacted%3E';
/** A value the scrub already replaced, in any spelling it is written in. */
const IS_REDACTED = /^(?:<|&lt;|%3C)redacted(?:>|&gt;|%3E)$/i;
/** What stands in for an e-mail address the scrub removed. */
export const REDACTED_EMAIL = 'redacted@example.invalid';

/** A header, query parameter or body field whose name says it carries a credential. */
const SENSITIVE_NAME = /auth|token|secret|password|passwd|pwd|cookie|session|signature|api[-_]?key|^key$|credential/i;
// The lookbehind keeps it linear: a long run of these characters with no `@` is tried once, not from each of them.
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export interface ScrubOptions {
  /** Values to remove wherever they appear: the connection's credential fields, say. */
  secrets?: readonly string[];
}

function scrubText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 0) out = out.split(secret).join(REDACTED);
  return out.replace(EMAIL, REDACTED_EMAIL);
}

function scrubJson(value: unknown, rules: ScrubRules): unknown {
  if (typeof value === 'string') return rules.text(value);
  if (Array.isArray(value)) return value.map((v) => scrubJson(v, rules));
  if (value !== null && typeof value === 'object') {
    const fields = value as Record<string, unknown>;
    // `{ "name": "api_key", "value": "…" }`: the field's name is beside it.
    const named = [fields['name'], fields['key']].find((n): n is string => typeof n === 'string' && rules.pairs === true && !/\s/.test(n) && rules.sensitive(n));
    return Object.fromEntries(
      Object.entries(fields).map(([k, v]) => {
        const name = k === 'value' && named !== undefined ? named : k;
        if (!rules.sensitive(name) || v === null) return [k, scrubJson(v, rules)];
        rules.removed?.(name, v);
        return [k, REDACTED];
      }),
    );
  }
  return value;
}

/** What one kind of recording removes: a value by its field's name, and anything in a string that stays. */
interface ScrubRules {
  sensitive(name: string): boolean;
  text(text: string): string;
  /** Whether a name and its value side by side in an object (`{ name, value }`) are read as a field. */
  pairs?: boolean;
  /** Told each value removed for its name. */
  removed?(name: string, value: unknown): void;
}

/** The rules of an HTTP exchange, whose headers are text but never markup, though `Link: <https://…>` opens like it. */
interface WireRules extends ScrubRules {
  header(name: string, text: string): string;
}

/** What a provider's HTTP calls also name a credential, beside {@link SENSITIVE_NAME}. */
const WIRE_NAME =
  /pass(?:phrase|code)|assertion|(?:^|[-_.])(?:sig|hmac|jwt|bearer)$|(?:consumer|access|private|subscription|signing|encryption|shared|master|functions?)[-_]?key/i;
/** A position in a list, not a credential, though its name says token: a replay follows the link that carries it. */
const PAGE_TOKEN = /(?:skip|delta|page|next|prev|previous|continuation|sync)[-_]?token$/i;
const sensitiveOnWire = (name: string): boolean => SENSITIVE_NAME.test(name) || WIRE_NAME.test(name);

/**
 * Credentials that can be told by their own shape, wherever they stand: a provider's token prefix, a JSON
 * Web Token, a private key, an address that is itself the secret. Each is linear in the text it reads.
 */
const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[^-]*(?:-(?!----)[^-]*)*(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----)?/g,
  /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g,
  /(?<=\bBearer\s)[\w.~+/=-]{16,}/gi,
  /(?<![A-Za-z0-9])(?:(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{35}|ya29\.[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{50,}|npm_[A-Za-z0-9]{36}|xox[abposr]-[A-Za-z0-9-]{10,}|sk-[\w-]{20,}|[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[\w+/=]{16,}|shp(?:at|ca|pa|ss)_[0-9a-f]{32}|c[ks]_[0-9a-f]{40})/g,
  // A webhook's path, and the private address of a Google calendar.
  /(?<=hooks\.slack\.com\/(?:services|workflows|triggers)\/|discord(?:app)?\.com\/api\/webhooks\/|\.webhook\.office\.com\/webhookb2\/)[\w/@-]{20,}/g,
  /(?<=\/private-)[0-9a-f]{16,}/g,
];
/** `?name=value` and `&name=value` wherever a string holds one: a link in an answer, a `Location` header. */
const QUERY_PAIR = /([?&;])([^=&?;\s"'<>\\]{1,64})=([^&;\s"'<>\\#]+)/g;
const URL_USER = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/?#@"'<>]+@/gi;
const XML_ELEMENT = /<([\w:.-]{1,64})((?:\s[^<>]*)?)>([^<]+)(?=<)/g;
/** An element whose text holds a CDATA section, up to where the section opens. */
const CDATA_ELEMENT = /<([\w:.-]{1,64})(?:\s[^<>]*)?>[^<]*<!\[CDATA\[/g;
const ATTRIBUTE = /(?<![\w:.-])([\w:.-]{1,64})=(["'])([^"'<>]+)\2/g;

const ENTITIES: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };
const markupDecoded = (text: string): string => text.replace(/&(?:lt|gt|quot|apos|amp);/g, (entity) => ENTITIES[entity]!);

/** A link in an answer, and an address relative to the host that gave it. */
const LINK = /https?:\/\/[^\s"'<>]+/gi;
/** `/token/<value>` in a URL's path: the segment after one that names a credential. */
const PATH_VALUE = /(\/(token|secret|password|api[-_]?key)\/)([^/]+)/gi;

/** The path of a URL or a link without the credential a segment of it names; its host, query and the rest stand. */
function scrubPath(path: string, removed: ScrubRules['removed']): string {
  return path.replace(PATH_VALUE, (_whole, kept: string, name: string, value: string) => {
    removed?.(name, formDecoded(value.replaceAll('+', '%2B')));
    return `${kept}${REDACTED}`;
  });
}

function scrubLinkPath(link: string, removed: ScrubRules['removed']): string {
  const at = /^https?:\/\/[^/?#]*/i.exec(link)?.[0].length ?? 0;
  const end = link.slice(at).search(/[?#]/);
  const to = end < 0 ? link.length : at + end;
  return link.slice(0, at) + scrubPath(link.slice(at, to), removed) + link.slice(to);
}

/** Every element `named` takes, without what its CDATA section held. Read once from start to end. */
function scrubCdata(text: string, named: (name: string) => boolean, removed: ScrubRules['removed']): string {
  let out = '';
  let from = 0;
  CDATA_ELEMENT.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = CDATA_ELEMENT.exec(text)); ) {
    if (!named(m[1]!)) continue;
    const opened = m.index + m[0].length;
    const close = text.indexOf(']]>', opened);
    const end = close < 0 ? text.length : close;
    removed?.(m[1]!, text.slice(opened, end).trim());
    out += text.slice(from, m.index + m[0].indexOf('>') + 1) + REDACTED;
    from = close < 0 ? text.length : close + 3;
    CDATA_ELEMENT.lastIndex = from;
  }
  return out + text.slice(from);
}

/** The rules of a connector's recording. `secrets` are the values to remove wherever they stand, longest first. */
function wireRules(secrets: readonly string[], removed?: ScrubRules['removed']): WireRules {
  const inQuery = (whole: string, separator: string, name: string, value: string): string => {
    const plain = formDecoded(name);
    if (!sensitiveOnWire(plain) || PAGE_TOKEN.test(plain)) return whole;
    removed?.(plain, formDecoded(value));
    return `${separator}${name}=${REDACTED}`;
  };
  // `Key` in markup is a file's name in a storage listing, or a setting's.
  const inMarkup = (name: string): boolean => sensitiveOnWire(name) && !PAGE_TOKEN.test(name) && !/^key$/i.test(name);
  const element = (whole: string, name: string, value: string, kept: string): string => {
    if (!inMarkup(name)) return whole;
    removed?.(name, markupDecoded(value));
    return kept;
  };
  const scrubbed = (text: string): string => {
    let out = text.replace(URL_USER, '$1');
    for (const shape of CREDENTIAL_SHAPES) out = out.replace(shape, REDACTED);
    out = /^\/[^\s]*$/.test(out) ? scrubLinkPath(out, removed) : out.replace(LINK, (link) => scrubLinkPath(link, removed));
    out = scrubCdata(out.replace(QUERY_PAIR, inQuery), inMarkup, removed)
      .replace(XML_ELEMENT, (whole, name: string, attributes: string, value: string) => element(whole, name, value, `<${name}${attributes}>${REDACTED}`))
      .replace(ATTRIBUTE, (whole, name: string, quote: string, value: string) => element(whole, name, value, `${name}=${quote}${REDACTED}${quote}`));
    return scrubText(out, secrets);
  };
  return {
    sensitive: sensitiveOnWire,
    pairs: true,
    ...(removed && { removed }),
    header: (name, text) => (/^link$/i.test(name) ? scrubbed(text).replaceAll(REDACTED, REDACTED_URL) : scrubbed(text)),
    text: (text) => {
      const out = scrubbed(text);
      return /^\s*<[?!A-Za-z]/.test(text) && !text.trimStart().startsWith(REDACTED) ? out.replaceAll(REDACTED, REDACTED_MARKUP) : out;
    },
  };
}

function scrubUrlWith(url: string, rules: ScrubRules): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return rules.text(url);
  }
  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';
  parsed.pathname = scrubPath(parsed.pathname, rules.removed);
  for (const key of [...parsed.searchParams.keys()]) {
    if (!rules.sensitive(key)) continue;
    rules.removed?.(key, parsed.searchParams.get(key));
    parsed.searchParams.set(key, REDACTED);
  }
  const clean = rules.text(parsed.toString());
  // As a URL writes it, so scrubbing it again changes nothing.
  return URL.canParse(clean) ? new URL(clean).toString() : clean;
}

/**
 * A URL as a scrubbed recording keys it: no user info, and whatever in it carries a credential redacted,
 * a query parameter by its name first. A replay keys a live request the same way, so it still finds the
 * call a scrubbed recording kept. A secret only `scrubRecording` was told of is not among what a live
 * request loses, so a call with one in its URL finds no answer.
 */
export function scrubUrl(url: string, secrets: readonly string[] = []): string {
  return scrubUrlWith(url, wireRules(secrets));
}

function scrubHeaders(h: Record<string, string>, rules: WireRules): Record<string, string> {
  return Object.fromEntries(
    Object.entries(h).map(([k, v]) => {
      if (!rules.sensitive(k)) return [k, rules.header(k, v)];
      rules.removed?.(k, v);
      return [k, REDACTED];
    }),
  );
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
function scrubForm(text: string, rules: ScrubRules): string {
  return text
    .split('&')
    .map((pair) => {
      const at = pair.indexOf('=');
      if (at < 0) return rules.text(pair);
      const name = pair.slice(0, at);
      const value = formDecoded(pair.slice(at + 1));
      const plainName = formDecoded(name);
      // An OAuth exchange posts its one-time code as `code`.
      if (rules.sensitive(plainName) || plainName === 'code') {
        rules.removed?.(plainName, value);
        return `${name}=${REDACTED}`;
      }
      const clean = rules.text(value);
      return `${rules.text(name)}=${clean === value ? pair.slice(at + 1) : encodeURIComponent(clean)}`;
    })
    .join('&');
}

function scrubBody(body: RecordedBody, rules: ScrubRules): RecordedBody {
  if (body === null) return null;
  // Bytes are a file the provider holds: the scrub cannot read it, so it does not keep it.
  if (body.encoding === 'base64') return { encoding: 'base64', data: '' };
  try {
    return { encoding: 'utf8', data: JSON.stringify(scrubJson(JSON.parse(body.data), rules)) };
  } catch {
    // A form has no white space: it writes one as `+` or `%20`.
    const form = /^[^\s<>=]+=[^\s<>]*$/.test(body.data.replaceAll(REDACTED, ''));
    return { encoding: 'utf8', data: form ? scrubForm(body.data, rules) : rules.text(body.data) };
  }
}

/**
 * A JSON value scrubbed as a recording's JSON body is: a field whose name says it carries a credential
 * redacted, every e-mail address and every string in `secrets` replaced, and no more. The peer recordings of D-83
 * (`peer-recording.ts`) scrub an operation's result with it; an input, which is matched, takes
 * {@link digestScrubJsonValue} instead.
 */
export function scrubJsonValue(value: unknown, options: ScrubOptions = {}): unknown {
  const secrets = [...(options.secrets ?? [])].sort((a, b) => b.length - a.length);
  return scrubJson(value, { sensitive: (name) => SENSITIVE_NAME.test(name), text: (text) => scrubText(text, secrets) });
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

/** Every spelling a secret may be recorded in, longest first: as it is, and as a URL, a form and markup write it. */
function spellingsOf(secrets: readonly string[]): string[] {
  const all = secrets.flatMap((secret) => [secret, encodeURIComponent(secret), new URLSearchParams([['', secret]]).toString().slice(1), secret.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')]);
  return [...new Set(all)].sort((a, b) => b.length - a.length);
}

/** A removed value under one of these names is no credential: a record's bare `key`, and who wrote or may do something. */
const NO_CREDENTIAL = /^key$|author(?!i[sz])|authority/i;
/** Nor is one under a name for something about the credential (`token_type`, `secret_id`), but a session's id is the session. */
const ABOUT_IT = /(?:(?<!sess(?:ion)?[-_]?)id|at|type|url|uri|endpoint|expir\w*)$/i;
/** The most values {@link scrubRecording} takes up as secrets from the recording itself. */
const LEARNED_MAX = 200;

const COOKIE_ATTRIBUTE = /^(?:domain|path|expires|max-age|samesite|priority|version)$/i;

/** The cookies' own values in a `Cookie` or `Set-Cookie`: never a name, nor an attribute, whose domain and path are the URL's own. */
function cookieValues(value: string): string[] {
  if (!value.includes('=')) return [value];
  return value.split(/[;,]/).flatMap((pair) => {
    const at = pair.indexOf('=');
    return at < 0 || COOKIE_ATTRIBUTE.test(pair.slice(0, at).trim()) ? [] : [pair.slice(at + 1).trim().replaceAll('"', '')];
  });
}

/**
 * The credentials in a removed value: what is long and is no date, address or e-mail. The value itself,
 * alone or behind its scheme (`Bearer …`), needs no more, as its name says what it is; a piece of a
 * longer one (`Digest realm="…", nonce="…"`) also holds a digit, or it would be any long word.
 */
function credentialsIn(name: string, value: unknown): string[] {
  if (typeof value !== 'string' || !sensitiveOnWire(name) || NO_CREDENTIAL.test(name) || ABOUT_IT.test(name) || PAGE_TOKEN.test(name)) return [];
  const parts = /cookie/i.test(name)
    ? cookieValues(value)
    : [value, value.replace(/^[\w-]{1,32}\s+/, ''), ...value.split(/[\s;,="']+/).filter((piece) => /\d/.test(piece))];
  return parts.filter(
    (part) => part.length >= 16 && part.length <= 4096 && !IS_REDACTED.test(part) && !/[\s@<>]|:\/\/|^\d{4}-\d\d-\d\d/.test(part),
  );
}

function scrubCall(call: RecordedCall, rules: WireRules): RecordedCall {
  return {
    request: {
      method: call.request.method,
      url: scrubUrlWith(call.request.url, rules),
      headers: scrubHeaders(call.request.headers, rules),
      body: scrubBody(call.request.body, rules),
    },
    response: {
      status: call.response.status,
      headers: scrubHeaders(call.response.headers, rules),
      body: scrubBody(call.response.body, rules),
    },
  };
}

/** A copy of `recording` fit to leave the data directory, marked `scrubbed`. See the module note for its limits. */
export function scrubRecording(recording: ConnectorRecording, options: ScrubOptions = {}): ConnectorRecording {
  const given = options.secrets ?? [];
  // Once to learn which values are credentials, then to remove them where no name says so: a token one answer
  // hands out may be in the next call's path, or repeated in an answer.
  const learned = new Set<string>();
  const hosts = recording.calls.map((call) => (URL.canParse(call.request.url) ? new URL(call.request.url).host : ''));
  const learning = wireRules(spellingsOf(given), (name, value) => {
    for (const credential of credentialsIn(name, value)) {
      // A replay finds a call by its URL, so nothing that is part of a called host is taken for a credential.
      if (learned.size < LEARNED_MAX && !hosts.some((host) => host.includes(credential.toLowerCase()))) learned.add(credential);
    }
  });
  for (const call of recording.calls) scrubCall(call, learning);
  const rules = wireRules(spellingsOf([...given, ...learned]));
  return { version: 1, scrubbed: true, calls: recording.calls.map((call) => scrubCall(call, rules)) };
}
