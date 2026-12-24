import { ASSISTANT_STREAM_VERSION, assistantStreamBody, type AssistantStreamBody } from './assistant-stream.js';

// One answered question on the assistant's stream protocol (docs/rfc/assistant.md §5.1, #2283),
// for every host that answers one by reading its own API: what may reach a model, what the host
// sends back, and the words a client draws a read with. The dashboard's Ask and the console's are
// two hosts over different reads, and this is the part they must not disagree about: a redaction
// rule that drifts in one copy is a secret reaching a model.
//
// **Experimental**, for `assistant-stream.ts`'s reason: published only at the subpath
// `@substrat-run/contracts/assistant-turn`.
//
// Pure, so the rules a reviewer trusts are assertable without a worker or a model:
//
// - **What reaches the model is shaped** (`shapeForModel`): free text is redacted (secrets, and
//   contact details inside log lines and error messages), then the whole is fitted under the
//   protocol's tool-output bound (`fitToolOutput`), cutting the largest list first and saying so.
// - **Every event is parsed** with the protocol's strict schema before it leaves, so a bound the
//   protocol sets (a tool output's size, a delta's length) is a refusal here, not a surprise in
//   the client.

/** The most turns a request may carry, user and assistant together. Older turns are the browser's to drop. */
export const ASK_TURNS_MAX = 12;
/** The longest single turn, in characters. */
export const ASK_TURN_MAX = 4_000;

