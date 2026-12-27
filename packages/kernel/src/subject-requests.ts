/**
 * Subject access, source (d): the stored requests about the subject (`_substrat_platform_requests`), the
 * `send-email` and `connect-link-send` intents whose payload's `subjectId` is theirs. Part of
 * `readSubjectPage` (`subject-access.ts`).
 *
 * **The package never carries anything that signs someone in or acts for them**, because the person
 * assembling it is not the person it is about. So the entry is decided here, before any page leaves the
 * scope, and by what the row STORES, never by its state:
 *
 * - the tombstone an erasure wrote: `erased`;
 * - a payload that does not parse, or a kind's payload that fails its schema: `unreadable`, nothing shown;
 * - the marker a settle's clear leaves (`CLEARED_EMAIL_MARKER`): `cleared`;
 * - a mail the sender marked as carrying a link or code (`clearOnSettle` or `expiresAt`) whose row still
 *   holds it, pending, settled or failed, and after its `expiresAt` too: `withheld`;
 * - a mail that holds an HTML message and no text: `html-only`, not shown;
 * - otherwise the subject line and the text, every web address in them replaced (`withholdLinks`).
 *
 * The HTML part is never shown; what the row holds and the entry does not show is named without
 * content (`notShown`). The sender's display name and the stored error go through the same
 * replacement. A `connect-link-send` row holds only the app's own words: the platform appends the link
 * when it sends and never stores it, which the entry says.
 *
 * Stored requests are not sealed at rest in the scope, so the read opens them as stored.
 */
import {
  CONNECT_LINK_SEND_KIND,
  SEND_EMAIL_KIND,
  connectLinkSendRequest,
  sendEmailRequest,
  type SubjectRequestHeld,
  type SubjectScan,
  type SubjectStoredRequest,
} from '@substrat-run/contracts';
import { CLEARED_EMAIL_MARKER } from './email-intent.js';
import type { ScopedSql } from './scope-host.js';
import { isRedactedPayloadText } from './subject-redaction.js';

/** What a withheld web address reads as. */
export const LINK_WITHHELD = '[link withheld]';

const isHostChar = (c: number): boolean =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 /* - */ || c === 46; /* . */

/** A character a scheme name may hold (RFC 3986: a letter, then letters, digits, `+`, `-`, `.`). */
const isSchemeChar = (c: number): boolean => isHostChar(c) || c === 43; /* + */
const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/** The longest scheme name looked back over, so a long word before `://` costs a bounded look. */
const SCHEME_MAX = 32;
/** The most digits a port has. */
const PORT_MAX = 5;

/**
 * Where an address ends: whitespace, `"`, `<` or `>`, none of which an address holds unencoded. A `'` or
 * a `` ` `` is legal inside one (`?n='abc&t=…`), so it does not end it: an address runs on past it, and
 * over-withholding is the safe side.
 */
const endsUrl = (c: number): boolean => c <= 32 || c === 34 /* " */ || c === 60 /* < */ || c === 62; /* > */

/** Punctuation and closing quotes a sentence puts after an address, given back to the text from its very end. */
const TRAILING = ".,;:!?)]}'`";

/**
 * A host: dot-separated non-empty labels, the last one letters, at least two; or four numbers of at most
 * three digits (an IPv4 address); or, when a port follows it, a single label (`localhost:3000`).
 */
function looksLikeHost(token: string, withPort: boolean): boolean {
  const labels = token.split('.');
  if (labels.some((l) => l.length === 0)) return false;
  if (labels.length === 1) return withPort && /^[A-Za-z][A-Za-z0-9-]*$/.test(token);
  if (labels.length === 4 && labels.every((l) => /^[0-9]{1,3}$/.test(l))) return true;
  return /^[A-Za-z]{2,}$/.test(labels[labels.length - 1]!);
}

/** A scheme written with no `//` after its colon (`mailto:a@example.test?subject=x`), in any letter case. */
const BARE_SCHEMES = ['mailto'];

/** Whether `name` ends at `at` in `s`, in any letter case, with no scheme character before it. */
function bareSchemeBefore(s: string, at: number, name: string, from: number): boolean {
  const start = at - name.length;
  if (start < from) return false;
  for (let k = 0; k < name.length; k++) {
    const c = s.charCodeAt(start + k);
    if ((c >= 65 && c <= 90 ? c + 32 : c) !== name.charCodeAt(k)) return false;
  }
  return start === from || !isSchemeChar(s.charCodeAt(start - 1));
}

/** The end of an address begun at `from`, its trailing sentence punctuation left out. */
function urlEnd(s: string, from: number): number {
  let j = from;
  while (j < s.length && !endsUrl(s.charCodeAt(j))) j++;
  while (j > from && TRAILING.includes(s[j - 1]!)) j--;
  return j;
}

