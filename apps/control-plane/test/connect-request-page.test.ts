import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { SourceUploadWithdrawal } from '@substrat-run/control-plane-api';
import { connectRequestResponse } from '../src/connect-request-page.js';
import { connectorOAuthClientsOf, connectorOAuthResponse } from '../src/connector-oauth.js';
import {
  connectCredentialCookieName,
  connectCredentialPostPaired,
  connectCredentialResponse,
  connectCredentialUnconfirmed,
} from '../src/connect-credential-page.js';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The consent-request page (#3374) answers a person in a browser. What it must never do is send them
 * somewhere the redeem did not vouch for, or be cached or leak its URL as a referrer.
 */
describe('the consent-request page', () => {
  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });

  it('sends a started round on with a one-time, referrer-free redirect', () => {
    const res = connectRequestResponse({ started: true, location: 'https://app.substrat.net/api/integrations/fortnox/connect?token=t' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://app.substrat.net/api/integrations/fortnox/connect?token=t');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('renders its own page, redirecting nowhere, for a refusal with no vouched-for return', async () => {
    const res = connectRequestResponse({ started: false, refusal: 'connect_unknown', status: 404, location: null });
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await res.text()).toContain('press Connect again');
  });

  it('is mounted on the worker, ahead of the console, and knows no request it cannot find', async () => {
    const res = await worker.fetch(new Request(`https://cp.test/connect-request/${ulid()}/${ulid()}/${ulid()}`), env as never);
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  });
});

/**
 * The credential form (#3476, the write-only door) takes a key a person pastes. It must never echo
 * one, never be framed, and never take a submission that did not come from the form it rendered.
 */
describe('the credential form', () => {
  const requestId = ulid();
  const token = 'a'.repeat(32);

  it('renders an escaped form paired with its browser by a host-only cookie, and cannot be framed', async () => {
    const res = connectCredentialResponse(
      {
        kind: 'form',
        provider: 'acme-files',
        label: 'Files <script>alert(1)</script>',
        fields: [
          { key: 'apiKey', label: 'API "key"', secret: true },
          { key: 'region', label: 'Region', secret: false, optional: true },
        ],
      },
      { requestId, token },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBe(
      `${connectCredentialCookieName(requestId)}=${token}; Max-Age=1800; Path=/; Secure; HttpOnly; SameSite=Strict`,
    );
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('cache-control')).toBe('no-store');
    // Under no-referrer a browser sends `Origin: null` on the form's POST, which the pairing refuses:
    // the form's document says strict-origin, in the header and in the page, and so names no path.
    expect(res.headers.get('referrer-policy')).toBe('strict-origin');
    const html = await res.text();
    expect(html).toContain('<meta name="referrer" content="strict-origin">');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Files &lt;script&gt;');
    expect(html).toContain('name="apiKey" type="password"');
    expect(html).toContain('name="region" type="text"');
    expect(html).toContain(`name="_token" value="${token}"`);
  });

  it('says the app never sees the key only where no app code checks it', async () => {
    const form = (provider: string) =>
      connectCredentialResponse({ kind: 'form', provider, label: 'Files', fields: [{ key: 'apiKey', label: 'Key', secret: true }] }, { requestId, token }).text();
    expect(await form('acme-files')).toContain('the app never sees it');
    // A namespaced provider's candidate probe is the app's own connector, handed the key.
    const namespaced = await form('files.store');
    expect(namespaced).not.toContain('never sees');
    expect(namespaced).toContain('own connector');
  });

  it.each([['missing', 'not marked optional'], ['address', 'starting with https://']] as const)('says what to type again for a form sent back as %s', async (error, says) => {
    const form = { kind: 'form' as const, provider: 'files.store', label: 'Files', fields: [{ key: 'endpoint', label: 'Address', secret: false }] };
    const res = connectCredentialResponse({ ...form, error }, { requestId, token });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(says);
    expect(await connectCredentialResponse(form, { requestId, token }).text()).not.toContain(says);
  });

  it('answers an unexpected submission failure as unconfirmed, never as nothing stored', async () => {
    const res = connectCredentialUnconfirmed();
    expect(res.status).toBe(503);
    const html = await res.text();
    expect(html).toContain('may or may not have been stored');
    expect(html).not.toContain('Nothing was stored');
  });

  // A browser holds a redirect answering the form's POST to `form-action 'self'`, so a 303 to the app's
  // origin is blocked: every outcome is a page, and going back is a link, the app's return escaped into it.
  it.each([
    ['a stored key', { kind: 'stored', location: 'https://files.acme.example/settings?subjectRef=a&b' }, 200, 'Connected'],
    [
      'a refusal',
      { kind: 'refused', refusal: 'connect_credential_refused', status: 422, location: 'https://files.acme.example/settings?error=connect_credential_refused' },
      422,
      // #4846: the provider may never have been asked, so the page blames neither it nor the key.
      'The check of what you typed did not pass',
    ],
  ] as const)('answers %s with a page linking back to the app, never a redirect, and no referrer', async (_what, answer, status, says) => {
    const res = connectCredentialResponse(answer, { requestId, token });
    expect(res.status).toBe(status);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await res.text();
    expect(html).toContain(says);
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain(`<a href="${answer.location.replace(/&/g, '&amp;')}" rel="noreferrer">Back to the app</a>`);
  });

  it('links nowhere for an outcome with no vouched-for return', async () => {
    const refused = connectCredentialResponse({ kind: 'refused', refusal: 'connect_unknown', status: 404, location: null }, { requestId, token });
    expect(refused.status).toBe(404);
    expect(await refused.text()).not.toContain('<a ');
  });

  it.each([
    ['the form it rendered, from its own origin', 'https://cp.test', true, token, true],
    ['another origin', 'https://evil.example', true, token, false],
    ['no origin', null, true, token, false],
    // What a browser sends when the form's document is no-referrer: refused, so the form must not be.
    ['an opaque origin', 'null', true, token, false],
    ['a browser holding no cookie for the request', 'https://cp.test', false, token, false],
    ['a token that is not the cookie', 'https://cp.test', true, 'b'.repeat(32), false],
  ] as const)('pairs a submission from %s', (_what, origin, withCookie, sent, paired) => {
    const headers = new Headers();
    if (origin) headers.set('origin', origin);
    if (withCookie) headers.set('cookie', `other=1; ${connectCredentialCookieName(requestId)}=${token}`);
    const request = new Request(`https://cp.test/connect-credential/t/s/${requestId}`, { method: 'POST', headers });
    expect(connectCredentialPostPaired(request, requestId, sent)).toBe(paired);
  });

  it('is mounted on the worker, renders no form for a request it cannot find, and stores nothing unpaired', async () => {
    const path = `https://cp.test/connect-credential/${ulid()}/${ulid()}/${ulid()}`;
    const open = await worker.fetch(new Request(path), env as never);
    expect(open.status).toBe(404);
    expect(open.headers.get('set-cookie')).toBeNull();
    const post = await worker.fetch(
      new Request(path, { method: 'POST', body: new URLSearchParams({ apiKey: 'pasted-value-that-goes-nowhere' }) }),
      env as never,
    );
    expect(post.status).toBe(403);
    expect(await post.text()).not.toContain('pasted-value-that-goes-nowhere');
  });
});