/** One turn as the request carries it. */
export interface AskMessage {
  role: 'user' | 'assistant';
  text: string;
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/** The longest sample sent, after redaction. Error messages past this are rarely more informative. */
export const SAMPLE_MAX = 240;

/**
 * Rules, applied in order. Each names what it removes, so the marker left in the text tells
 * the model (and a reviewer reading the prompt) that something was there.
 *
 * Ordered most specific first: a PEM block before a bare base64 run, a URL's credentials
 * before an email address (`user:pass@host` would otherwise read as an address).
 */
const RULES: ReadonlyArray<readonly [RegExp, string | ((match: string) => string)]> = [
  // A PEM block, whole: private keys, certificates.
  [/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[key]'],
  // #3281: a PEM block cut off before its END line (a key pasted in part, a message truncated
  // upstream). Two parts, so a blank line means one thing in each:
  // - the header part: blank lines and RFC 1421 header lines (`Proc-Type: …`, `DEK-Info: …`),
  //   however many, since a blank line before the body belongs to the block;
  // - the body: base64, spaces and line breaks — real or JSON-escaped, LF or CRLF (`\n`, `\r\n`) —
  //   up to a blank line, again of either kind —
  //   which after the body is a paragraph that survives.
  // Each part's alternatives start on disjoint characters and the body can match empty, so the
  // match never backtracks out of a part: linear whatever follows. A base64 run with `/` in it
  // would otherwise reach the opaque-run rules below in pieces short enough to pass.
  [
    /-----BEGIN [A-Z ]+-----(?:[ \t]*(?:\r?\n|(?:\\r)?\\n)|[A-Za-z-]+:[^\r\n\\]*)*(?:[A-Za-z0-9+/= \t]|(?:\r?\n|(?:\\r)?\\n)(?![ \t]*(?:\r?\n|(?:\\r)?\\n)))*/g,
    '[key]',
  ],
  // Credentials in a URL: the user and password before the `@` become `[credentials]`.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[credentials]@'],
  // An Authorization header's value, whatever scheme it names.
  [/\b(authorization|proxy-authorization)\s*[:=]\s*(bearer|basic|token)?\s*[^\s,;]+/gi, '$1: [secret]'],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [secret]'],
  // A JWT: three base64url segments, the first of which decodes to a JSON header.
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[token]'],
  // Provider token prefixes: OpenAI/Anthropic sk-, GitHub gh?_, Slack xox?-, Stripe sk_/rk_, AWS key ids.
  [/\b(sk|rk|pk)[-_](live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{12,}/g, '[secret]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[secret]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[secret]'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[secret]'],
  // key=value / "key": "value" where the key says secret.
  [
    /\b([A-Za-z0-9_-]*(secret|token|password|passwd|pwd|api[-_]?key|apikey|access[-_]?key|private[-_]?key|client[-_]?secret|signature|cookie|session)[A-Za-z0-9_-]*)("?\s*[:=]\s*"?)[^\s"',;&}]+/gi,
    '$1$3[secret]',
  ],
  // Email addresses.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]'],
  // Phone numbers: a leading + or a grouped run of 8+ digits. ULIDs and ISO timestamps are
  // left alone — neither matches, and both are what a reader needs to find the occurrence.
  [/(?<![\w-])\+?\d[\d ().-]{6,}\d(?![\w-])/g, (match) => (looksLikePhone(match) ? '[phone]' : match)],
  // Long opaque runs: hex of 32+ characters, or a 32+ character run mixing upper case, lower
  // case and digits, is a hash, a key or a token. None is something the model can reason
  // about, and some are secrets. A path or an operation name is lower case and dashes, and
  // a ULID is upper case and digits alone, so neither is taken.
  [/\b[A-Fa-f0-9]{32,}\b/g, '[opaque]'],
  [/[A-Za-z0-9+_-]{32,}={0,2}/g, (match) => (/[a-z]/.test(match) && /[A-Z]/.test(match) && /\d/.test(match) ? '[opaque]' : match)],
];

/**
 * A digit run is a phone number when it has 8–15 digits and is not an ISO date or time. A
 * status code, a count, a port and a version are shorter; a timestamp has its own shape.
 */
function looksLikePhone(s: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}/.test(s) || /\d{2}:\d{2}/.test(s)) return false;
  const digits = s.replace(/\D/g, '').length;
  return digits >= 8 && digits <= 15;
}

/** Redact a whole document before paging it, preserving headings and paragraph boundaries. */
export function redactDocument(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) {
    out = typeof replacement === 'string' ? out.replace(pattern, replacement) : out.replace(pattern, replacement);
  }
  return out;
}

/** Remove what looks like a secret or a person's contact details, then bound the length. */
export function redact(text: string, max = SAMPLE_MAX): string {
  const out = redactDocument(text).replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

// ---------------------------------------------------------------------------
// A model's answer, made safe to show
// ---------------------------------------------------------------------------

/** The longest text kept. Three or four sentences fit well inside it; more is the model ignoring the brief. */
export const TEXT_MAX = 1200;

/**
 * What a model answered, made safe to file and show: headings, code and link targets dropped, list and emphasis marks stripped, whitespace
 * collapsed, bounded. Rendered as text by the page either way; this keeps the stored copy
 * the copy a person reads.
 */
export function cleanText(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    // A heading is a label, not a sentence: dropped whole, or "Summary" runs into the first line.
    .replace(/^\s*#{1,6}\s+.*$/gm, ' ')
    .replace(/^\s*([-*\u2022]|\d+\.)\s+/gm, '')
    // Asterisks and backticks are never prose here, so they go wherever they are. An underscore is
    // emphasis only when it opens and closes at a word boundary: `upstream_unavailable` and
    // `deploy_upload` are the codes and operations these paragraphs name, and stay as written.
    .replace(/[*`]+/g, '')
    .replace(/(^|[^\w])_{1,3}(?=\S)([^_]*?\S)_{1,3}(?![\w])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX - 1)}…` : flat;
}

// ---------------------------------------------------------------------------
// What a host sends: one turn's events
// ---------------------------------------------------------------------------

/** A step of a run, as the model host reports it. */
export interface AskStep {
  text: string;
  toolCalls: ReadonlyArray<{ callId: string; tool: string; input: unknown }>;
  toolResults: ReadonlyArray<{ callId: string; tool: string; output: unknown }>;
  toolErrors?: ReadonlyArray<{ callId: string; tool: string; message: string }>;
}

/** One read of a run, as the "query it ran" block says it: what it read, how much came back, how long it took. */
export interface AskRead {
  tool: string;
  /** Items the read returned; null when its answer is not a list, or it failed. */
  rows: number | null;
  ms: number;
  ok: boolean;
}

/**
 * The "query it ran" of one answer (#1749): numbered reads with their results, and the run's
 * totals. `listUsd` is the model's list price from the usage line. It is said only when it is a
 * priced amount: null (the provider reported no usage) and a bare zero are both "no figure".
 */
export interface QueryRan {
  reads: readonly AskRead[];
  elapsedMs: number;
  listUsd: string | null;
}

/** How many items a read returned: a bare list, or a page's `entries`/`items`. Null when its answer is neither. */
export function rowsOf(output: unknown): number | null {
  if (Array.isArray(output)) return output.length;
  if (output === null || typeof output !== 'object') return null;
  const { entries, items } = output as { entries?: unknown; items?: unknown };
  const list = entries ?? items;
  return Array.isArray(list) ? list.length : null;
}

const groups = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** "1.4 s" from a second up, "120 ms" below it. */
export const durationLabel = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

/** The block's one-line total: "4 steps · 1.4 s · 3,912 rows read", with the cost when there is one. */
export function queryRanTotal(q: QueryRan): string {
  const rows = q.reads.reduce((sum, r) => sum + (r.rows ?? 0), 0);
  const steps = q.reads.length;
  return [`${steps} ${steps === 1 ? 'step' : 'steps'}`, durationLabel(q.elapsedMs), `${groups(rows)} ${rows === 1 ? 'row' : 'rows'} read`, ...(q.listUsd && /[1-9]/.test(q.listUsd) ? [`$${q.listUsd} at list price`] : [])].join(' · ');
}

/** The numbered line of one read: "1. list_findings · 3 rows · 120 ms". */
export function queryRanLine(read: AskRead, n: number): string {
  const result = !read.ok ? 'failed' : read.rows === null ? 'answered' : `${groups(read.rows)} ${read.rows === 1 ? 'row' : 'rows'}`;
  return `${n}. ${read.tool} · ${result} · ${durationLabel(read.ms)}`;
}

/** The host-event kind the block travels as. */
export const QUERY_RAN_KIND = 'query-ran';

/**
 * The events of one answered turn, in protocol order: the question, the turn, each step's tool
 * calls and their outputs, the answer's text, its provenance, and the turn's end. Parsed one by
 * one with the strict schema, then numbered: the ids are this response's, since nothing records
 * the thread yet.
 */
export function answeredTurn(input: {
  question: string;
  steps: readonly AskStep[];
  text: string;
  /**
   * The text is as it is to be shown, so it is not cleaned here. For a caller that has cleaned the
   * model's part and added words of its own: cleaned together, a markup the model left open (`[x](`)
   * takes those words with it.
   */
  cleaned?: boolean;
  producedAt: string;
  model: string;
  budgetExhausted: boolean;
  /** The "query it ran": the host passes it only to the people who may see it (#1749). */
  queryRan?: QueryRan;
}): Array<AssistantStreamBody & { id: number }> {
  const events: AssistantStreamBody[] = [
    { t: 'user-message', text: input.question },
    { t: 'turn-start', v: ASSISTANT_STREAM_VERSION },
  ];
  let sources = 0;
  input.steps.forEach((step, i) => {
    if (step.toolCalls.length === 0) return;
    const name = `look-${i + 1}`;
    events.push({ t: 'step-start', step: name });
    for (const call of step.toolCalls) {
      events.push({ t: 'tool-input', callId: call.callId, tool: call.tool, input: (call.input ?? {}) as never });
      const result = step.toolResults.find((r) => r.callId === call.callId);
      if (result) {
        if (!readFailed(result.output)) sources += 1;
        events.push({ t: 'tool-output', callId: call.callId, tool: call.tool, output: result.output as never });
      } else {
        // The error is ours (a read that failed), not a provider's, and is shown to the person
        // asking, who may read what the read reads; bounded, as the protocol requires.
        // Redacted, as everything the model reads is: a read's own failure is turned into a fixed
        // sentence before it gets here (the worker's `asCaller`), so what is left is the model
        // host's (arguments that did not parse), and even that may quote a value.
        const failed = step.toolErrors?.find((x) => x.callId === call.callId);
        events.push({ t: 'tool-error', callId: call.callId, tool: call.tool, message: redact(failed?.message ?? 'the tool did not answer', 300) });
      }
    }
    events.push({ t: 'step-end', step: name });
  });
  const text = input.cleaned ? input.text : cleanText(input.text);
  events.push(
    { t: 'text-start', pid: 'answer' },
    { t: 'text-delta', pid: 'answer', delta: text },
    { t: 'text-end', pid: 'answer' },
  );
  if (input.queryRan && input.queryRan.reads.length > 0) {
    events.push({
      t: 'host-event',
      kind: QUERY_RAN_KIND,
      text: queryRanTotal(input.queryRan),
      data: { reads: input.queryRan.reads.map((r, i) => queryRanLine(r, i + 1)) },
    });
  }
  events.push(
    { t: 'data-provenance', producedAt: input.producedAt as never, model: input.model, sources },
  );
  if (input.budgetExhausted) events.push({ t: 'budget-notice', exhausted: true });
  events.push({ t: 'turn-finish', reason: 'done' });
  return number(events);
}

/** A turn that ends before the model is asked: a spent budget, or a model that could not answer. */
export function endedTurn(question: string, end: { budget: true } | { error: { code: string; message: string } }): Array<AssistantStreamBody & { id: number }> {
  const events: AssistantStreamBody[] = [
    { t: 'user-message', text: question },
    { t: 'turn-start', v: ASSISTANT_STREAM_VERSION },
  ];
  if ('budget' in end) events.push({ t: 'budget-notice', exhausted: true }, { t: 'turn-finish', reason: 'budget' });
  else events.push({ t: 'turn-error', code: end.error.code, message: end.error.message });
  return number(events);
}

function number(events: AssistantStreamBody[]): Array<AssistantStreamBody & { id: number }> {
  return events.map((e, i) => ({ ...assistantStreamBody.parse(e), id: i + 1 }));
}

// ---------------------------------------------------------------------------
// What a tool hands the model
// ---------------------------------------------------------------------------

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
/** The longest single string sent: a log line or an error message, after redaction. */
export const ASK_STRING_MAX = 600;
/** The longest identifier passed whole. Past it a value is not an id this dashboard mints. */
const IDENTIFIER_MAX = 512;
/** A field whose value the model hands back to a tool: `id`, `scopeId`, `app_scope_id`, `nextCursor`. */
const IDENTIFIER_KEY = /^(id|.+Id|.+_id|cursor|.+Cursor|.+_cursor|slug|.+Slug)$/;
/** A roster or audit field naming one person of the team: `email`, `actor`, `invitedBy`, `granted_by`. */
const PERSON_KEY = /^(email|.+Email|.+_email|actor|.+Actor|inviter|by|.+By|.+_by)$/;

/**
 * A route's answer as the model may read it. Every string is redacted (`redact`: keys, tokens,
 * URL credentials, and the email addresses and phone numbers inside free text) and bounded, with
 * two exceptions, both decided by the field's NAME rather than by what the value looks like:
 *
 * - an identifier (`IDENTIFIER_KEY`): the model passes it back to a tool, and a redacted or cut
 *   cursor (`[opaque]`, `…`) would make the next page unreachable;
 * - a roster or audit field that is exactly one email address (`PERSON_KEY`): a member's, an
 *   inviter's, an actor's, the team's own data, shown to the asker on the same pages. The same
 *   address anywhere else, an app's end user in a log record say, is redacted.
 */
export function shapeForModel(value: unknown, key?: string): unknown {
  if (typeof value === 'string') {
    if (key !== undefined && IDENTIFIER_KEY.test(key) && value.length <= IDENTIFIER_MAX) return value;
    if (key !== undefined && PERSON_KEY.test(key) && EMAIL.test(value)) return value;
    return redact(value, ASK_STRING_MAX);
  }
  // An array's elements are the field's values: `invitedBy: ['a@x']` is still named by its key.
  if (Array.isArray(value)) return value.map((v) => shapeForModel(v, key));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shapeForModel(v, k)]));
  }
  return value;
}

/** The most a tool output may weigh: under the protocol's 32 KiB, with room for the cut's own marks. */
export const ASK_TOOL_OUTPUT_MAX = 24 * 1024;

const encoder = new TextEncoder();
const bytesOf = (s: string) => encoder.encode(s).byteLength;
const sizeOf = (v: unknown) => bytesOf(JSON.stringify(v) ?? 'null');

/** The cursor fields a page carries. A cut page's cursor would skip what was cut, so it is dropped. */
const CURSOR_KEYS = ['nextCursor', 'cursor', 'next_cursor'];

/**
 * Fit an output under the bound by halving its largest list (of two or more items, at any depth)
 * until it fits, and say so with `truncated: true`, so the model can tell the reader the list may
 * be longer. A cut page's cursor is dropped rather than kept: it points past everything the page
 * held, and following it would skip the items that were cut without anyone being told. An output
 * that still does not fit (one huge record) is replaced by its first characters, bounded in BYTES
 * and cut on a whole character, marked the same way.
 */
export function fitToolOutput(value: unknown, max = ASK_TOOL_OUTPUT_MAX): unknown {
  if (sizeOf(value) <= max) return value;
  let out = structuredClone(value);
  for (let i = 0; i < 24; i++) {
    const { size, largest } = measure(out);
    if (size <= max || !largest) break;
    largest.length = Math.ceil(largest.length / 2);
  }
  if (sizeOf(out) > max) return { truncated: true, preview: previewOf(JSON.stringify(out) ?? 'null', max / 2) };
  if (out !== null && typeof out === 'object' && !Array.isArray(out)) {
    const page = { ...(out as Record<string, unknown>) };
    for (const k of CURSOR_KEYS) if (k in page) page[k] = null;
    return { ...page, truncated: true };
  }
  return { items: out, truncated: true };
}

/** The first characters of `text` whose UTF-8 encoding fits `budget` bytes, never half a character. */
function previewOf(text: string, budget: number): string {
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  // The preview is serialized again inside the output, so it is measured as it will be sent.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bytesOf(JSON.stringify(chars.slice(0, mid).join(''))) <= budget) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join('');
}

/**
 * One pass over the output: its serialized size, and the largest array in it that can still be
 * halved (two or more items), by the bytes it serializes to. Each node is measured once, bottom
 * up, so a halving costs one walk rather than a stringify per array visited.
 */
function measure(v: unknown): { size: number; largest: unknown[] | null } {
  let largest: unknown[] | null = null;
  let largestSize = -1;
  const walk = (x: unknown): number => {
    if (Array.isArray(x)) {
      let size = 2 + Math.max(0, x.length - 1);
      for (const item of x) size += walk(item === undefined ? null : item);
      if (x.length > 1 && size > largestSize) {
        largest = x;
        largestSize = size;
      }
      return size;
    }
    if (x !== null && typeof x === 'object') {
      const entries = Object.entries(x as Record<string, unknown>).filter(([, val]) => val !== undefined && typeof val !== 'function');
      let size = 2 + Math.max(0, entries.length - 1);
      for (const [k, val] of entries) size += bytesOf(JSON.stringify(k)) + 1 + walk(val);
      return size;
    }
    return bytesOf(JSON.stringify(x) ?? 'null');
  };
  const size = walk(v);
  return { size, largest };
}

// ---------------------------------------------------------------------------
// What a client says of a read, and what it sends back
// ---------------------------------------------------------------------------

/** A read's name as the reader says it: `list_team_audit` → "team audit", `finding_evidence` → "finding evidence". */
export function readName(tool: string): string {
  return tool.replace(/^(list|get)_/, '').replace(/_/g, ' ');
}

/**
 * Whether a read's answer is a refusal or a failure: the tool's whole answer is that one field,
 * never a record that happens to carry an `error` of its own (a deployment's last failure, an
 * install's status).
 */
export function readFailed(output: unknown): boolean {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return false;
  const out = output as { refused?: unknown; error?: unknown };
  const keys = Object.keys(out).filter((k) => k !== 'truncated');
  return keys.length === 1 && (typeof out.refused === 'string' || typeof out.error === 'string');
}

/**
 * What one read returned, in the reader's words: "Read members (3)", "Read team audit (20+)"
 * when the list was cut or is a page that more may follow, "Could not read findings: not part of your role" for a refusal, whose
 * words are the host's.
 */
export function lookLabel(tool: string, output: unknown, refused = 'not part of your role'): string {
  const name = readName(tool);
  // A bare list is a read's answer as much as a page is (`list_deployments` answers one).
  if (Array.isArray(output)) return `Read ${name} (${output.length})`;
  const out = (output ?? {}) as { entries?: unknown[]; items?: unknown[]; truncated?: boolean; nextCursor?: unknown; error?: unknown };
  if (readFailed(output)) return `Could not read ${name}: ${typeof out.error === 'string' ? out.error : refused}`;
  const list = out.entries ?? out.items;
  return Array.isArray(list) ? `Read ${name} (${list.length}${out.truncated || out.nextCursor ? '+' : ''})` : `Read ${name}`;
}

/** The most turns sent back with a question: the route's bound, user and assistant together. */
export const ASK_HISTORY_MAX = 12;

/** The conversation to send with a new question, the newest kept when it is too long. */
export function historyFor(history: readonly AskMessage[], question: string): AskMessage[] {
  // An odd count, so the kept window still opens on a question: question, answer, …, question.
  return [...history, { role: 'user' as const, text: question }].slice(-(ASK_HISTORY_MAX - 1));
}