/** Whether a path, a query or a fragment begins at `at`: what makes a host with no scheme an address. */
const pathAt = (s: string, at: number): boolean => s[at] === '/' || s[at] === '?' || s[at] === '#';

/**
 * `text` with every web address replaced by `[link withheld]`:
 *
 * - one with a scheme, any scheme (`https://`, `HTTP://`, an app's own `myapp://login?t=1`): wherever
 *   `://` stands, the scheme letters before it (at most `SCHEME_MAX`) and everything after it;
 * - `mailto:` and all that follows it (`mailto:a@example.test?subject=x`);
 * - one written without a scheme when a path, a query or a fragment follows its host, with or without a
 *   port (`www.example.test/x?t=1`, `app.example.test:8443/x`, `app.example.test#token=abc`), the host
 *   also an IPv4 address (`192.0.2.10/login`) or, with a port, a single label (`localhost:3000/login`).
 *
 * An address ends at whitespace, `"`, `<` or `>`, and gives back only the punctuation and closing quotes
 * at its very end. One pass over the text: each character is looked at a bounded number of times (a
 * host run once, a scheme's letters at most `SCHEME_MAX` more, a port's digits at most `PORT_MAX`), and
 * no backtracking pattern (the only pattern checks one host label), so the time is linear in what is
 * stored.
 *
 * The second guard, never the rule: a mail that carries a sign-in link or code is withheld whole by the
 * mark its sender set, and a bare code with no address in an unmarked mail is the controller's to judge
 * (the entry's `review`).
 */
export function withholdLinks(text: string): string {
  // What is not withheld is the text itself: `plain` is where the stretch copied as it is began, and it
  // is written out only when an address ends it, so nothing already written is taken back.
  const parts: string[] = [];
  let plain = 0;
  const withhold = (from: number, to: number): void => {
    parts.push(text.slice(plain, from), LINK_WITHHELD);
    plain = to;
  };
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] === ':' && !text.startsWith('://', i)) {
      const bare = BARE_SCHEMES.find((name) => bareSchemeBefore(text, i, name, plain));
      const end = bare === undefined ? i + 1 : urlEnd(text, i + 1);
      if (bare !== undefined && end > i + 1) {
        withhold(i - bare.length, end);
        i = end;
        continue;
      }
    }
    if (text.startsWith('://', i)) {
      // The scheme's letters, at most SCHEME_MAX, in the stretch not yet withheld; it starts with a letter.
      let k = i;
      while (k > plain && i - k < SCHEME_MAX && isSchemeChar(text.charCodeAt(k - 1))) k--;
      while (k < i && !isLetter(text.charCodeAt(k))) k++;
      const end = Math.max(urlEnd(text, i), i + 3);
      withhold(k, end);
      i = end;
      continue;
    }
    if (isHostChar(text.charCodeAt(i))) {
      let j = i;
      while (j < n && isHostChar(text.charCodeAt(j))) j++;
      let after = j;
      if (text[j] === ':' && !text.startsWith('://', j)) {
        let d = j + 1;
        while (d < n && d - j - 1 < PORT_MAX && isDigit(text.charCodeAt(d))) d++;
        if (d > j + 1) after = d;
      }
      const withPort = after > j;
      // The host is judged first, so the scan to the address's end runs only when it is consumed, bar the
      // case where all it found was a sentence's punctuation ("example.test? Yes"), which is not an address.
      const end = pathAt(text, after) && looksLikeHost(text.slice(i, j), withPort) ? urlEnd(text, after) : after;
      if (end > after) {
        withhold(i, end);
        i = end;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
  parts.push(text.slice(plain));
  return parts.join('');
}

const REQUEST_KINDS = [SEND_EMAIL_KIND, CONNECT_LINK_SEND_KIND] as const;
type RequestKind = (typeof REQUEST_KINDS)[number];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

interface RequestRow {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  last_error: string | null;
  requested_at: string;
  settled_at: string | null;
  payload: string | null;
}

/** What a parsed payload holds that no entry shows, named without content. */
function heldOf(payload: Record<string, unknown>): SubjectRequestHeld[] {
  const held: SubjectRequestHeld[] = [];
  if (text(payload['html']) !== undefined) held.push('html');
  if (Array.isArray(payload['attachments']) && payload['attachments'].length > 0) held.push('attachments');
  if (payload['about'] !== undefined) held.push('about');
  if (payload['returnUrl'] !== undefined) held.push('return-address');
  if (payload['subjectRef'] !== undefined) held.push('subject-ref');
  return held;
}

/**
 * The entry for a row of one of the two kinds, or null when it is not about the subject. A payload that
 * parses names its subject in `subjectId`; one that does not is the subject's when its text holds their
 * id, which is how erasure finds a row, and is then said to be held and unreadable.
 *
 * Every entry that shows free text (an address, a display name, the message or an error) is marked
 * `review`; one that shows none is not.
 */
function requestOf(row: RequestRow, subjectId: string): SubjectStoredRequest | null {
  const entry = contentOf(row, subjectId);
  if (entry === null) return null;
  const free = entry.to ?? entry.from ?? entry.fromName ?? entry.subject ?? entry.text ?? entry.lastError;
  return free === undefined || free === null ? entry : { ...entry, review: 'message' };
}

function contentOf(row: RequestRow, subjectId: string): SubjectStoredRequest | null {
  const raw = row.payload ?? '';
  const base = {
    id: row.id,
    kind: row.kind as RequestKind,
    status: row.status,
    attempts: Number(row.attempts),
    requestedAt: row.requested_at,
    settledAt: row.settled_at,
    lastError: row.last_error === null ? null : withholdLinks(row.last_error),
  };
  if (isRedactedPayloadText(raw, subjectId)) return { ...base, content: 'erased' };
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return raw.includes(subjectId) ? { ...base, content: 'unreadable' } : null;
  }
  if (!isRecord(payload)) return raw.includes(subjectId) ? { ...base, content: 'unreadable' } : null;
  if (payload['subjectId'] !== subjectId) return null;
  const held = heldOf(payload);
  const envelope = {
    ...(text(payload['to']) !== undefined ? { to: text(payload['to'])! } : {}),
    ...(text(payload['from']) !== undefined ? { from: text(payload['from'])! } : {}),
    ...(text(payload['fromName']) !== undefined ? { fromName: withholdLinks(text(payload['fromName'])!) } : {}),
    ...(held.length ? { notShown: held } : {}),
  };
  if (payload[CLEARED_EMAIL_MARKER] !== undefined) return { ...base, ...envelope, content: 'cleared' };
  if (row.kind === SEND_EMAIL_KIND) {
    if (payload['clearOnSettle'] === true || payload['expiresAt'] !== undefined) return { ...base, ...envelope, content: 'withheld' };
    if (text(payload['text']) === undefined && text(payload['html']) !== undefined) return { ...base, ...envelope, content: 'html-only' };
    const mail = sendEmailRequest.safeParse(payload);
    if (!mail.success) return { ...base, content: 'unreadable' };
    return { ...base, ...envelope, content: 'shown', subject: withholdLinks(mail.data.subject), text: withholdLinks(mail.data.text) };
  }
  const link = connectLinkSendRequest.safeParse(payload);
  if (!link.success) return { ...base, content: 'unreadable' };
  return {
    ...base,
    ...envelope,
    content: 'shown',
    subject: withholdLinks(link.data.subject),
    text: withholdLinks(link.data.message),
    linkNotStored: true,
  };
}