/** #4806: the consent round of an app-defined connector, behind APP_CONNECTOR_OAUTH, set in no environment. */
describe('the app-defined connector OAuth round', () => {
  it('is not served with the switch off', async () => {
    for (const path of ['/connect-oauth/start?token=t', '/connect-oauth/callback?state=s&code=c']) {
      const res = await worker.fetch(new Request(`https://cp.test${path}`), env as never);
      expect(res.status).toBe(404);
      expect(res.headers.get('location')).toBeNull();
    }
  });

  it('answers a browser with a referrer-free, uncached redirect carrying the round cookie, or a page echoing nothing', async () => {
    const res = connectorOAuthResponse({ kind: 'redirect', location: 'https://hub.example/authorize?state=s', cookie: '__Host-substrat-oa-x=v; Path=/' });
    expect(res.status).toBe(303);
    expect(res.headers.get('set-cookie')).toBe('__Host-substrat-oa-x=v; Path=/');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const page = connectorOAuthResponse({ kind: 'page', status: 403, refusal: 'oauth_unpaired' });
    expect(page.status).toBe(403);
    expect(await page.text()).toContain('started in another browser');
  });

  it('registers no client from a registry that does not parse', () => {
    expect(connectorOAuthClientsOf('{not json')).toEqual({});
    expect(connectorOAuthClientsOf(JSON.stringify({ 'acme-docs/acme.hub': { clientId: 'c' } }))).toEqual({});
    const ok = { 'acme-docs/acme.hub': { clientId: 'c', clientSecret: 's', authorizeHost: 'hub.example', tokenHost: 'hub.example' } };
    expect(connectorOAuthClientsOf(JSON.stringify(ok))).toEqual(ok);
  });
});

/**
 * #4315: the credential form asks whether the app may upload to a folder when the key it takes rotates a
 * connection bound in the scope. Read is always checked; uploading is offered only where this form stores the
 * whole key; a button sets the folder to read only without one. The form still cannot be framed.
 */
