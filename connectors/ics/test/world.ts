import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialBoundFetch, type FetchLike, type ScopedConnectionContext } from '@substrat-run/kernel';
import { icsCredentialHosts } from '../src/index.js';

/** A Google-shaped secret address. The token is made up; no test calls a real feed. */
export const ADDRESS = 'https://calendar.google.com/calendar/ical/team%40example.com/private-0f1e2d3c4b5a69788796a5b4c3d2e1f0/basic.ics';
export const NOW = Date.parse('2026-12-02T09:00:00Z');

export const fixture = (name: string): string => readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8');

export interface FeedCall {
  url: string;
  headers: Record<string, string>;
}

/**
 * The calendar's server: answers the address it was given with the current body and an ETag that
 * moves with it, `304` to a matching `If-None-Match`, and `404` to anything else, as a reset
 * address does. `status` overrides the answer; `throws` makes the network fail.
 */
export function feedServer(body: string, address = ADDRESS) {
  const state = { body, version: 1, status: null as number | null, throws: null as Error | null };
  const calls: FeedCall[] = [];
  const raw: FetchLike = async (url, init) => {
    calls.push({ url, headers: { ...(init?.headers ?? {}) } });
    if (state.throws) throw state.throws;
    const etag = `"v${state.version}"`;
    const status = state.status ?? (url !== address ? 404 : init?.headers?.['if-none-match'] === etag ? 304 : 200);
    const text = status === 200 ? state.body : '';
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      json: async () => JSON.parse(text),
      arrayBuffer: async () => new ArrayBuffer(0),
      body: null,
      headers: { get: (name: string) => (name.toLowerCase() === 'etag' && status === 200 ? etag : null) },
    };
  };
  return {
    calls,
    raw,
    set(next: string) {
      state.body = next;
      state.version++;
    },
    answer(status: number | null) {
      state.status = status;
    },
    fail(err: Error | null) {
      state.throws = err;
    },
  };
}

/** `fetch`, held to where the connector declares the address may go (D-81): a call elsewhere carrying it throws. */
export const boundFetch = (raw: FetchLike, secret: Record<string, string>): FetchLike =>
  credentialBoundFetch(raw, { provider: 'ics', secret, bindings: icsCredentialHosts(secret) as never });

/** An app refusing one record over the hosted hop, as `landingRefusalSaid` reads it. */
export const appRefusal = (detail: string): Error =>
  Object.assign(new Error(`422 ${detail}`), { status: 422, body: JSON.stringify({ type: 'about:blank', title: 'Unprocessable', status: 422, detail }) });

/**
 * One bound scope: the connection's state for it, the landing door, and what it was handed.
 * `refuse` decides per landing whether the app refuses it.
 */
export function scopeWorld(fetch: FetchLike, options: { secret?: Record<string, string>; refuse?: (input: unknown) => Error | null } = {}) {
  const state = new Map<string, unknown>();
  const landed: Array<Record<string, unknown>> = [];
  const secret = options.secret ?? { url: ADDRESS };
  const ctx: ScopedConnectionContext = {
    connection: { id: '01JDV6QZ1H9F8X3K2M4N5P6R7S' as never, provider: 'ics', tenantId: '01JDV6QZ1H9F8X3K2M4N5P6R70' as never, vertical: 'todo', externalAccountRef: null, expiresAt: null },
    secret,
    fetch: boundFetch(fetch, secret),
    state: {
      get: async (key) => state.get(key),
      put: async (key, value) => {
        if (value === null) state.delete(key);
        else state.set(key, structuredClone(value));
      },
      list: async (prefix = '') => [...state].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
    scope: { tenantId: '01JDV6QZ1H9F8X3K2M4N5P6R70' as never, scopeId: '01JDV6QZ1H9F8X3K2M4N5P6R71' as never, operation: 'calendar/land', options: {} },
    land: async <O>(input: unknown): Promise<O> => {
      const refusal = options.refuse?.(input) ?? null;
      if (refusal) throw refusal;
      landed.push(input as Record<string, unknown>);
      return undefined as O;
    },
    invoke: async () => {
      throw new Error('not used');
    },
    attachments: {
      upload: async () => {
        throw new Error('not used');
      },
      open: async () => null,
    },
  };
  return { ctx, state, landed };
}
