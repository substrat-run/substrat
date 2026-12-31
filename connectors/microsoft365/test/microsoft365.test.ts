import { URLSearchParams } from 'node:url';
import { X509Certificate, constants, createPrivateKey, createPublicKey, createSign, createVerify, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { connectionCertificate, type Connection } from '@substrat-run/contracts';
import type { FetchLike, ScopeHost } from '@substrat-run/kernel';
import {
  UPLOAD_CHUNK_BYTES,
  classifyTokenError,
  generateCertificate,
  prepareMicrosoft365Candidate,
  probeMicrosoft365Secret,
  runMicrosoft365Call,
  sendMicrosoft365MailWith,
  normalizeSiteUrl,
  sitePath,
  thumbprintS256,
  type Microsoft365Secret,
} from '../src/index.js';
import {
  microsoft365Certificate,
  microsoft365CredentialSummary,
  microsoft365MailSender,
  probeMicrosoft365Connection,
} from './on-host.js';
import { acquireToken } from '../src/credential.js';
import { siteSegment } from '../src/graph.js';
import { certificateMatchesKey, integer } from '../src/x509.js';

/**
 * The Microsoft 365 connector against a stand-in for Entra's token endpoint and Graph.
 *
 * What a stand-in cannot prove is that Microsoft accepts these shapes — that waits for a real
 * tenant (the issue stays open for it). What it does prove: the certificate is a real X.509
 * certificate (Node's own parser reads and verifies it), the client assertion is signed by the
 * key the certificate carries and names it the way Entra specifies, and each answer Entra or
 * Graph can give lands on the right side of "refused" versus "not yet".
 */

const NOW = new Date('2026-10-07T12:00:00Z');
const base = {
  tenantId: '11111111-2222-3333-4444-555555555555',
  clientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  senders: 'noreply@acme.example, office@acme.example',
  siteUrl: 'https://acme.sharepoint.com/sites/Team',
};

type Call = { url: string; method: string; headers: Record<string, string>; body: string; bytes: number };
type Routes = Record<string, { status: number; body: unknown; headers?: Record<string, string> }>;

/**
 * A scripted Microsoft: the first route whose key the URL contains answers. A key may start with
 * a method (`DELETE /messages/`) to answer that method only. A byte body is recorded by its length.
 */
function microsoft(routes: Routes) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const method = init?.method ?? 'GET';
    const body = init?.body;
    calls.push({
      url: input,
      method,
      headers: init?.headers ?? {},
      body: body instanceof Uint8Array ? '' : String(body ?? ''),
      bytes: body instanceof Uint8Array ? body.byteLength : 0,
    });
    const key = Object.keys(routes).find((k) => {
      const [m, path] = k.includes(' ') ? k.split(' ', 2) : [method, k];
      return m === method && input.includes(path!);
    });
    const r = key ? routes[key]! : { status: 404, body: { error: { code: 'itemNotFound', message: 'no route' } } };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: new Headers(r.headers ?? {}),
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
      arrayBuffer: async () => new ArrayBuffer(0),
    } as never;
  };
  return { calls, fetchImpl };
}

const tokenOk: Routes = { '/oauth2/v2.0/token': { status: 200, body: { access_token: 'TOKEN' } } };
const siteOk: Routes = {
  '/v1.0/sites/': { status: 200, body: { id: 'acme.sharepoint.com,1,2', displayName: 'Team', webUrl: base.siteUrl } },
};
const entraError = (codes: number[], status = 400): Routes => ({
  '/oauth2/v2.0/token': {
    status,
    body: { error: 'invalid_client', error_description: `AADSTS${codes[0]}: nope\nTrace ID: x`, error_codes: codes },
  },
});

const withCert = async () =>
  (await prepareMicrosoft365Candidate(base, undefined, { now: NOW, commonName: 'Substrat test' })).secret;

