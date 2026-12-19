/**
 * Console staff auth. Sign-in is an OIDC redirect to the control plane's relying
 * party; the session is a same-origin cookie the control plane sets, so
 * `credentials: 'include'` carries it. `getSession` asks the control plane for the
 * current staff email; sign-in and sign-out are full-page redirects — the OIDC
 * round-trip needs a real navigation, not a fetch.
 */
export interface StaffSession {
  email: string;
}

export async function getSession(): Promise<StaffSession | null> {
  const res = await fetch('/api/auth/session', { credentials: 'include' });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { user?: { email?: string } | null } | null;
  return data?.user?.email ? { email: data.user.email } : null;
}

/**
 * Redirect into the OIDC login flow; the browser comes back to the console signed in.
 * Opening the console as `/?idp=alt` signs in through the alternate issuer instead of the
 * default one (the server accepts that one value and ignores any other).
 */
export function signIn(opts: { returnTo?: string; prompt?: 'select_account' } = {}): void {
  const p = new URLSearchParams();
  if (opts.returnTo) p.set('returnTo', opts.returnTo);
  if (opts.prompt) p.set('prompt', opts.prompt);
  if (new URLSearchParams(window.location.search).get('idp') === 'alt') p.set('idp', 'alt');
  const qs = p.toString();
  window.location.href = `/api/auth/login${qs ? `?${qs}` : ''}`;
}

/** The page a signed-out visit was for, as sign-in's `returnTo`; nothing for the console's root. */
export function returnHere(where: Pick<Location, 'pathname' | 'search'> = window.location): { returnTo?: string } {
  const here = `${where.pathname}${where.search}`;
  return here !== '/' ? { returnTo: here } : {};
}

/**
 * Did somebody sign out here in the last few minutes? The server's logout route leaves this
 * cookie (`SIGNED_OUT_COOKIE` in `@substrat-run/oidc-rp`, readable on purpose), and the next
 * completed sign-in clears it. Such a visit gets the signed-out page: redirecting by itself
 * would sign the same person straight back in.
 */
export function justSignedOut(cookies: string = document.cookie): boolean {
  return cookies.split('; ').some((c) => c.startsWith('sb_signed_out='));
}

/** Drop the session and return to the console. Always federated: without it the IdP keeps its
 * session, and the next person at this browser is this one in every app that uses it. */
export function signOut(): void {
  window.location.href = '/api/auth/logout?federated';
}
