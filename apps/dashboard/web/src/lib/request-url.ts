import { useEffect, useState } from 'react';
import { ULID, ulidTime } from './palette';

/**
 * The request slide-over's address (#1752 §7a, #1916) — one opener for every page.
 *
 * The panel is part of the URL (`req`, `reqAt`, and `reqScope` when the call belongs to a
 * scope other than the page's own), so a request can be linked to, survives a reload, and
 * Back closes it. Opening adds those keys to whatever page is showing, keeping its own; the
 * page renders the panel from them. Any component can therefore open a request — a
 * transition card in a record's timeline, deep inside a panel — without owning one.
 */

export interface RequestInUrl {
  invocationId: string;
  atMs: number;
  scopeId: string | null;
}

/** Read the open request from a query string; null unless it names a call and a usable instant. */
export function requestInUrl(search: string): RequestInUrl | null {
  const p = new URLSearchParams(search);
  const invocationId = p.get('req');
  const at = Number(p.get('reqAt'));
  // A hand-edited `reqAt` outside what a Date can hold would throw inside the panel.
  if (!invocationId || !Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) return null;
  return { invocationId, atMs: at, scopeId: p.get('reqScope') || null };
}

function push(url: URL): void {
  window.history.pushState(null, '', `${url.pathname}${url.search}${url.hash}`);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function openRequestInUrl(invocationId: string, atMs: number, scopeId?: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set('req', invocationId);
  url.searchParams.set('reqAt', String(Math.round(atMs)));
  if (scopeId) url.searchParams.set('reqScope', scopeId);
  else url.searchParams.delete('reqScope');
  push(url);
}

export function closeRequestInUrl(): void {
  const url = new URL(window.location.href);
  for (const k of ['req', 'reqAt', 'reqScope']) url.searchParams.delete(k);
  push(url);
}

/** The page's query string, kept current across navigation. */
function useSearch(): string {
  const [search, setSearch] = useState(() => window.location.search);
  useEffect(() => {
    const sync = () => setSearch(window.location.search);
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  return search;
}

/** The open request, kept current across navigation — for a page that hosts the panel. */
export function useRequestInUrl(): RequestInUrl | null {
  return requestInUrl(useSearch());
}

/**
 * A record's timeline, addressed the same way (#1921): `rec=<entityType>:<id>`, and
 * `recScope` when it lives in a scope other than the page's. What the ⌘K overlay opens for
 * a pasted record id, and what makes a record linkable from anywhere.
 */
export interface RecordInUrl {
  entityType: string;
  entityId: string;
  scopeId: string | null;
}

export function recordInUrl(search: string): RecordInUrl | null {
  const p = new URLSearchParams(search);
  const rec = p.get('rec');
  const i = rec ? rec.indexOf(':') : -1;
  // The type is before the FIRST colon: an id may hold colons, a type does not.
  if (!rec || i <= 0 || i === rec.length - 1) return null;
  return { entityType: rec.slice(0, i), entityId: rec.slice(i + 1), scopeId: p.get('recScope') || null };
}

export function openRecordInUrl(entityType: string, entityId: string, scopeId?: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set('rec', `${entityType}:${entityId}`);
  if (scopeId) url.searchParams.set('recScope', scopeId);
  else url.searchParams.delete('recScope');
  push(url);
}

export function closeRecordInUrl(): void {
  const url = new URL(window.location.href);
  for (const k of ['rec', 'recScope']) url.searchParams.delete(k);
  push(url);
}

export function useRecordInUrl(): RecordInUrl | null {
  return recordInUrl(useSearch());
}

/**
 * #3628: an open trace, addressed the same way — `trace=<32 hex>` and `traceAt=<epoch ms>`, the
 * request's time the trace is read around. Opened from a request (its "Follow its trace"), it
 * stacks over the page's own panels and Back closes it.
 */
export interface TraceInUrl {
  traceId: string;
  atMs: number;
}

export function traceInUrl(search: string): TraceInUrl | null {
  const p = new URLSearchParams(search);
  const traceId = p.get('trace');
  const at = Number(p.get('traceAt'));
  if (!traceId || !/^[0-9a-f]{32}$/.test(traceId) || !Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) return null;
  return { traceId, atMs: at };
}

export function openTraceInUrl(traceId: string, atMs: number): void {
  const url = new URL(window.location.href);
  url.searchParams.set('trace', traceId);
  url.searchParams.set('traceAt', String(Math.round(atMs)));
  push(url);
}

export function closeTraceInUrl(): void {
  const url = new URL(window.location.href);
  for (const k of ['trace', 'traceAt']) url.searchParams.delete(k);
  push(url);
}

export function useTraceInUrl(): TraceInUrl | null {
  return traceInUrl(useSearch());
}

/** The longest window the plane reads logs over; a request older than this is not findable. */
export const REQUEST_WINDOW_MS = 72 * 3_600_000;

/**
 * A request id as someone pastes it (#2192): the bare ULID from an `x-substrat-request-id`
 * header or an error's `requestId`, in any case, with whitespace or quotes around it, after
 * `req=` or `x-substrat-request-id:`, or inside a pasted dashboard URL. Null when the text
 * names no single id, so two ids pasted together open neither.
 */
export function parseRequestId(text: string): string | null {
  const t = text.trim();
  const labelled = [...t.matchAll(/(?:^|[?&#\s,{])["']?(?:req|requestId|x-substrat-request-id)["']?\s*[=:]\s*["'`]?([^&\s#"'`]+)/gi)];
  // A second labelled id is as ambiguous as a second bare one.
  if (labelled.length > 1) return null;
  const candidate = (labelled[0] ? labelled[0][1]! : t.replace(/^["'`]+|["'`,.;]+$/g, '')).toUpperCase();
  return ULID.test(candidate) && ulidTime(candidate) !== null ? candidate : null;
}

/**
 * Where to look for a request id: the instant its ULID was minted, or `outside` when that is
 * older than the log window. `outside` is "not found within the window", never a claim that
 * the request does not exist — an id's clock may be skewed, and the plane keeps no more.
 */
export function requestLookup(id: string, now: number = Date.now()): { atMs: number; outside: boolean } | null {
  const atMs = ulidTime(id);
  if (atMs === null) return null;
  return { atMs, outside: now - atMs > REQUEST_WINDOW_MS };
}
