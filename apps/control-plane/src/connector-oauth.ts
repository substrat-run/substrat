import { connectorOAuthClientKey, connectorOAuthClients, type ConnectorOAuthClient, type ConnectorOAuthClients } from '@substrat-run/contracts';
import type { ConnectorOAuthPage, ConnectorOAuthRefusal } from '@substrat-run/control-plane-api';

/**
 * #4806: the control plane's half of the consent round and token refresh it runs for an app-defined
 * connector — the switch, the registry of the apps' OAuth clients, and the pages a browser is answered
 * with. The logic is control-plane-api's `connector-oauth.ts`. Here rather than in `worker.ts` so it can
 * be tested in Node.
 */

/** `APP_CONNECTOR_OAUTH=on` serves the round and renews tokens. Set in no environment. */
export const appConnectorOAuthOn = (env: { APP_CONNECTOR_OAUTH?: string }): boolean => env.APP_CONNECTOR_OAUTH === 'on';

/**
 * The apps' OAuth clients, as the platform holds them: a JSON secret keyed `<app slug>/<provider>`, each
 * entry the client pair and the authorize and token hosts it is approved for. Registering one is the
 * approval of those hosts. A value that does not parse registers nothing, and the error names no value.
 */
export function connectorOAuthClientsOf(raw: string | undefined): ConnectorOAuthClients {
  if (!raw) return {};
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    console.error(JSON.stringify({ event: 'connector-oauth.clients-unreadable', reason: 'not JSON' }));
    return {};
  }
  const parsed = connectorOAuthClients.safeParse(json);
  if (!parsed.success) {
    console.error(JSON.stringify({ event: 'connector-oauth.clients-unreadable', reason: parsed.error.issues[0]?.path.join('.') ?? 'shape' }));
    return {};
  }
  return parsed.data;
}

/** The client of one (app, provider), or null. */
export const connectorOAuthClientIn = (clients: ConnectorOAuthClients, vertical: string, provider: string): ConnectorOAuthClient | null =>
  clients[connectorOAuthClientKey(vertical, provider)] ?? null;

const COPY: Record<ConnectorOAuthRefusal | 'connected', { title: string; body: string }> = {
  connected: { title: 'Connected', body: 'The connection is saved. You can close this tab and go back to the app.' },
  oauth_invalid: { title: 'This connect link is not valid', body: 'It is malformed or has expired. Go back to the page you started from and connect again.' },
  oauth_unpaired: { title: 'This connection was started in another browser', body: 'Nothing was connected. Go back to the app in this browser and press Connect again.' },
  oauth_unavailable: { title: 'Connecting is not available right now', body: 'Nothing was connected. Try again in a moment.' },
  oauth_refused: { title: 'This connection cannot be made here', body: 'The app asked for a connection the platform does not run for it. Contact whoever runs the app.' },
  oauth_declined: { title: 'The connection was not approved', body: 'Nothing was connected. Go back to the app and press Connect again if you meant to approve it.' },
  oauth_exchange_failed: { title: 'The connection could not be completed', body: 'The provider did not complete it. Nothing was connected. Go back to the app and press Connect again.' },
  oauth_store_failed: { title: 'The connection could not be saved', body: 'The approval went through, but nothing was saved. Go back to the app and press Connect again.' },
  oauth_other_account: { title: 'This is not the same account', body: 'Nothing was changed. The connection is renewed only with the account it already uses, and only while it is still connected. Sign in to the provider with that account and press Reconnect again.' },
};

const HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
} as const;

/** A round's answer as the browser gets it: a 303, or a short page whose copy echoes nothing from the request. */
export function connectorOAuthResponse(page: ConnectorOAuthPage): Response {
  const headers = new Headers(HEADERS);
  if (page.cookie) headers.set('set-cookie', page.cookie);
  if (page.kind === 'redirect') {
    headers.set('location', page.location);
    return new Response(null, { status: 303, headers });
  }
  const copy = COPY[page.kind === 'connected' ? 'connected' : page.refusal];
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${copy.title}</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem">` +
    `<h1 style="font-size:1.25rem">${copy.title}</h1><p>${copy.body}</p></body></html>`;
  return new Response(html, { status: page.kind === 'connected' ? 200 : page.status, headers });
}
