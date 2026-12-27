import {
  CONNECT_CREDENTIAL_ACTION_FIELD,
  CONNECT_CREDENTIAL_BOUND_FIELD,
  CONNECT_CREDENTIAL_FIRST_UPLOAD_FIELD,
  CONNECT_CREDENTIAL_UPLOAD_FIELD,
  CONNECT_CREDENTIAL_WITHDRAW_UPLOAD,
  type ConnectCredentialAnswer,
  type ConnectCredentialFirstUploadQuestion,
  type ConnectCredentialUploadQuestion,
} from '@substrat-run/control-plane-api';
import type { ConnectCredentialRefusal } from '@substrat-run/contracts';

/**
 * What the platform's credential form (#3374 decision (b), the write-only door, #3476) answers a
 * browser. Here rather than in `worker.ts` so it can be tested apart from the routes.
 *
 * The page takes a credential, so it is held tighter than the consent page:
 *
 * - **No echo.** A submitted value is never rendered back: a form shown again is empty. Labels,
 *   placeholders and the provider's name come from the app's request, so each is escaped.
 * - **Paired with the browser that opened it.** A GET that renders the form sets a cookie named for
 *   the request (`HttpOnly`, `Secure`, `SameSite=Strict`, `__Host-`) and writes the same random token
 *   into the form. A POST without both, or from another origin, stores nothing and spends nothing.
 * - **Not framed, not cached, no path in a referrer.** `frame-ancestors 'none'` and
 *   `X-Frame-Options: DENY`, `no-store`; `no-referrer` on every answer but the form, which is
 *   `strict-origin` so its POST carries the `Origin` the pairing needs. The form may post only to
 *   this origin, and the page runs no script.
 * - **No redirect back.** An outcome is a page of its own, with a link to the app's vouched-for
 *   return. A browser holds a redirect answering the form's POST to the form's `form-action 'self'`
 *   (Chromium does), so a 303 to the app's origin would be blocked and the person would see nothing;
 *   following a link is a navigation of its own.
 */

const COPY: Record<ConnectCredentialRefusal, { title: string; body: string }> = {
  connect_unknown: {
    title: 'This connect request is not valid',
    body: 'It has already been used, or it does not exist. Go back to the app and press Connect again.',
  },
  connect_expired: {
    title: 'This connect request has expired',
    body: 'A connect request lasts a short while. Go back to the app and press Connect again.',
  },
  connect_refused: {
    title: 'This connection cannot be made here',
    body: 'The app asked for a connection the platform does not take from here. Contact whoever runs the app.',
  },
  connect_unavailable: {
    title: 'Connecting is not available right now',
    body: 'Nothing was stored. Try again in a moment.',
  },
  connect_interrupted: {
    title: 'The connection could not be made',
    body: 'Something went wrong. Go back to the app and press Connect again.',
  },
  // The provider may have refused the key, or never have been asked (#4846), and this page is not told which.
  connect_credential_refused: {
    title: 'The check of what you typed did not pass',
    body: 'Nothing was stored. Go back to the app and press Connect again. If it fails again with the right key, contact whoever runs the app: it may not be allowed to reach the provider.',
  },
};

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
} as const;
const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/**
 * #4315 (A2): the question a form asks before the app has connected its folder: the options the app sent, every one
 * shown whole as the app's words for the folder. Read is checked; a yes waits for the app's first connection of the
 * folder and is used only if that connection is exactly this one.
 */
function firstUploadQuestion(q: ConnectCredentialFirstUploadQuestion): string {
  const name = CONNECT_CREDENTIAL_FIRST_UPLOAD_FIELD;
  const lines = q.lines.map((l) => `<li><code>${escapeHtml(l)}</code></li>`).join('');
  return (
    '<fieldset style="margin:1rem 0;padding:.75rem;border:1px solid #ccc"><legend style="font-weight:600">May the app upload to the folder it will connect?</legend>' +
    `<p>These are the app’s own words for the folder, as it sent them:</p><ul>${lines}</ul>` +
    `<p>If you say yes, uploads open only if the app connects exactly this folder within ${q.minutes} minutes; otherwise it stays read only. ${overwriteSentence(q.conditionalCreate)}</p>` +
    `<p><label><input type="radio" name="${name}" value="read" checked> No, read only</label></p>` +
    `<p><label><input type="radio" name="${name}" value="read-write"${q.mayAllowUploads ? '' : ' disabled'}> Yes, it may upload</label></p>` +
    (q.mayAllowUploads ? '' : '<p>This form cannot let the app upload for this account: part of its key comes from the account’s sign-in, not from what is typed here.</p>') +
    '</fieldset>'
  );
}

