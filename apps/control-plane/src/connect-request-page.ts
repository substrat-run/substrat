import type { ConnectRequestAnswer } from '@substrat-run/control-plane-api';
import type { ConnectRequestRefusal } from '@substrat-run/contracts';

/**
 * What the platform's consent-request page (#3374) answers a browser: a redirect, or a short page
 * of its own. Here rather than in `worker.ts` so it can be tested in Node.
 *
 * Every answer is `no-store` (it is one person's one-time redirect) and sends no referrer, so the
 * request's URL is not handed to the consent origin or the vertical in a `Referer`. The page's copy
 * is fixed per refusal and echoes nothing from the request: the ids in the path are the caller's
 * text, and a page that printed them would be a place to inject markup.
 */
const COPY: Record<ConnectRequestRefusal, { title: string; body: string }> = {
  connect_unknown: {
    title: 'This connect request is not valid',
    body: 'It has already been used, or it does not exist. Go back to the app and press Connect again.',
  },
  connect_expired: {
    title: 'This connect request has expired',
    body: 'A connect request lasts a few minutes. Go back to the app and press Connect again.',
  },
  connect_refused: {
    title: 'This connection cannot be started',
    body: 'The app asked for a connection the platform does not run from here. Contact whoever runs the app.',
  },
  connect_unavailable: {
    title: 'Connecting is not available right now',
    body: 'Nothing was changed. Try again in a moment.',
  },
  connect_interrupted: {
    title: 'The connection could not be started',
    body: 'Something went wrong while starting it. Go back to the app and press Connect again.',
  },
};

const HEADERS = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } as const;

export function connectRequestResponse(answer: ConnectRequestAnswer): Response {
  // 303: the page is reached by a GET and must be followed by a GET, whatever the vertical used.
  if (answer.started) return new Response(null, { status: 303, headers: { ...HEADERS, location: answer.location } });
  // A refusal goes back to the vertical only on a return URL the hostname map vouched for.
  if (answer.location) return new Response(null, { status: 303, headers: { ...HEADERS, location: answer.location } });
  const copy = COPY[answer.refusal];
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${copy.title}</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem">` +
    `<h1 style="font-size:1.25rem">${copy.title}</h1><p>${copy.body}</p></body></html>`;
  return new Response(html, {
    status: answer.status,
    headers: { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" },
  });
}