/**
 * (d) The scope's stored requests walked by id on the table's primary key, at most `scanRows` rows a
 * page, whatever their kind: no index has the kind first, so every row the window passes over is read
 * and counted, and the two mail kinds are matched outside the read. The payload is read only for those
 * two kinds. The cursor is the last id read.
 */
export function readRequests(
  sql: Pick<ScopedSql, 'query'>,
  subjectId: string,
  after: string,
  budget: number,
  scanRows: number,
): { entries: SubjectStoredRequest[]; scan: SubjectScan; next: string | null } {
  const entries: SubjectStoredRequest[] = [];
  let rowsRead = 0;
  let at = after;
  let reachedAt: string | undefined;
  const stop = () => ({
    entries,
    scan: { source: 'requests' as const, rowsRead, done: false, ...(reachedAt ? { reachedAt } : {}) },
    next: requestsCursor(at),
  });
  for (;;) {
    if (budget === 0 || rowsRead >= scanRows) return stop();
    const room = scanRows - rowsRead;
    const rows = sql.query<RequestRow>(
      `SELECT id, kind, status, attempts, last_error, requested_at, settled_at,
              CASE WHEN kind IN (?, ?) THEN payload END AS payload
         FROM _substrat_platform_requests WHERE id > ? ORDER BY id LIMIT ?`,
      [...REQUEST_KINDS, at, room],
    );
    rowsRead += rows.length;
    for (const row of rows) {
      at = row.id;
      reachedAt = row.requested_at;
      if (!(REQUEST_KINDS as readonly string[]).includes(row.kind)) continue;
      const entry = requestOf(row, subjectId);
      if (entry === null) continue;
      entries.push(entry);
      budget -= 1;
      if (budget === 0 && row !== rows[rows.length - 1]) return stop();
    }
    if (rows.length < room) return { entries, scan: { source: 'requests', rowsRead, done: true }, next: null };
  }
}

/** After the request `id` (empty: before the first). Ids are the table's own, so a restore keeps them. */
export const requestsCursor = (after: string): string => `d:${after}`;
export const REQUESTS_CURSOR = /^d:([0-9A-Z]{26})?$/;