describe('the credential form’s upload question', () => {
  const requestId = ulid();
  const token = 'c'.repeat(32);
  const form = (upload: { folder: string | null; boundAt: string | null; current: 'read' | 'read-write'; conditionalCreate: boolean; mayAllowUploads: boolean }) =>
    connectCredentialResponse({ kind: 'form', provider: 'acme.files', label: 'Files', fields: [{ key: 'key', label: 'Key', secret: true }], upload }, { requestId, token });

  it('asks with read checked, names the folder escaped, and cannot be framed', async () => {
    const res = form({ folder: 'root: <team>', boundAt: '2026-12-01T00:00:00.000Z', current: 'read-write', conditionalCreate: false, mayAllowUploads: true });
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    const html = await res.text();
    expect(html).toContain('name="_upload" value="read" checked');
    expect(html).toMatch(/name="_upload" value="read-write">/);
    expect(html).toContain('root: &lt;team&gt;');
    expect(html).toContain('name="_bound" value="2026-12-01T00:00:00.000Z"');
    expect(html).toContain('can replace a file');
    expect(html).toMatch(/name="_action" value="read-only" formnovalidate/);
  });

  it('offers no upload where the form cannot store the whole key, and no read-only button for a folder already read', async () => {
    const html = await form({ folder: null, boundAt: null, current: 'read', conditionalCreate: true, mayAllowUploads: false }).text();
    expect(html).toMatch(/value="read-write" disabled/);
    expect(html).toContain('part of its key comes from');
    expect(html).not.toContain('name="_action"');
  });

  it('says what the app may do with the folder once the key is stored', async () => {
    expect(await connectCredentialResponse({ kind: 'stored', location: null, upload: 'read-write' }, { requestId, token }).text()).toContain('The app may upload to the folder.');
    expect(await connectCredentialResponse({ kind: 'stored', location: null, upload: 'read' }, { requestId, token }).text()).toContain('The app may only read the folder.');
    // M1: the key is stored and the request settled; setting read-write then failed, and the page says so.
    expect(await connectCredentialResponse({ kind: 'stored', location: null, upload: 'read', uploadNotSet: true }, { requestId, token }).text()).toContain('Uploads could not be allowed just now');
  });
});

/**
 * #4315 (A2): before the app has connected its folder, the form shows the options the app sent, whole and as the
 * app's words, and the page after a yes says the choice waits 10 minutes for exactly that folder and can be taken
 * back from this browser.
 */
describe('the credential form’s question before the folder is connected', () => {
  const requestId = ulid();
  const token = 'd'.repeat(32);

  it('shows every option escaped, as the app’s words, with read checked and its own answer field', async () => {
    const html = await connectCredentialResponse(
      {
        kind: 'form',
        provider: 'acme.files',
        label: 'Files',
        fields: [{ key: 'key', label: 'Key', secret: true }],
        firstUpload: { lines: ['bucket: "<box>"', 'n: 1'], conditionalCreate: true, mayAllowUploads: true, minutes: 10 },
      },
      { requestId, token },
    ).text();
    expect(html).toContain('the app’s own words for the folder');
    expect(html).toContain('<code>bucket: &quot;&lt;box&gt;&quot;</code>');
    expect(html).toContain('<code>n: 1</code>');
    expect(html).toContain('name="_upload_first" value="read" checked');
    expect(html).not.toContain('name="_upload"');
    expect(html).toContain('within 10 minutes');
  });

  it('pairs the page after a yes with this browser and offers to take it back', async () => {
    const res = connectCredentialResponse({ kind: 'stored', location: null, upload: 'read', uploadPending: { adoptBefore: '2026-12-26T10:10:00.000Z' } }, { requestId, token });
    expect(res.headers.get('set-cookie')).toContain(`=${token};`);
    expect(res.headers.get('referrer-policy')).toBe('strict-origin');
    const html = await res.text();
    expect(html).toContain('Uploads open only if the app connects exactly the folder you were shown within 10 minutes; otherwise it stays read only.');
    expect(html).toContain(`name="_token" value="${token}"`);
    expect(html).toMatch(/name="_action" value="withdraw-upload"/);
  });

  it('says what taking the choice back came to', async () => {
    const said = async (withdrawn: SourceUploadWithdrawal) => connectCredentialResponse({ kind: 'stored', location: null, withdrawn }, { requestId, token }).text();
    expect(await said('cleared')).toContain('Uploads will not be allowed');
    expect(await said('stopped')).toContain('It is read only now.');
    expect(await said('read')).toContain('connected the folder read only');
    expect(await said('allowed')).toContain('The app may upload to the folder.');
    expect(await said('failed')).toContain('could not be read or changed just now');
    // "Not allowed" only for a mode read back or written as read.
    for (const w of ['allowed', 'nothing', 'busy', 'failed'] as const) expect(await said(w)).not.toMatch(/not allowed|not be allowed|read only now/i);
    // Busy changed nothing and offers the same paired button again; the others offer none.
    const busy = connectCredentialResponse({ kind: 'stored', location: null, withdrawn: 'busy' }, { requestId, token });
    expect(busy.headers.get('referrer-policy')).toBe('strict-origin');
    expect(await busy.text()).toMatch(new RegExp(`name="_token" value="${token}"[\\s\\S]*name="_action" value="withdraw-upload"`));
    expect(await said('busy')).toContain('To stop uploads without waiting, set the folder to read only on the connection’s page in the dashboard.');
    expect(await said('busy')).not.toContain('in a moment');
    expect(await said('failed')).not.toContain('withdraw-upload');
  });
});
