import type { SessionUser } from '@substrat-run/oidc-rp';

/**
 * The CLI's sign-in as a caller of the dashboard's reads: the Substrat pane in Claude and
 * `substrat dashboard` read the same team routes the dashboard's pages do, as the same person.
 *
 * ## What the token is, and who can read it
 *
 * `substrat login` holds the control plane's own session token (`cli-auth.ts` there): the same
 * signed session its cookie carries, under the control plane's signing key. The dashboard signs
 * its sessions with a key of its own, so it cannot verify that token, and must not try to: a
 * shared key would make every control-plane session a dashboard session too. It asks the one
 * party that can, over the service binding it already holds: `GET /api/auth/whoami`, which
 * answers the token's login (`user.id`, the issuer's subject) or nobody. Both sign in through the
 * same issuer, so that subject is the one the dashboard's own session carries, and the team, the
 * person in it and every gate resolve from it exactly as for the cookie.
 *
 * ## What it may do
 *
 * Read. `teamContext` refuses a bearer on anything but `GET`, so a leaked CLI token adds no write
 * to what it could already do at the control plane, and every write keeps the browser session and
 * its checks. A read gives the person what their own dashboard page shows them, through the same
 * membership resolution and the same `assertMay` gates.
 *
 * ## The cost
 *
 * One control-plane call per token per `BEARER_TTL_MS`: the answer is remembered in the isolate,
 * keyed by the token's SHA-256 (never the token), so the pane's reads each minute cost one. A
 * refused token is remembered for a shorter time, so a mistyped one cannot hammer the plane and a
 * fresh login is not held off for long.
 */

/** How long a token's login is remembered: the pane reads about once a minute. */
export const BEARER_TTL_MS = 60_000;
/** How long a refused token is remembered. */
export const REFUSED_TTL_MS = 10_000;
/** The most tokens remembered at once; past it the memo starts over. */
const MEMO_MAX = 1_000;

export interface BearerMemo {
  readonly entries: Map<string, { user: SessionUser | null; until: number }>;
}

export const newBearerMemo = (): BearerMemo => ({ entries: new Map() });

/**
 * Asks the control plane whose a token is: `GET /api/auth/whoami` with it as the bearer, over the
 * service binding. `worker.ts` makes the call (host code); this module only reads the answer.
 */
export type AskWhoami = (token: string) => Promise<Response>;

/** Ask only for the login. Older planes also send tenants, which bearerUser ignores. */
export const WHOAMI_URL = 'https://control-plane/api/auth/whoami?identityOnly=1';

/** The token an `Authorization: Bearer <token>` header carries, or undefined for anything else. */
export function bearerToken(header: string | undefined | null): string | undefined {
  if (!header) return undefined;
  const m = /^bearer\s+(\S+)\s*$/i.exec(header);
  return m?.[1];
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The login a CLI token belongs to, as the control plane answers it, or null: no token, no
 * binding, a token the plane does not accept, or an answer it could not give. A plane that
 * cannot be reached is not remembered, so the next request asks again.
 */
export async function bearerUser(
  ask: AskWhoami | undefined,
  header: string | undefined | null,
  memo: BearerMemo,
  now: number,
): Promise<SessionUser | null> {
  const token = bearerToken(header);
  if (!token || !ask) return null;
  const key = await sha256(token);
  const hit = memo.entries.get(key);
  if (hit && hit.until > now) return hit.user;

  let res: Response;
  try {
    res = await ask(token);
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { user?: { id?: unknown; email?: unknown } | null } | null;
  const id = body?.user?.id;
  const user: SessionUser | null =
    typeof id === 'string' && id !== ''
      ? { id, ...(typeof body!.user!.email === 'string' ? { email: body!.user!.email } : {}) }
      : null;
  if (memo.entries.size >= MEMO_MAX) memo.entries.clear();
  memo.entries.set(key, { user, until: now + (user ? BEARER_TTL_MS : REFUSED_TTL_MS) });
  return user;
}

/** Whether a request with a bearer, and no session, may be answered: reads only. */
export const bearerMayCall = (method: string): boolean => method === 'GET' || method === 'HEAD';
