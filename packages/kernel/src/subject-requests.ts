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
 * The HTML part is never shown. The sender's display name and the stored error go through the same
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

/** Where a URL ends: whitespace, or a character that closes it in text or markup. */
const endsUrl = (c: number): boolean =>
  c <= 32 || c === 34 /* " */ || c === 39 /* ' */ || c === 60 /* < */ || c === 62 /* > */ || c === 96; /* ` */

/** Punctuation a sentence puts after a URL, given back to the text. */
const TRAILING = '.,;:!?)]}';

/** Whether `s` has `prefix` at `at`, in any letter case. */
function startsWithCi(s: string, at: number, prefix: string): boolean {
  if (at + prefix.length > s.length) return false;
  for (let k = 0; k < prefix.length; k++) {
    const a = s.charCodeAt(at + k);
    const lower = a >= 65 && a <= 90 ? a + 32 : a;
    if (lower !== prefix.charCodeAt(k)) return false;
  }
  return true;
}

const schemeAt = (s: string, at: number): boolean => startsWithCi(s, at, 'https://') || startsWithCi(s, at, 'http://');

/** A host name: dot-separated non-empty labels, the last one letters, at least two. */
function looksLikeHost(token: string): boolean {
  const labels = token.split('.');
  if (labels.length < 2 || labels.some((l) => l.length === 0)) return false;
  return /^[A-Za-z]{2,}$/.test(labels[labels.length - 1]!);
}

/** The end of a URL begun at `from`, its trailing sentence punctuation left out. */
function urlEnd(s: string, from: number): number {
  let j = from;
  while (j < s.length && !endsUrl(s.charCodeAt(j))) j++;
  while (j > from && TRAILING.includes(s[j - 1]!)) j--;
  return j;
}

/**
 * `text` with every web address replaced by `[link withheld]`: one with a scheme (`http`, `https`, in any
 * letter case), and one written without a scheme when a path or a query follows its host
 * (`www.example.test/x?t=1`). One pass over the text, each character looked at a bounded number of
 * times, and no backtracking pattern (the only pattern checks one host label), so the time is linear
 * in what is stored.
 *
 * The second guard, never the rule: a mail that carries a sign-in link or code is withheld whole by the
 * mark its sender set, and a bare code with no address in an unmarked mail is the controller's to judge
 * (the entry's `review`).
 */
export function withholdLinks(text: string): string {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (schemeAt(text, i)) {
      const end = urlEnd(text, i);
      if (end > i) {
        out += LINK_WITHHELD;
        i = end;
        continue;
      }
    }
    if (isHostChar(text.charCodeAt(i))) {
      // A run of host characters, stopping where a scheme begins so it is not swallowed as a host.
      let j = i;
      while (j < n && isHostChar(text.charCodeAt(j)) && !(j > i && schemeAt(text, j))) j++;
      const next = j < n ? text[j] : '';
      if ((next === '/' || next === '?') && looksLikeHost(text.slice(i, j))) {
        out += LINK_WITHHELD;
        i = urlEnd(text, j);
        continue;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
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

/**
 * The entry for a row of one of the two kinds, or null when it is not about the subject. A payload that
 * parses names its subject in `subjectId`; one that does not is the subject's when its text holds their
 * id, which is how erasure finds a row, and is then said to be held and unreadable.
 */
function requestOf(row: RequestRow, subjectId: string): SubjectStoredRequest | null {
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
  const envelope = {
    ...(text(payload['to']) !== undefined ? { to: text(payload['to'])! } : {}),
    ...(text(payload['from']) !== undefined ? { from: text(payload['from'])! } : {}),
    ...(text(payload['fromName']) !== undefined ? { fromName: withholdLinks(text(payload['fromName'])!) } : {}),
    review: 'message' as const,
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