/** The form's hidden token field; never a key a field may take (a field key starts with a letter). */
export const CONNECT_CREDENTIAL_TOKEN_FIELD = '_token';
/** The cookie that pairs a form with the browser that opened it, one per request. */
export const connectCredentialCookieName = (requestId: string) => `__Host-substrat-cc-${requestId.replace(/[^A-Za-z0-9]/g, '')}`;
/** How long the pairing cookie lives: the request's own ceiling. */
const COOKIE_MAX_AGE_SECONDS = 1800;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * The referrer policy of a page. `no-referrer` for every answer but the form itself. The form's
 * document is `strict-origin`: under `no-referrer` a browser sends `Origin: null` on the form's own
 * POST (Fetch, "append a request `Origin` header"), which the pairing check below would refuse every
 * time. `strict-origin` gives the POST this page's origin and never the request's path, which is the
 * part of the URL that names the request.
 */
export type ReferrerPolicy = 'no-referrer' | 'strict-origin';

/** A page of the platform's own forms, with the headers above. The upload-mode page (#4315) answers with it too. */
export function page(status: number, title: string, body: string, extra: Record<string, string> = {}, referrer: ReferrerPolicy = 'no-referrer'): Response {
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<meta name="referrer" content="${referrer}">` +
    `<title>${escapeHtml(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem">` +
    body +
    '</body></html>';
  return new Response(html, {
    status,
    headers: {
      ...BASE_HEADERS,
      'referrer-policy': referrer,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CSP,
      ...extra,
    },
  });
}


/** A fresh pairing token: 128 random bits, hex. */
export function newConnectCredentialToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Was this POST made by the browser that opened the form, from this origin? The token in the body
 * must equal the request's cookie, and the `Origin` must be this page's own. Compared in time that
 * does not depend on where they differ.
 */
export function connectCredentialPostPaired(request: Request, requestId: string, token: string | undefined): boolean {
  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin) return false;
  const name = connectCredentialCookieName(requestId);
  const cookie = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!cookie || !token || cookie.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < cookie.length; i++) diff |= cookie.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

/**
 * The page for a submission that failed in a way the form did not expect. It may have failed after the
 * key was stored, so it says the outcome is unknown rather than that nothing was stored.
 */
export function connectCredentialUnconfirmed(): Response {
  return page(
    503,
    'The connection could not be confirmed',
    '<h1 style="font-size:1.25rem">The connection could not be confirmed</h1>' +
      '<p>Something went wrong, and the key may or may not have been stored. Go back to the app to see whether it is connected, and press Connect again if it is not.</p>',
  );
}

/** The page for a POST that was not paired with its form: nothing stored, nothing spent. */
export function connectCredentialUnpaired(): Response {
  return page(
    403,
    'This form could not be sent',
    '<h1 style="font-size:1.25rem">This form could not be sent</h1><p>Nothing was stored. Reload the page and type the key again.</p>',
  );
}

/**
 * The browser's answer. `token` is the pairing token for a form this answer renders; the page sets
 * its cookie and writes it into the form. `requestId` names the cookie.
 */
export function connectCredentialResponse(answer: ConnectCredentialAnswer, pairing: { requestId: string; token: string }): Response {
  // Back to the app only on a return URL the hostname map vouched for, and only as a link (see above).
  const back = (location: string | null) =>
    location ? `<p><a href="${escapeHtml(location)}" rel="noreferrer">Back to the app</a></p>` : '';
  // #4315 (A2): the take-back button, paired with this browser as the form was, so its page is the form's document.
  const withdrawForm = () =>
    `<form method="post"><input type="hidden" name="${CONNECT_CREDENTIAL_TOKEN_FIELD}" value="${escapeHtml(pairing.token)}">` +
    `<p><button type="submit" name="${CONNECT_CREDENTIAL_ACTION_FIELD}" value="${CONNECT_CREDENTIAL_WITHDRAW_UPLOAD}" style="padding:.25rem .75rem;font:inherit">Do not allow uploads</button></p></form>`;
  if (answer.kind === 'stored' && answer.withdrawn !== undefined) {
    const [title, said] = WITHDRAWN[answer.withdrawn];
    const body = `<h1 style="font-size:1.25rem">${title}</h1><p>${said}</p>`;
    // Busy changed nothing: the person may press again, from the same paired form.
    if (answer.withdrawn === 'busy') return page(200, title, body + withdrawForm(), { 'set-cookie': pairingCookie(pairing) }, 'strict-origin');
    return page(200, title, body);
  }
  if (answer.kind === 'stored' && answer.uploadPending) {
    // #4315 (A2): the choice waits for the app's first connection of the folder; this page can take it back, paired
    // with this browser as the form was, so it is the form's document (its POST must carry this origin).
    const next = (answer.location ? 'The key was stored.' : 'The key was stored. You can close this page and go back to the app.') +
      ' Uploads open only if the app connects exactly the folder you were shown within 10 minutes; otherwise it stays read only.';
    const body = `<h1 style="font-size:1.25rem">Connected</h1><p>${next}</p>` + withdrawForm() + back(answer.location);
    return page(200, 'Connected', body, { 'set-cookie': pairingCookie(pairing) }, 'strict-origin');
  }
  if (answer.kind === 'stored') {
    const uploads =
      answer.upload === 'read-write'
        ? ' The app may upload to the folder.'
        : answer.uploadNotSet
          ? ' Uploads could not be allowed just now, so the app may only read the folder. Ask the app for the key form again to try once more.'
          : answer.upload === 'read'
            ? ' The app may only read the folder.'
            : '';
    const next = (answer.location ? 'The key was stored.' : 'The key was stored. You can close this page and go back to the app.') + uploads;
    return page(200, 'Connected', `<h1 style="font-size:1.25rem">Connected</h1><p>${next}</p>${back(answer.location)}`);
  }
  if (answer.kind === 'refused') {
    const copy = COPY[answer.refusal];
    return page(
      answer.status,
      copy.title,
      `<h1 style="font-size:1.25rem">${escapeHtml(copy.title)}</h1><p>${escapeHtml(copy.body)}</p>${back(answer.location)}`,
    );
  }
  const title = `Connect ${answer.label}`;
  const inputs = answer.fields
    .map((f) => {
      const id = `f-${escapeHtml(f.key)}`;
      return (
        `<p><label for="${id}" style="display:block;font-weight:600">${escapeHtml(f.label)}${f.optional ? ' (optional)' : ''}</label>` +
        `<input id="${id}" name="${escapeHtml(f.key)}" type="${f.secret ? 'password' : 'text'}" autocomplete="off" spellcheck="false"` +
        `${f.placeholder ? ` placeholder="${escapeHtml(f.placeholder)}"` : ''}${f.optional ? '' : ' required'}` +
        ' style="width:100%;padding:.5rem;font:inherit;box-sizing:border-box"></p>'
      );
    })
    .join('');
  const body =
    `<h1 style="font-size:1.25rem">${escapeHtml(title)}</h1>` +
    // A namespaced provider (a dot in its slug) is checked by the app's own connector before it is stored.
    (answer.provider.includes('.')
      ? '<p>Paste the key here. The app’s own connector for this provider checks it, then it is stored in the platform’s connection store.</p>'
      : '<p>Paste the key here. It is checked with the provider, then stored in the platform’s connection store: the app never sees it.</p>') +
    (answer.notice === 'read-only' ? '<p role="status"><strong>The folder is now read only.</strong></p>' : '') +
    (answer.error === 'missing' ? '<p role="alert"><strong>Fill in every field that is not marked optional.</strong></p>' : '') +
    (answer.error === 'address'
      ? '<p role="alert"><strong>The address of your server cannot be used. Write it in full and starting with https://, with a public name and no port, sign-in or question mark.</strong></p>'
      : '') +
    `<form method="post" autocomplete="off">${inputs}` +
    (answer.upload ? uploadQuestion(answer.upload) : '') +
    (answer.firstUpload ? firstUploadQuestion(answer.firstUpload) : '') +
    `<input type="hidden" name="${CONNECT_CREDENTIAL_TOKEN_FIELD}" value="${escapeHtml(pairing.token)}">` +
    '<p><button type="submit" style="padding:.5rem 1rem;font:inherit">Connect</button></p></form>';
  // The form's document only: its POST must carry this origin (see `ReferrerPolicy`).
  return page(answer.error ? 400 : 200, title, body, { 'set-cookie': pairingCookie(pairing) }, 'strict-origin');
}

/** #4315 (A2): what the page says after "Do not allow uploads", by what it came to. Never claims a mode it did not set. */
const WITHDRAWN: Record<NonNullable<Extract<ConnectCredentialAnswer, { kind: 'stored' }>['withdrawn']>, [string, string]> = {
  cleared: ['Uploads not allowed', 'Uploads will not be allowed: the app may only read the folder.'],
  stopped: ['Uploads not allowed', 'The app had already connected the folder and could upload to it. It is read only now.'],
  allowed: [
    'Uploads are allowed',
    'The app may upload to the folder. This page did not change that. To stop uploads, set the folder to read only on the connection’s page in the dashboard.',
  ],
  busy: ['Not changed yet', 'The folder is busy, so nothing was changed. Press the button again in a few minutes; it can take up to a quarter of an hour. To stop uploads without waiting, set the folder to read only on the connection’s page in the dashboard.'],
  read: ['Uploads not allowed', 'The app has connected the folder read only: it may only read it.'],
  nothing: [
    'Nothing to take back',
    'This page’s choice is no longer waiting, and the app has not connected the folder yet. To check whether the app may upload, open the connection’s page in the dashboard.',
  ],
  failed: [
    'Nothing could be changed',
    'Whether the app may upload to the folder could not be read or changed just now. Check it on the connection’s page in the dashboard, and set the folder to read only there if it is not.',
  ],
};

/** The cookie a rendered form sets, pairing it with this browser (the upload-mode page uses it too). */
export const pairingCookie = (pairing: { requestId: string; token: string }) =>
  `${connectCredentialCookieName(pairing.requestId)}=${pairing.token}; Max-Age=${COOKIE_MAX_AGE_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Strict`;

/** The sentence on overwriting, from what the connection declares (#4315): the platform names no provider. */
export const overwriteSentence = (conditionalCreate: boolean) =>
  conditionalCreate
    ? 'An upload never replaces a file that is already there.'
    : 'An upload can replace a file of the same name that is already there.';

/**
 * #4315: the question a form rotating a bound connection asks. Read is checked whatever the folder allows now:
 * a new key leaves it read unless the person typing the key chooses otherwise here. Where this form cannot
 * store the whole credential (C2), uploading cannot be chosen and the reason is given. A second button sets
 * the folder to read only without a key; it skips the form's own checks (`formnovalidate`).
 */
function uploadQuestion(q: ConnectCredentialUploadQuestion): string {
  const name = CONNECT_CREDENTIAL_UPLOAD_FIELD;
  const folder = q.folder ? ` (${escapeHtml(q.folder)})` : '';
  const now = q.current === 'read-write' ? 'The app may upload to it now.' : 'The app may only read it now.';
  return (
    `<fieldset style="margin:1rem 0;padding:.75rem;border:1px solid #ccc"><legend style="font-weight:600">May the app upload to this folder${folder}?</legend>` +
    `<p>${now} A new key sets it back to read only unless you choose otherwise here. ${overwriteSentence(q.conditionalCreate)}</p>` +
    (q.boundAt ? `<input type="hidden" name="${CONNECT_CREDENTIAL_BOUND_FIELD}" value="${escapeHtml(q.boundAt)}">` : '') +
    `<p><label><input type="radio" name="${name}" value="read" checked> No, read only</label></p>` +
    `<p><label><input type="radio" name="${name}" value="read-write"${q.mayAllowUploads ? '' : ' disabled'}> Yes, it may upload</label></p>` +
    (q.mayAllowUploads ? '' : '<p>This form cannot let the app upload for this account: part of its key comes from the account’s sign-in, not from what is typed here.</p>') +
    (q.current === 'read-write'
      ? `<p><button type="submit" name="${CONNECT_CREDENTIAL_ACTION_FIELD}" value="read-only" formnovalidate style="padding:.25rem .75rem;font:inherit">Set to read only now, without a new key</button></p>`
      : '') +
    '</fieldset>'
  );
}
