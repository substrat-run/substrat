import { connectionId } from '@substrat-run/contracts';

/** One word of letters and underscores: how a provider's error type or code, and an error class's name, are written. */
const WORD = /^[A-Za-z_]{1,64}$/;
const word = (value: unknown): string | null => (typeof value === 'string' && WORD.test(value) ? value : null);

/**
 * What a relay's failure line says of the error it caught: its status, type and code. The message is
 * free text the provider wrote, so it stays out. A type or code that is not one word is left out too,
 * and an error that carries no type (the network's, an answered call's) is named by its class.
 */
export function failureFacts(err: unknown): { status: number | null; type: string; code: string | null } {
  const e = (typeof err === 'object' && err !== null ? err : {}) as { status?: unknown; type?: unknown; code?: unknown; name?: unknown };
  return {
    status: typeof e.status === 'number' ? e.status : null,
    type: word(e.type) ?? word(e.name) ?? 'Error',
    code: word(e.code),
  };
}

/**
 * {@link failureFacts} for a route a provider calls, with the connection its URL names. Anyone can call the
 * URL, so what is not a connection id is `null`; the URL itself is never logged, since a callback's holds its token.
 */
export function calledFailureFacts(named: string | undefined, err: unknown) {
  return { connectionId: connectionId.safeParse(named).data ?? null, ...failureFacts(err) };
}
