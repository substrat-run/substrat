/**
 * The page a sign-in ends on when it binds nobody here: the issuer signed a person in, and they
 * hold no seat in this scope. The door serves it from the login callback (`workerDoor`'s
 * `noAccessPage`), so an app's own pages never have to tell this case apart — a static page that
 * only offers "sign in" would otherwise send them back to the issuer, whose own session signs them
 * straight in again.
 *
 * What it says is the caller's own name and address, that this account has no access here, and
 * what they can do. For an unclaimed owner seat it says only what `/api/me` already tells anyone
 * signed out (`needs-setup`, `ownerAddressReserved`): that the seat is reserved for the address the
 * app was installed with, or that its owner claims it from the dashboard. The reserved address is
 * never shown. Plain HTML with no script and no external resource.
 */

/** Who is signed in, and what the owner seat says to anyone. */
export interface NoAccessPageInput {
  display: string;
  email?: string;
  /**
   * `reserved`: the unclaimed seat waits for one verified address; `open`: a first sign-in still
   * claims it, with an address the issuer verified; `unclaimed`: only a claim link seats it.
   */
  seat?: 'reserved' | 'open' | 'unclaimed';
  /** The page the sign-in began on, already a same-origin path. */
  returnTo: string;
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** The page, as a response: 403, `no-store`, a CSP that loads nothing. `cookies` are the callback's own. */
export function noAccessPage(input: NoAccessPageInput, cookies: readonly string[]): Response {
  const back = encodeURIComponent(input.returnTo);
  const who =
    input.email && input.email !== input.display
      ? `<strong>${escape(input.display)}</strong> (${escape(input.email)})`
      : `<strong>${escape(input.display)}</strong>`;
  const advice =
    input.seat === 'reserved'
      ? 'This app’s owner seat is reserved for the address this app was installed with. Sign in with the account that has that address.'
      : input.seat === 'open'
        ? 'This app has no owner yet, and a first sign-in claims it only with an address the sign-in service has verified. Verify this address there, or sign in with an account whose address is verified.'
        : input.seat === 'unclaimed'
        ? 'This app has no owner yet. Its owner claims it by opening it from the dashboard.'
        : 'Ask the app’s owner to invite this address, or use another account.';
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>No access with this account</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 0 16px; }
  main { max-width: 440px; line-height: 1.5; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 20px; }
  .actions a { padding: 8px 14px; border-radius: 6px; border: 1px solid #8886; color: inherit; text-decoration: none; }
  .actions a.primary { background: #3b6cf6; border-color: #3b6cf6; color: #fff; }
</style>
</head>
<body>
<main>
  <h1>No access with this account</h1>
  <p>You are signed in as ${who}.</p>
  <p>This account has no access to this app. ${advice}</p>
  <div class="actions">
    <a class="primary" href="/api/auth/login?prompt=select_account&amp;returnTo=${back}">Use another account</a>
    <a href="/api/auth/logout?federated&amp;returnTo=${back}">Sign out</a>
  </div>
</main>
</body>
</html>
`;
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(body, { status: 403, headers });
}