const conn = {
  id: '01HZZZZZZZZZZZZZZZZZZZZZC1',
  tenantId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
  vertical: 'desk',
  provider: 'microsoft365',
} as unknown as Connection;
/** A host whose live connection holds `secret`, recording each use the connector settles and the state it keeps. */
const hostWith = (secret: Record<string, string>) => {
  const uses: { ok: boolean }[] = [];
  const state = new Map<string, unknown>();
  const writes: string[] = [];
  const host = {
    admin: {
      openConnection: async () => ({ ...conn, secret }),
      recordConnectionUse: async (_id: string, u: { ok: boolean }) => void uses.push(u),
      getConnectorState: async (_id: string, key: string) => state.get(key),
      putConnectorState: async (_id: string, key: string, value: unknown) => {
        writes.push(key);
        state.set(key, value);
      },
      listConnectorState: async (_id: string, prefix = '') =>
        [...state].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
  } as unknown as ScopeHost;
  return { host, uses, state, writes };
};
const mail = (over: object = {}) => ({
  from: { email: 'office@acme.example', name: 'Acme' },
  to: [{ email: 'customer@example.com' }],
  subject: 'Your offer',
  html: '<p>Attached.</p>',
  text: 'Attached.',
  headers: { 'X-Ref': 'abc', 'List-Unsubscribe': '<mailto:x>' },
  attachments: [{ filename: 'offer.pdf', contentType: 'application/pdf', content: new Uint8Array([1, 2, 3]) }],
  ...over,
});

describe('the generated certificate', () => {
  it('is a real self-signed X.509 certificate for the stated year', async () => {
    const minted = await generateCertificate({ commonName: 'Substrat — acme', now: NOW });
    const cert = new X509Certificate(Buffer.from(minted.certificate, 'base64'));
    expect(cert.subject).toContain('CN=Substrat — acme');
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(new Date(cert.validTo).toISOString()).toBe(minted.notAfter);
    expect(Date.parse(minted.notAfter) - Date.parse(minted.notBefore)).toBe(365 * 86_400_000);
  });

  // #2189: the serial was masked positive but not made shortest-form, so a leading 0x00 followed by a
  // byte under 0x80 (one draw in 256) was a non-minimal DER INTEGER that OpenSSL — and Node — refuse.
  // The draw is fixed here so the case is not left to chance; every row is parsed by Node's own parser.
  const withSerialPrefix = (...prefix: number[]) => (bytes: Uint8Array) => {
    bytes.fill(0x5a);
    bytes.set(prefix);
    return bytes;
  };
  it.each([
    ['00 7f', [0x00, 0x7f]],
    ['00 01', [0x00, 0x01]],
    ['00 00 00', [0x00, 0x00, 0x00]],
    ['80 ff (high bit set)', [0x80, 0xff]],
    ['ff ff', [0xff, 0xff]],
  ])('parses with a serial that begins %s', async (_label, prefix) => {
    const minted = await generateCertificate({
      commonName: 'x',
      now: NOW,
      random: withSerialPrefix(...prefix!),
    });
    const cert = new X509Certificate(Buffer.from(minted.certificate, 'base64'));
    expect(cert.verify(cert.publicKey)).toBe(true);
    // Positive and 16 octets with no redundant zero: the first byte is never 0x00.
    expect(cert.serialNumber).toMatch(/^[1-7][0-9A-F]{31}$/);
  });

  it('a serial that already begins with a clean positive byte is kept as drawn', async () => {
    const minted = await generateCertificate({ commonName: 'x', now: NOW, random: withSerialPrefix(0x41, 0x01) });
    const cert = new X509Certificate(Buffer.from(minted.certificate, 'base64'));
    expect(cert.serialNumber.startsWith('4101')).toBe(true);
  });
});

describe('the client assertion', () => {
  it("is PS256, names the key by x5t#S256, and is signed by the certificate's key", async () => {
    const secret = await withCert();
    const ms = microsoft({ ...tokenOk, ...siteOk });
    const probe = await probeMicrosoft365Secret(secret, { fetch: ms.fetchImpl, now: () => NOW });
    expect(probe.ok).toBe(true);

    const form = new URLSearchParams(ms.calls[0]!.body);
    expect(ms.calls[0]!.url).toBe(`https://login.microsoftonline.com/${base.tenantId}/oauth2/v2.0/token`);
    expect(form.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    expect(form.get('scope')).toBe('https://graph.microsoft.com/.default');
    expect(form.get('client_secret')).toBeNull();

    const [h, c, sig] = form.get('client_assertion')!.split('.');
    const header = JSON.parse(Buffer.from(h!, 'base64url').toString());
    const claims = JSON.parse(Buffer.from(c!, 'base64url').toString());
    expect(header).toEqual({ alg: 'PS256', typ: 'JWT', 'x5t#S256': await thumbprintS256(secret.certificate!) });
    expect(claims).toMatchObject({
      aud: ms.calls[0]!.url,
      iss: base.clientId,
      sub: base.clientId,
      nbf: NOW.getTime() / 1000,
      exp: NOW.getTime() / 1000 + 300,
    });
    const publicKey = new X509Certificate(Buffer.from(secret.certificate!, 'base64')).publicKey;
    const signed = verify(
      'sha256',
      Buffer.from(`${h}.${c}`),
      { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
      Buffer.from(sig!, 'base64url'),
    );
    expect(signed).toBe(true);
  });

  it('with a client secret, sends the secret and no assertion', async () => {
    const ms = microsoft({ ...tokenOk, ...siteOk });
    await probeMicrosoft365Secret({ ...base, clientSecret: 'S3CRET-value' }, { fetch: ms.fetchImpl, now: () => NOW });
    const form = new URLSearchParams(ms.calls[0]!.body);
    expect(form.get('client_secret')).toBe('S3CRET-value');
    expect(form.get('client_assertion')).toBeNull();
  });
});

describe('integer()', () => {
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
  it.each([
    ['00', [0x00], '020100'],
    ['7f', [0x7f], '02017f'],
    ['80 gets the pad', [0x80], '02020080'],
    ['ff gets the pad', [0xff], '020200ff'],
    ['redundant zeros are dropped', [0x00, 0x00, 0x7f], '02017f'],
    ['one zero stays before a high bit', [0x00, 0x80], '02020080'],
    ['zeros then a high bit keep one pad', [0x00, 0x00, 0xff, 0x01], '020300ff01'],
    ['all zeros is a single zero', [0x00, 0x00, 0x00], '020100'],
    ['255/256 boundary', [0x01, 0x00], '02020100'],
  ])('%s', (_l, bytes, der) => {
    expect(hex(integer(new Uint8Array(bytes)))).toBe(der);
  });
});

describe('a stored certificate is judged before it is kept (#2189)', () => {
  /** A valid certificate re-signed with a serial beginning 00 7f: what the old encoder could draw. */
  async function malformed() {
    const good = await generateCertificate({ commonName: 'x', now: NOW });
    const der = Buffer.from(good.certificate, 'base64');
    const at = der.indexOf(Buffer.from('a003020102', 'hex')) + 5; // the serial's tag
    expect(der[at]).toBe(0x02);
    expect(der[at + 1]).toBe(16);
    der[at + 2] = 0x00;
    der[at + 3] = 0x7f;
    // der: 30 82 LL LL (certificate) | 30 82 TT TT (tbs, length at offset 6) | … | signature (last 256).
    expect(der.subarray(4, 6).toString('hex')).toBe('3082');
    const tbs = der.subarray(4, 8 + der.readUInt16BE(6));
    const key = createPrivateKey({ key: Buffer.from(good.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
    createSign('sha256').update(tbs).sign(key).copy(der, der.length - 256);
    // The fixture must be sound in every way but the serial, or it would fail the signature check
    // and never reach the serial one: assert it verifies.
    const signed = createVerify('sha256').update(tbs).verify(createPublicKey(key), der.subarray(der.length - 256));
    expect(signed).toBe(true);
    return { ...good, certificate: der.toString('base64') };
  }
  const stored = (m: { privateKey: string; certificate: string; notAfter: string }) => ({
    privateKey: m.privateKey,
    certificate: m.certificate,
    certificateNotAfter: m.notAfter,
  });

  it('the fixture really is unreadable to Node, and is judged malformed', async () => {
    const bad = await malformed();
    expect(() => new X509Certificate(Buffer.from(bad.certificate, 'base64'))).toThrow();
    expect(await certificateMatchesKey(bad.certificate, bad.privateKey)).toBe(false);
  });

  it('a malformed unexpired certificate is re-minted on the next prepare', async () => {
    const bad = await malformed();
    const { secret, expiresAt } = await prepareMicrosoft365Candidate(base, stored(bad), { now: NOW, commonName: 'x' });
    expect(secret.certificate).not.toBe(bad.certificate);
    expect(secret.privateKey).not.toBe(bad.privateKey);
    expect(() => new X509Certificate(Buffer.from(secret.certificate!, 'base64'))).not.toThrow();
    expect(expiresAt).toBe(secret.certificateNotAfter);
  });

  it('a certificate whose signature does not verify is re-minted', async () => {
    const good = await generateCertificate({ commonName: 'x', now: NOW });
    const der = Buffer.from(good.certificate, 'base64');
    der[der.length - 1]! ^= 0x01;
    const bad = { ...good, certificate: der.toString('base64') };
    expect(await certificateMatchesKey(bad.certificate, bad.privateKey)).toBe(false);
    const { secret } = await prepareMicrosoft365Candidate(base, stored(bad), { now: NOW, commonName: 'x' });
    expect(secret.certificate).not.toBe(bad.certificate);
  });

  it.each([
    ['an outer signatureAlgorithm that is', 'outer'],
    ['a TBS signature algorithm that is', 'inner'],
  ])('a certificate with %s not sha256WithRSAEncryption is re-minted', async (_l, which) => {
    const good = await generateCertificate({ commonName: 'x', now: NOW });
    const der = Buffer.from(good.certificate, 'base64');
    // sha256WithRSAEncryption …01 0b → sha384WithRSAEncryption …01 0c; the first hit is the TBS's, the last the outer's.
    const needle = Buffer.from('2a864886f70d01010b', 'hex');
    const at = which === 'inner' ? der.indexOf(needle) : der.lastIndexOf(needle);
    der[at + needle.length - 1] = 0x0c;
    if (which === 'inner') {
      // Re-sign, so the signature is sound and only the algorithm check can refuse it.
      const key = createPrivateKey({ key: Buffer.from(good.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
      createSign('sha256').update(der.subarray(4, 8 + der.readUInt16BE(6))).sign(key).copy(der, der.length - 256);
    }
    const bad = { ...good, certificate: der.toString('base64') };
    expect(await certificateMatchesKey(bad.certificate, bad.privateKey)).toBe(false);
    const { secret } = await prepareMicrosoft365Candidate(base, stored(bad), { now: NOW, commonName: 'x' });
    expect(secret.certificate).not.toBe(bad.certificate);
  });

  it('a valid unexpired certificate is kept, not re-minted', async () => {
    const good = await generateCertificate({ commonName: 'x', now: NOW });
    expect(await certificateMatchesKey(good.certificate, good.privateKey)).toBe(true);
    const { secret } = await prepareMicrosoft365Candidate(base, stored(good), { now: NOW, commonName: 'x' });
    expect(secret.certificate).toBe(good.certificate);
    expect(secret.privateKey).toBe(good.privateKey);
  });

  it('a certificate that is not the stored key\'s is re-minted', async () => {
    const a = await generateCertificate({ commonName: 'x', now: NOW });
    const b = await generateCertificate({ commonName: 'x', now: NOW });
    expect(await certificateMatchesKey(a.certificate, b.privateKey)).toBe(false);
    const { secret } = await prepareMicrosoft365Candidate(base, stored({ ...a, privateKey: b.privateKey }), {
      now: NOW,
      commonName: 'x',
    });
    expect(secret.certificate).not.toBe(a.certificate);
  });

  it('refuses a random() that does not return the 16 bytes', async () => {
    await expect(generateCertificate({ commonName: 'x', now: NOW, random: () => new Uint8Array(8) })).rejects.toThrow(
      /16 serial bytes/,
    );
  });
});

describe('preparing a candidate on the platform side', () => {
  it('generates a keypair when there is no client secret, and sets the expiry from it', async () => {
    const { secret, expiresAt } = await prepareMicrosoft365Candidate(base, undefined, { now: NOW, commonName: 'x' });
    expect(secret.privateKey).toBeTruthy();
    expect(secret.certificate).toBeTruthy();
    expect(expiresAt).toBe(secret.certificateNotAfter);
  });

  it('never takes key material from the caller', async () => {
    const { secret } = await prepareMicrosoft365Candidate(
      { ...base, privateKey: 'ATTACKER', certificate: 'ATTACKER', certificateNotAfter: '2099-01-01T00:00:00Z' },
      undefined,
      { now: NOW, commonName: 'x' },
    );
    expect(secret.privateKey).not.toBe('ATTACKER');
    expect(secret.certificate).not.toBe('ATTACKER');
  });

  it("keeps the stored keypair across an edit, so the tenant's uploaded certificate keeps working", async () => {
    const first = await withCert();
    const { secret } = await prepareMicrosoft365Candidate({ ...base, senders: 'new@acme.example' }, first, {
      now: NOW,
      commonName: 'x',
    });
    expect(secret.privateKey).toBe(first.privateKey);
    expect(secret.certificate).toBe(first.certificate);
    expect(secret.senders).toBe('new@acme.example');
  });

  it('mints a new one when the stored certificate has lapsed', async () => {
    const first = await withCert();
    const later = new Date(Date.parse(first.certificateNotAfter!) + 1000);
    const { secret } = await prepareMicrosoft365Candidate(base, first, { now: later, commonName: 'x' });
    expect(secret.certificate).not.toBe(first.certificate);
  });

  it('with a client secret, stores no key at all', async () => {
    const first = await withCert();
    const { secret, expiresAt } = await prepareMicrosoft365Candidate({ ...base, clientSecret: 'S' }, first, {
      now: NOW,
      commonName: 'x',
    });
    expect(secret.privateKey).toBeUndefined();
    expect(secret.certificate).toBeUndefined();
    // Cleared, not left: the expiry the connection held was the certificate's, and it is gone.
    expect(expiresAt).toBeNull();
  });
});

describe('what the probe says', () => {
  const probe = async (routes: Routes, secret?: Record<string, string>) =>
    probeMicrosoft365Secret(secret ?? (await withCert()), { fetch: microsoft(routes).fetchImpl, now: () => NOW });

  it('names the site when sign-in and site access both work', async () => {
    expect(await probe({ ...tokenOk, ...siteOk })).toMatchObject({
      ok: true,
      accountLabel: 'Team',
      accountRef: 'acme.sharepoint.com,1,2',
    });
  });

  it('a certificate not on the app registration yet is inconclusive, so the connection can be saved first', async () => {
    const p = await probe(entraError([700027], 401));
    expect(p).toMatchObject({ ok: false, refused: false });
    expect(p.error).toContain('not on the app registration yet');
  });

  it.each([
    [[700016], 'no application'],
    [[90002], 'no such directory'],
    [[7000215], 'client secret is not valid'],
    [[7000222], 'expired'],
  ])('Entra code %j is a refusal (%s)', async (codes, says) => {
    const p = await probe(entraError(codes));
    expect(p).toMatchObject({ ok: false, refused: true });
    expect(p.error).toContain(says);
  });

  it('signed in but the site not granted yet is inconclusive', async () => {
    const p = await probe({ ...tokenOk, '/v1.0/sites/': { status: 403, body: { error: { code: 'accessDenied', message: 'x' } } } });
    expect(p).toMatchObject({ ok: false, refused: false });
    expect(p.error).toContain('no access');
  });

  it('a site that does not exist is a refusal', async () => {
    const p = await probe({ ...tokenOk, '/v1.0/sites/': { status: 404, body: { error: { code: 'itemNotFound', message: 'x' } } } });
    expect(p).toMatchObject({ ok: false, refused: true });
  });

  it('Microsoft being down is inconclusive, never a refusal', () => {
    expect(classifyTokenError(503, {})).toMatchObject({ ok: false, refused: false });
  });

  // A folder's sharing link pasted where the site's address belongs.
  it('a stored sharing link is refused in words the owner can act on, before any request', async () => {
    const ms = microsoft({ ...tokenOk, ...siteOk });
    const secret = { ...(await withCert()), siteUrl: 'https://acme.sharepoint.com/:f:/s/Team/EabcDEF?e=x1' };
    const p = await probeMicrosoft365Secret(secret, { fetch: ms.fetchImpl, now: () => NOW });
    expect(p).toMatchObject({ ok: false, refused: true });
    expect(p.error).toContain('sharing link');
    expect(p.error).toContain('https://acme.sharepoint.com/sites/Team');
    expect(ms.calls.some((c) => c.url.includes('/v1.0/sites/'))).toBe(false);
  });

  it('with no site, signing in is the whole check: mail only', async () => {
    const { siteUrl: _none, ...mailOnly } = await withCert();
    const ms = microsoft({ ...tokenOk });
    const p = await probeMicrosoft365Secret(mailOnly, { fetch: ms.fetchImpl, now: () => NOW });
    expect(p).toMatchObject({ ok: true, accountRef: null });
    expect(p.facts).toContainEqual({ label: 'SharePoint site', value: 'none — mail only' });
    expect(ms.calls.some((c) => c.url.includes('/v1.0/sites/'))).toBe(false);
  });

  it('an incomplete credential is refused before any request', async () => {
    const ms = microsoft({});
    const p = await probeMicrosoft365Secret({ tenantId: 'x' }, { fetch: ms.fetchImpl });
    expect(p.refused).toBe(true);
    expect(ms.calls).toHaveLength(0);
  });
});

describe('a connection: summary, certificate and mail', () => {

  it('the summary never shows key material, and shows the thumbprint Entra shows', async () => {
    const secret = await withCert();
    const summary = await microsoft365CredentialSummary(hostWith(secret).host, conn);
    expect(JSON.stringify(summary)).not.toContain(secret.privateKey!);
    expect(summary.fields.find((f) => f.key === 'certificate')!.value).toMatch(/^[0-9A-F]{40}$/);
  });

  it('serves the public certificate as PEM, with the SHA-1 thumbprint — and nothing with a client secret', async () => {
    const cert = await microsoft365Certificate(hostWith(await withCert()).host, conn);
    expect(cert!.pem).toMatch(/^-----BEGIN CERTIFICATE-----\n/);
    expect(new X509Certificate(cert!.pem).fingerprint.replace(/:/g, '')).toBe(cert!.thumbprint);
    expect(await microsoft365Certificate(hostWith({ ...base, clientSecret: 'S' }).host, conn)).toBeNull();
  });

  it('sends with sendMail as the from address, inline attachments, X- headers only, health recorded', async () => {
    const ms = microsoft({ ...tokenOk, '/sendMail': { status: 202, body: {} } });
    const h = hostWith(await withCert());
    const sender = microsoft365MailSender({ fetch: ms.fetchImpl, now: () => NOW });

    expect(await sender.senders(h.host, conn)).toEqual(['noreply@acme.example', 'office@acme.example']);
    const result = await sender.send(h.host, conn, mail());

    expect(result).toEqual({ delivered: [], queued: ['customer@example.com'], bounced: [] });
    const send = ms.calls.find((c) => c.url.endsWith('/sendMail'))!;
    expect(send.url).toBe('https://graph.microsoft.com/v1.0/users/office%40acme.example/sendMail');
    expect(send.headers.authorization).toBe('Bearer TOKEN');
    const body = JSON.parse(send.body);
    expect(body.saveToSentItems).toBe(true);
    expect(body.message).toMatchObject({
      subject: 'Your offer',
      body: { contentType: 'HTML', content: '<p>Attached.</p>' },
      toRecipients: [{ emailAddress: { address: 'customer@example.com' } }],
      internetMessageHeaders: [{ name: 'X-Ref', value: 'abc' }],
      attachments: [
        { '@odata.type': '#microsoft.graph.fileAttachment', name: 'offer.pdf', contentType: 'application/pdf', contentBytes: 'AQID' },
      ],
    });
    expect(h.uses).toHaveLength(2); // token + sendMail, each settled against the connection
  });


  it('an Exchange refusal reads as outside the scope the tenant granted', async () => {
    const ms = microsoft({
      ...tokenOk,
      '/sendMail': { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } },
    });
    await expect(
      microsoft365MailSender({ fetch: ms.fetchImpl, now: () => NOW }).send(hostWith(await withCert()).host, conn, mail()),
    ).rejects.toThrow(/outside the scope the tenant granted/);
  });

  it('sends with a credential held outside any connection, and refuses a from it does not cover before any request', async () => {
    const ms = microsoft({ ...tokenOk, '/sendMail': { status: 202, body: {} } });
    const secret = await withCert();
    const result = await sendMicrosoft365MailWith(secret, mail({ attachments: [] }), { fetch: ms.fetchImpl, now: () => NOW });
    expect(result).toEqual({ delivered: [], queued: ['customer@example.com'], bounced: [] });
    expect(ms.calls.map((c) => c.url.replace(/^https:\/\/[^/]+/, ''))).toEqual([
      `/${base.tenantId}/oauth2/v2.0/token`,
      '/v1.0/users/office%40acme.example/sendMail',
    ]);

    const before = ms.calls.length;
    await expect(
      sendMicrosoft365MailWith(secret, mail({ from: { email: 'ceo@acme.example' }, attachments: [] }), { fetch: ms.fetchImpl, now: () => NOW }),
    ).rejects.toThrow(/'ceo@acme.example' is not one of the addresses/);
    expect(ms.calls).toHaveLength(before);
  });

  describe('a message over the inline limit goes as a draft', () => {
    // Over the inline limit, over Graph's 3 MB session minimum, and two upload chunks long.
    const LARGE = UPLOAD_CHUNK_BYTES + 5;
    const large = mail({
      attachments: [
        { filename: 'offer.pdf', contentType: 'application/pdf', content: new Uint8Array([1, 2, 3]) },
        { filename: 'plans.zip', contentType: 'application/zip', content: new Uint8Array(LARGE) },
      ],
    });
    const UPLOAD = 'https://outlook.office.com/api/v2.0/upload/s1';
    // `over` replaces a route's answer and keeps its place, which matters: the first match answers.
    const draftRoutes = (over: Routes = {}): Routes => ({
      ...tokenOk,
      'POST /messages/DRAFT/attachments/createUploadSession': { status: 200, body: { uploadUrl: UPLOAD } },
      'POST /messages/DRAFT/attachments': { status: 201, body: {} },
      'POST /messages/DRAFT/send': { status: 202, body: {} },
      'DELETE /messages/DRAFT': { status: 204, body: {} },
      'POST /messages': { status: 201, body: { id: 'DRAFT' } },
      '/upload/s1': { status: 200, body: {} },
      ...over,
    });
    const sendWith = async (routes: Routes) => {
      const ms = microsoft(routes);
      const sent = microsoft365MailSender({ fetch: ms.fetchImpl, now: () => NOW }).send(hostWith(await withCert()).host, conn, large);
      return { ms, sent };
    };
    const graphCalls = (ms: ReturnType<typeof microsoft>) =>
      ms.calls
        .filter((c) => !c.url.includes('/oauth2/'))
        .map((c) => `${c.method} ${c.url.replace('https://graph.microsoft.com/v1.0/users/office%40acme.example', '')}`);

    it('drafts, posts the small file, uploads the large one in ranges without the token, then sends', async () => {
      const { ms, sent } = await sendWith(draftRoutes());
      expect(await sent).toEqual({ delivered: [], queued: ['customer@example.com'], bounced: [] });
      expect(graphCalls(ms)).toEqual([
        'POST /messages',
        'POST /messages/DRAFT/attachments',
        'POST /messages/DRAFT/attachments/createUploadSession',
        `PUT ${UPLOAD}`,
        `PUT ${UPLOAD}`,
        'POST /messages/DRAFT/send',
      ]);
      const [draft, small, session, ...rest] = ms.calls.filter((c) => !c.url.includes('/oauth2/'));
      expect(JSON.parse(draft!.body)).toMatchObject({ subject: 'Your offer', internetMessageHeaders: [{ name: 'X-Ref', value: 'abc' }] });
      expect(JSON.parse(draft!.body).attachments).toBeUndefined();
      expect(JSON.parse(small!.body)).toMatchObject({ name: 'offer.pdf', contentBytes: 'AQID' });
      expect(JSON.parse(session!.body)).toEqual({
        AttachmentItem: { attachmentType: 'file', name: 'plans.zip', size: LARGE, contentType: 'application/zip' },
      });
      const puts = rest.filter((c) => c.method === 'PUT');
      expect(puts.map((c) => [c.headers['content-range'], c.headers['content-type'], c.bytes, c.headers.authorization])).toEqual([
        [`bytes 0-${UPLOAD_CHUNK_BYTES - 1}/${LARGE}`, 'application/octet-stream', UPLOAD_CHUNK_BYTES, undefined],
        [`bytes ${UPLOAD_CHUNK_BYTES}-${LARGE - 1}/${LARGE}`, 'application/octet-stream', 5, undefined],
      ]);
    });

    it("posts an attachment just under Graph's 3 MB session floor whole, inside the 4 MiB request limit, and one at it by session", async () => {
      const ms = microsoft(draftRoutes());
      const file = (n: number) => ({ filename: `f${n}.bin`, contentType: 'application/octet-stream', content: new Uint8Array(n) });
      await microsoft365MailSender({ fetch: ms.fetchImpl, now: () => NOW }).send(
        hostWith(await withCert()).host,
        conn,
        mail({ attachments: [file(2_999_999), file(3_000_000)] }),
      );
      const whole = ms.calls.find((c) => c.url.endsWith('/DRAFT/attachments'))!;
      expect(JSON.parse(whole.body).name).toBe('f2999999.bin');
      expect(whole.body.length).toBeLessThan(4 * 1024 * 1024);
      const session = ms.calls.find((c) => c.url.endsWith('/createUploadSession'))!;
      expect(JSON.parse(session.body).AttachmentItem).toMatchObject({ name: 'f3000000.bin', size: 3_000_000 });
    });

    it('a chunk Graph fails on cancels the session and deletes the draft, and the error stays retryable', async () => {
      const { ms, sent } = await sendWith(draftRoutes({ '/upload/s1': { status: 503, body: {} } }));
      await expect(sent).rejects.toMatchObject({ status: 503 });
      expect(graphCalls(ms).slice(3)).toEqual([`PUT ${UPLOAD}`, `DELETE ${UPLOAD}`, 'DELETE /messages/DRAFT']);
    });

    it('a draft Exchange refuses says Mail.ReadWrite is missing, and nothing follows it', async () => {
      const denied = { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } };
      const { ms, sent } = await sendWith({ ...tokenOk, 'POST /messages': denied });
      await expect(sent).rejects.toMatchObject({
        status: 403,
        message: expect.stringMatching(/needs Application Mail\.ReadWrite in the same RBAC for Applications scope/),
      });
      expect(graphCalls(ms)).toEqual(['POST /messages']);
    });

    it("a message over the mailbox's send size is refused for good, and its draft deleted", async () => {
      const tooBig = { status: 400, body: { error: { code: 'ErrorMessageSizeExceeded', message: 'too big' } } };
      const { ms, sent } = await sendWith(draftRoutes({ 'POST /messages/DRAFT/send': tooBig }));
      await expect(sent).rejects.toMatchObject({ status: 413, message: expect.stringMatching(/most the mailbox/) });
      expect(graphCalls(ms).at(-1)).toBe('DELETE /messages/DRAFT');
    });

    it('a throttle keeps its Retry-After, and a draft that cannot be deleted is logged without hiding it', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { sent } = await sendWith(
          draftRoutes({
            '/upload/s1': { status: 429, body: {}, headers: { 'retry-after': '7' } },
            'DELETE /messages/DRAFT': { status: 500, body: {} },
          }),
        );
        await expect(sent).rejects.toMatchObject({ status: 429, retryAfter: 7, message: expect.stringMatching(/throttling/) });
        expect(warn).toHaveBeenCalledWith('microsoft365.draft-left', { connectionId: '01HZZZZZZZZZZZZZZZZZZZZZC1', status: 500 });
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('refuses a connection row that is not the live one', async () => {
    const other = { ...conn, id: '01HZZZZZZZZZZZZZZZZZZZZZC2' } as Connection;
    await expect(
      microsoft365MailSender({ fetch: microsoft({}).fetchImpl }).senders(hostWith(await withCert()).host, other),
    ).rejects.toThrow(/but the live 'microsoft365' connection/);
  });
});

/** #2343: mail cannot be probed, so a send is the evidence, recorded per sender address. */
describe('mail verified by a send', () => {
  const KEY = 'microsoft365:mail-verified:office@acme.example';
  const sent = { ...tokenOk, '/sendMail': { status: 202, body: {} } };
  const sendAt = async (h: ReturnType<typeof hostWith>, at: Date, routes: Routes = sent) =>
    microsoft365MailSender({ fetch: microsoft(routes).fetchImpl, now: () => at }).send(h.host, conn, mail({ attachments: [] }));

  it('records the sender on a send, and writes again only once the record is a day old', async () => {
    const h = hostWith(await withCert());
    await sendAt(h, NOW);
    await sendAt(h, new Date(NOW.getTime() + 86_400_000 - 1));
    expect(h.writes).toEqual([KEY]);
    expect(h.state.get(KEY)).toEqual({ at: NOW.toISOString() });
    await sendAt(h, new Date(NOW.getTime() + 86_400_000));
    expect(h.writes).toEqual([KEY, KEY]);
  });

  it('a refused send writes nothing and clears nothing', async () => {
    const h = hostWith(await withCert());
    h.state.set(KEY, { at: NOW.toISOString() });
    const refused = { ...tokenOk, '/sendMail': { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'x' } } } };
    await expect(sendAt(h, new Date(NOW.getTime() + 2 * 86_400_000), refused)).rejects.toThrow(/outside the scope/);
    expect(h.writes).toEqual([]);
    expect(h.state.get(KEY)).toEqual({ at: NOW.toISOString() });
  });

  it('a record that cannot be written does not fail the send it records', async () => {
    const h = hostWith(await withCert());
    (h.host.admin as unknown as { putConnectorState: () => Promise<void> }).putConnectorState = async () => {
      throw new Error('directory unavailable');
    };
    expect(await sendAt(h, NOW)).toEqual({ delivered: [], queued: ['customer@example.com'], bounced: [] });
  });

  it('Test connection and the credential view name the verified sender and its day, and the rest as not verified', async () => {
    const h = hostWith(await withCert());
    h.state.set(KEY, { at: NOW.toISOString() });
    // A sender the tenant has since removed is not shown.
    h.state.set('microsoft365:mail-verified:gone@acme.example', { at: NOW.toISOString() });
    const probe = await probeMicrosoft365Connection(h.host, conn, { fetch: microsoft({ ...tokenOk, ...siteOk }).fetchImpl, now: () => NOW });
    expect(probe.facts).toEqual(expect.arrayContaining([
      { label: 'Mail verified', value: 'office@acme.example (as of 2026-10-07)' },
      { label: 'Mail not verified', value: 'noreply@acme.example — until the first send or a send test' },
    ]));
    const summary = await microsoft365CredentialSummary(h.host, conn);
    expect(summary.fields.find((f) => f.key === 'mailVerified')!.value).toBe('office@acme.example (as of 2026-10-07)');
  });
});

/**
 * Rotation: a successor keypair beside the current one, so mail never stops while the tenant swaps
 * certificates. The scripted Entra here decides by the assertion's `x5t#S256`, so "the tenant has
 * uploaded this certificate" is a set of thumbprints the test controls.
 */
describe('rotating the certificate before it lapses', () => {
  const prepare = (
    candidate: Record<string, string>,
    previous: Record<string, string> | undefined,
    now: Date,
    signIn?: Parameters<typeof prepareMicrosoft365Candidate>[2]['signIn'],
  ) => prepareMicrosoft365Candidate(candidate, previous, { now, commonName: 'x', ...(signIn ? { signIn } : {}) });
  // 30 days written out, not ROTATION_WINDOW_DAYS: it is the window the docs promise, so a changed constant must fail here.
  const windowOpens = (s: Record<string, string>) => new Date(Date.parse(s.certificateNotAfter!) - 30 * 86_400_000);
  /** A connection mid-rotation: the current certificate, and a successor minted inside the window. */
  const rotating = async () => {
    const first = await withCert();
    const { secret } = await prepare(base, first, windowOpens(first));
    return { first, secret, at: windowOpens(first) };
  };

  /** Entra, as the tenant's app registration sees it: only `registered` thumbprints sign in. */
  const entra = (registered: string[], extra: Routes = {}) => {
    const rest = microsoft(extra);
    const signedWith: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const body = String(init?.body ?? '');
      if (input.includes('/oauth2/v2.0/token')) {
        const assertion = new URLSearchParams(body).get('client_assertion') ?? '';
        const x5t = JSON.parse(Buffer.from(assertion.split('.')[0]!, 'base64url').toString())['x5t#S256'] as string;
        signedWith.push(x5t);
        const ok = registered.includes(x5t);
        const r = ok ? { status: 200, body: { access_token: `TOKEN-${x5t.slice(0, 6)}` } } : entraError([700027], 401)['/oauth2/v2.0/token']!;
        return { ok, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) } as never;
      }
      return rest.fetchImpl(input, init);
    };
    return { calls: rest.calls, signedWith, fetchImpl };
  };

  describe('when a successor is minted', () => {
    it('a save exactly 30 days before the end mints one beside the current, which keeps signing', async () => {
      const first = await withCert();
      const { secret, expiresAt } = await prepare(base, first, windowOpens(first));
      expect(secret.privateKey).toBe(first.privateKey);
      expect(secret.certificate).toBe(first.certificate);
      expect(secret.nextCertificate).toBeTruthy();
      expect(secret.nextCertificate).not.toBe(first.certificate);
      expect(await certificateMatchesKey(secret.nextCertificate!, secret.nextPrivateKey!)).toBe(true);
      // The deadline is still the current certificate's.
      expect(expiresAt).toBe(first.certificateNotAfter);
    });

    it('a save a millisecond before the window opens mints none', async () => {
      const first = await withCert();
      const { secret } = await prepare(base, first, new Date(windowOpens(first).getTime() - 1));
      expect(secret.nextCertificate).toBeUndefined();
      expect(secret.nextPrivateKey).toBeUndefined();
    });

    it("the rotate flag mints one outside the window, and is never stored; only 'yes' asks", async () => {
      const first = await withCert();
      const asked = (await prepare({ ...base, rotateCertificate: 'yes' }, first, NOW)).secret;
      expect(asked.nextCertificate).toBeTruthy();
      expect(asked.rotateCertificate).toBeUndefined();
      expect(asked.certificate).toBe(first.certificate);
      for (const v of ['true', ' yes', 'YES']) {
        const notAsked = (await prepare({ ...base, rotateCertificate: v }, first, NOW)).secret;
        expect(notAsked.nextCertificate).toBeUndefined();
        expect(notAsked.rotateCertificate).toBeUndefined();
      }
    });

    it('the rotate flag on a first save mints one certificate, not two', async () => {
      const { secret } = await prepare({ ...base, rotateCertificate: 'yes' }, undefined, NOW);
      expect(secret.certificate).toBeTruthy();
      expect(secret.nextCertificate).toBeUndefined();
    });

    it('a pending successor is kept, not re-minted, by another save or another rotate flag', async () => {
      const { secret, at } = await rotating();
      const again = (await prepare({ ...base, rotateCertificate: 'yes' }, secret, at)).secret;
      expect(again.nextCertificate).toBe(secret.nextCertificate);
      expect(again.nextPrivateKey).toBe(secret.nextPrivateKey);
      expect(again.certificate).toBe(secret.certificate);
    });

    it("never takes a successor from the caller, with or without one of ours pending", async () => {
      const first = await withCert();
      const attacker = { nextPrivateKey: 'ATTACKER', nextCertificate: 'ATTACKER', nextCertificateNotAfter: '2099-01-01T00:00:00Z' };
      const fresh = (await prepare({ ...base, ...attacker }, first, NOW)).secret;
      expect(fresh.nextPrivateKey).toBeUndefined();
      expect(fresh.nextCertificate).toBeUndefined();

      const { secret, at } = await rotating();
      const kept = (await prepare({ ...base, ...attacker }, secret, at)).secret;
      expect(kept.nextPrivateKey).toBe(secret.nextPrivateKey);
      expect(kept.nextCertificate).toBe(secret.nextCertificate);
    });

    it('a malformed successor is dropped and, inside the window, minted again', async () => {
      const { secret, at } = await rotating();
      const broken = { ...secret, nextCertificate: secret.certificate! }; // not the successor key's certificate
      const healed = (await prepare(base, broken, at)).secret;
      expect(healed.certificate).toBe(secret.certificate);
      expect(healed.nextCertificate).not.toBe(secret.certificate);
      expect(await certificateMatchesKey(healed.nextCertificate!, healed.nextPrivateKey!)).toBe(true);
    });

    it('switching to a client secret drops both keypairs', async () => {
      const { secret, at } = await rotating();
      const { secret: s, expiresAt } = await prepare({ ...base, clientSecret: 'S' }, secret, at);
      expect(Object.keys(s).filter((k) => /privateKey|certificate/i.test(k))).toEqual([]);
      expect(expiresAt).toBeNull();
    });
  });

  describe('when a successor is promoted', () => {
    it('a save promotes it once Entra accepts it, and drops the old key', async () => {
      const { first, secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.nextCertificate!)]);
      const signIn = (s: Microsoft365Secret) => acquireToken(ms.fetchImpl, s, { now: at });
      const { secret: promoted, expiresAt } = await prepare(base, secret, at, signIn);
      expect(promoted.privateKey).toBe(secret.nextPrivateKey);
      expect(promoted.certificate).toBe(secret.nextCertificate);
      expect(promoted.certificateNotAfter).toBe(secret.nextCertificateNotAfter);
      expect(expiresAt).toBe(secret.nextCertificateNotAfter);
      expect(promoted.nextCertificate).toBeUndefined();
      expect(JSON.stringify(promoted)).not.toContain(first.privateKey!);
      // It asked with the successor, and only with it.
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.nextCertificate!)]);
    });

    it('the prepare call the control plane makes promotes it too, signing in at the host its config names (#3377)', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.nextCertificate!)]);
      const asked: string[] = [];
      const answer = await runMicrosoft365Call(
        { role: 'prepare', provider: 'microsoft365', candidate: base, previous: secret, config: { loginBase: 'https://login.m365.test' } },
        { fetch: (input, init) => (asked.push(new URL(input).host), ms.fetchImpl(input, init)), options: { now: () => at } },
      );
      expect(answer).toMatchObject({ ok: true, state: [], uses: [] });
      expect(asked).toEqual(['login.m365.test']);
      const { secret: promoted, expiresAt } = (answer as { result: { secret: Record<string, string>; expiresAt: string } }).result;
      expect(promoted.certificate).toBe(secret.nextCertificate);
      expect(promoted.privateKey).toBe(secret.nextPrivateKey);
      expect(promoted.nextCertificate).toBeUndefined();
      expect(expiresAt).toBe(secret.nextCertificateNotAfter);
      // It signed in with the successor, through the fetch it was handed.
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.nextCertificate!)]);
    });

    it('the save that promotes mints no new successor, even with rotation asked for; the next save may', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.nextCertificate!)]);
      const signIn = (s: Microsoft365Secret) => acquireToken(ms.fetchImpl, s, { now: at });
      const promoted = (await prepare({ ...base, rotateCertificate: 'yes' }, secret, at, signIn)).secret;
      expect(promoted.certificate).toBe(secret.nextCertificate);
      expect(promoted.nextCertificate).toBeUndefined();
      // The same holds when a lapse promotes it.
      const lapsed = new Date(Date.parse(secret.certificateNotAfter!) + 1000);
      const byLapse = (await prepare({ ...base, rotateCertificate: 'yes' }, secret, lapsed)).secret;
      expect(byLapse.certificate).toBe(secret.nextCertificate);
      expect(byLapse.nextCertificate).toBeUndefined();
      // Asked for again on a later save, it is minted beside the promoted certificate.
      const later = (await prepare({ ...base, rotateCertificate: 'yes' }, promoted, at, signIn)).secret;
      expect(later.certificate).toBe(promoted.certificate);
      expect(later.nextCertificate).toBeTruthy();
    });

    it('a successor Entra refuses leaves both exactly as they were', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.certificate!)]);
      const { secret: after, expiresAt } = await prepare(base, secret, at, (s) => acquireToken(ms.fetchImpl, s, { now: at }));
      expect(after).toEqual(secret);
      expect(expiresAt).toBe(secret.certificateNotAfter);
    });

    it('an incomplete candidate mid-rotation is not asked about, and does not throw', async () => {
      const { secret, at } = await rotating();
      const { tenantId: _missing, ...incomplete } = base;
      const after = await prepare(incomplete, secret, at, async () => {
        throw new Error('must not be asked');
      });
      expect(after.secret.certificate).toBe(secret.certificate);
      expect(after.secret.nextCertificate).toBe(secret.nextCertificate);
    });

    it('a sign-in that throws, or no sign-in at all, leaves both exactly as they were', async () => {
      const { secret, at } = await rotating();
      const threw = await prepare(base, secret, at, async () => {
        throw new Error('network down');
      });
      expect(threw.secret).toEqual(secret);
      expect((await prepare(base, secret, at)).secret).toEqual(secret);
    });

    it('once the current certificate has lapsed, the successor takes its place without asking', async () => {
      const { secret } = await rotating();
      const lapsed = new Date(Date.parse(secret.certificateNotAfter!) + 1000);
      const { secret: after, expiresAt } = await prepare(base, secret, lapsed, async () => {
        throw new Error('must not be asked');
      });
      expect(after.certificate).toBe(secret.nextCertificate);
      expect(after.privateKey).toBe(secret.nextPrivateKey);
      expect(after.nextCertificate).toBeUndefined();
      expect(expiresAt).toBe(secret.nextCertificateNotAfter);
    });
  });

  describe('signing in mid-rotation', () => {
    it('the current certificate signs while it is registered; the successor is not tried', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.certificate!)]);
      expect(await acquireToken(ms.fetchImpl, secret as Microsoft365Secret, { now: at })).toMatchObject({ ok: true });
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.certificate!)]);
    });

    it('when the tenant has removed the current one, the successor signs', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.nextCertificate!)]);
      expect(await acquireToken(ms.fetchImpl, secret as Microsoft365Secret, { now: at })).toMatchObject({ ok: true });
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.certificate!), await thumbprintS256(secret.nextCertificate!)]);
    });

    it("when neither is registered, the answer is the current certificate's", async () => {
      const { secret, at } = await rotating();
      const out = await acquireToken(entra([]).fetchImpl, secret as Microsoft365Secret, { now: at });
      expect(out).toMatchObject({ ok: false, refused: false });
      expect((out as { error: string }).error).toContain('not on the app registration yet');
    });

    it("once the current certificate is unregistered, a successor that fails differently gives the answer", async () => {
      const { secret, at } = await rotating();
      let n = 0;
      const fetchImpl: FetchLike = async () => {
        const r = n++ === 0 ? entraError([700027], 401)['/oauth2/v2.0/token']! : { status: 400, body: { error: 'invalid_client', error_codes: [700016] } };
        return { ok: false, status: r.status, json: async () => r.body, text: async () => '' } as never;
      };
      const out = await acquireToken(fetchImpl, secret as Microsoft365Secret, { now: at });
      expect(n).toBe(2);
      expect(out).toMatchObject({ ok: false, refused: true });
      expect((out as { error: string }).error).toContain('no application');
    });

    it('a send whose successor cannot be reached after a 700027 throws and records the same attempt', async () => {
      const { secret, at } = await rotating();
      let n = 0;
      const fetchImpl: FetchLike = async () => {
        if (n++ === 0) {
          const r = entraError([700027], 401)['/oauth2/v2.0/token']!;
          return { ok: false, status: r.status, json: async () => r.body, text: async () => '' } as never;
        }
        throw new TypeError('network down');
      };
      const h = hostWith(secret);
      await expect(microsoft365MailSender({ fetch: fetchImpl, now: () => at }).send(h.host, conn, mail())).rejects.toThrow(
        /could not be reached: network down/,
      );
      expect(h.uses).toEqual([expect.objectContaining({ ok: false, error: 'network down' })]);
    });

    it('a refusal other than "not registered" is not retried with the successor', async () => {
      const { secret, at } = await rotating();
      const ms = microsoft(entraError([700016]));
      expect(await acquireToken(ms.fetchImpl, secret as Microsoft365Secret, { now: at })).toMatchObject({ ok: false, refused: true });
      expect(ms.calls).toHaveLength(1);
    });

    it('after the current one lapses, only the successor signs', async () => {
      const { secret } = await rotating();
      const lapsed = new Date(Date.parse(secret.certificateNotAfter!) + 1000);
      const ms = entra([await thumbprintS256(secret.certificate!), await thumbprintS256(secret.nextCertificate!)]);
      expect(await acquireToken(ms.fetchImpl, secret as Microsoft365Secret, { now: lapsed })).toMatchObject({ ok: true });
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.nextCertificate!)]);
    });
  });

  describe('what the connection shows mid-rotation', () => {
    it('the certificate route keeps the current certificate on top and adds the successor as next', async () => {
      const { secret } = await rotating();
      const cert = await microsoft365Certificate(hostWith(secret).host, conn);
      expect(new X509Certificate(cert!.pem).fingerprint.replace(/:/g, '')).toBe(cert!.thumbprint);
      expect(cert!.notAfter).toBe(secret.certificateNotAfter);
      expect(Buffer.from(cert!.next!.pem.replace(/-----[A-Z ]+-----|\n/g, ''), 'base64').toString('base64')).toBe(secret.nextCertificate);
      expect(new X509Certificate(cert!.next!.pem).fingerprint.replace(/:/g, '')).toBe(cert!.next!.thumbprint);
      expect(cert!.next!.notAfter).toBe(secret.nextCertificateNotAfter);
      // What the control plane serves is the contract's parse, which must keep `next`.
      expect(connectionCertificate.parse(cert)).toEqual(cert);
      expect(JSON.stringify(cert)).not.toContain(secret.nextPrivateKey!);

      const settled = await microsoft365Certificate(hostWith(await withCert()).host, conn);
      expect(settled).not.toHaveProperty('next');
    });

    it('the summary names both thumbprints and both ends, and no key', async () => {
      const { secret } = await rotating();
      const summary = await microsoft365CredentialSummary(hostWith(secret).host, conn);
      const field = (k: string) => summary.fields.find((f) => f.key === k)?.value;
      expect(field('nextCertificate')).toMatch(/^[0-9A-F]{40}$/);
      expect(field('nextCertificate')).not.toBe(field('certificate'));
      expect(field('nextCertificateNotAfter')).toBe(secret.nextCertificateNotAfter);
      expect(JSON.stringify(summary)).not.toContain(secret.nextPrivateKey!);
      expect(JSON.stringify(summary)).not.toContain(secret.privateKey!);
    });

    it('the probe stays ok on the current certificate and says the successor is not accepted yet — without marking the connection unhealthy', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.certificate!)], siteOk);
      const h = hostWith(secret);
      const p = await probeMicrosoft365Connection(h.host, conn, { fetch: ms.fetchImpl, now: () => at });
      expect(p.ok).toBe(true);
      expect(p.facts.find((f) => f.label === 'New certificate')?.value).toContain('not accepted yet');
      // Only the current certificate's calls are recorded as the connection's health, and all were fine.
      expect(h.uses.length).toBeGreaterThan(0);
      expect(h.uses.every((u) => u.ok)).toBe(true);
    });

    it('with the current certificate removed, the probe reports the current one and asks the successor once, unrecorded', async () => {
      const { secret, at } = await rotating();
      const [cur, nxt] = [await thumbprintS256(secret.certificate!), await thumbprintS256(secret.nextCertificate!)];
      const ms = entra([nxt], siteOk);
      const h = hostWith(secret);
      const p = await probeMicrosoft365Connection(h.host, conn, { fetch: ms.fetchImpl, now: () => at });
      // The probe is about the certificate in use, which Entra no longer has.
      expect(p).toMatchObject({ ok: false, refused: false });
      expect(p.error).toContain('not on the app registration yet');
      expect(p.facts.find((f) => f.label === 'New certificate')?.value).toContain('on the app registration');
      // One sign-in each: the current one (recorded), the successor (not).
      expect([...ms.signedWith].sort()).toEqual([cur, nxt].sort());
      expect(h.uses).toEqual([expect.objectContaining({ ok: false, status: 401 })]);
    });

    it('a second after the current certificate lapses, Test connection signs with the successor, as a send does', async () => {
      const { secret } = await rotating();
      const lapsed = new Date(Date.parse(secret.certificateNotAfter!) + 1000);
      const nxt = await thumbprintS256(secret.nextCertificate!);
      const ms = entra([nxt], siteOk);
      const h = hostWith(secret);
      const p = await probeMicrosoft365Connection(h.host, conn, { fetch: ms.fetchImpl, now: () => lapsed });
      expect(p).toMatchObject({ ok: true, accountLabel: 'Team' });
      expect(p.facts.find((f) => f.label === 'Certificate')?.value).toContain('save the connection');
      // The successor, asked once, as the probe's own (recorded, healthy) sign-in.
      expect(ms.signedWith).toEqual([nxt]);
      expect(h.uses.length).toBeGreaterThan(0);
      expect(h.uses.every((u) => u.ok)).toBe(true);
    });

    it('lapsed with a successor not uploaded, Test connection says to upload it', async () => {
      const { secret } = await rotating();
      const lapsed = new Date(Date.parse(secret.certificateNotAfter!) + 1000);
      const p = await probeMicrosoft365Connection(hostWith(secret).host, conn, { fetch: entra([]).fetchImpl, now: () => lapsed });
      expect(p).toMatchObject({ ok: false, refused: false });
      expect(p.error).toContain('not on the app registration yet');
    });

    it('a send that falls back to the successor records one sign-in, the one that decided it', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.nextCertificate!)], { '/sendMail': { status: 202, body: {} } });
      const h = hostWith(secret);
      await microsoft365MailSender({ fetch: ms.fetchImpl, now: () => at }).send(h.host, conn, mail());
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.certificate!), await thumbprintS256(secret.nextCertificate!)]);
      // The successor's token and the sendMail; the current certificate's expected 401 is not one of them.
      expect(h.uses).toHaveLength(2);
      expect(h.uses.every((u) => u.ok)).toBe(true);
    });

    it('a sign-in that fails is still recorded, once', async () => {
      const { secret, at } = await rotating();
      const h = hostWith(secret);
      await expect(
        microsoft365MailSender({ fetch: entra([]).fetchImpl, now: () => at }).send(h.host, conn, mail()),
      ).rejects.toThrow(/sign-in failed/);
      expect(h.uses).toEqual([expect.objectContaining({ ok: false, status: 401 })]);
    });

    it('the probe says when the successor is on the app registration', async () => {
      const { secret, at } = await rotating();
      const ms = entra([await thumbprintS256(secret.certificate!), await thumbprintS256(secret.nextCertificate!)], siteOk);
      const p = await probeMicrosoft365Secret(secret, { fetch: ms.fetchImpl, now: () => at });
      expect(p.ok).toBe(true);
      expect(p.facts.find((f) => f.label === 'New certificate')?.value).toContain('on the app registration');
    });

    it('a send after the current certificate lapses goes out signed with the successor', async () => {
      const { secret } = await rotating();
      const lapsed = new Date(Date.parse(secret.certificateNotAfter!) + 1000);
      const ms = entra([await thumbprintS256(secret.nextCertificate!)], { '/sendMail': { status: 202, body: {} } });
      const sender = microsoft365MailSender({ fetch: ms.fetchImpl, now: () => lapsed });
      await sender.send(hostWith(secret).host, conn, mail());
      expect(ms.signedWith).toEqual([await thumbprintS256(secret.nextCertificate!)]);
      expect(ms.calls.some((c) => c.url.endsWith('/sendMail'))).toBe(true);
    });
  });
});

describe('the SharePoint site URL', () => {
  it.each([
    ['https://acme.sharepoint.com/sites/Team', 'https://acme.sharepoint.com/sites/Team'],
    ['  https://acme.sharepoint.com/sites/Team/?web=1#top ', 'https://acme.sharepoint.com/sites/Team'],
    ['https://acme.sharepoint.com/s/Team', 'https://acme.sharepoint.com/sites/Team'],
    ['https://acme.sharepoint.com/t/Sales', 'https://acme.sharepoint.com/teams/Sales'],
    ['https://acme.sharepoint.com', 'https://acme.sharepoint.com'],
  ])('%s is the site %s', (given, site) => {
    expect(normalizeSiteUrl(given)).toEqual({ ok: true, siteUrl: site });
  });

  it.each([
    ['https://acme.sharepoint.com/:f:/s/Team/EabcDEF?e=x1', 'https://acme.sharepoint.com/sites/Team'],
    ['https://acme.sharepoint.com/:w:/t/Sales/EabcDEF', 'https://acme.sharepoint.com/teams/Sales'],
    ['https://acme.sharepoint.com/:x:/r/Shared%20Documents/a.xlsx', 'https://acme.sharepoint.com/sites/<site name>'],
  ])('a sharing link %s is refused, naming %s', (given, site) => {
    const r = normalizeSiteUrl(given);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(`not the SharePoint site's address`);
    expect(!r.ok && r.error).toContain(site);
  });

  it('refuses what is not an https URL', () => {
    expect(normalizeSiteUrl('acme.sharepoint.com/sites/Team').ok).toBe(false);
    expect(normalizeSiteUrl('http://acme.sharepoint.com/sites/Team').ok).toBe(false);
  });

  it('a save stores the normalized site, refuses a sharing link with a 422, and stores none when none is given', async () => {
    const save = (siteUrl?: string) => {
      const { siteUrl: _drop, ...rest } = base;
      return prepareMicrosoft365Candidate(siteUrl === undefined ? rest : { ...rest, siteUrl }, undefined, { now: NOW, commonName: 'Substrat test' });
    };
    expect((await save('https://acme.sharepoint.com/s/Team/')).secret.siteUrl).toBe('https://acme.sharepoint.com/sites/Team');
    await expect(save('https://acme.sharepoint.com/:f:/s/Team/EabcDEF?e=x1')).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('https://acme.sharepoint.com/sites/Team'),
    });
    expect((await save()).secret).not.toHaveProperty('siteUrl');
    expect((await save('  ')).secret).not.toHaveProperty('siteUrl');
  });
});

describe('sitePath', () => {
  it("maps a site URL onto Graph's host-and-path address", () => {
    expect(sitePath('https://acme.sharepoint.com/sites/Team/')).toBe('sites/acme.sharepoint.com:/sites/Team');
    expect(sitePath('https://acme.sharepoint.com')).toBe('sites/acme.sharepoint.com');
  });
  it('closes a site path with a colon before a path continues it, and the root site needs none', () => {
    expect(siteSegment('https://acme.sharepoint.com/sites/Team/')).toBe('sites/acme.sharepoint.com:/sites/Team:');
    expect(siteSegment('https://acme.sharepoint.com')).toBe('sites/acme.sharepoint.com');
  });
});
