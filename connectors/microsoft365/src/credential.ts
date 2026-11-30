import { z } from 'zod';
import { deriveExpiryWarning } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { normalizeSiteUrl } from './site.js';
import { Microsoft365CertificateRefusal, readSuppliedPair } from './supplied.js';
import {
  certificateMatchesKey,
  fromBase64,
  generateCertificate,
  suppliedCertificateMatchesKey,
  thumbprintS256,
  toBase64Url,
} from './x509.js';

/**
 * The stored credential — one tenant's app registration, app-only, in its own Entra directory.
 *
 * What the tenant types: the directory and application ids, the addresses it allowed the app
 * to send as (scoped in Exchange with RBAC for Applications), the SharePoint site it granted,
 * and — only if it chose a client secret over our certificate — the secret.
 *
 * What the platform adds (`prepareMicrosoft365Candidate`): with no client secret, a keypair and
 * a self-signed certificate generated for THIS connection. The private key is sealed with the
 * rest of the secret and never leaves the platform; the tenant downloads the certificate.
 *
 * Or (#3281) a keypair the OWNER generated, whose certificate their Entra admin already uploaded:
 * checked, then sealed in the same fields a generated pair is, with `certificateSupplied: 'yes'`
 * saying the current pair is theirs. The platform never rotates a supplied pair.
 *
 * While a certificate is being rotated, a second keypair — the `next*` fields — sits beside the
 * current one until the tenant has uploaded it (see `prepareMicrosoft365Candidate`). A successor
 * is always one the platform generated.
 */
export const microsoft365Secret = z.object({
  tenantId: z.string().trim().min(1),
  clientId: z.string().trim().min(1),
  /** Comma- or whitespace-separated addresses. */
  senders: z.string().trim().min(1),
  /**
   * The SharePoint site the channel-folder sync reads (optional — a connection that only
   * sends mail names none). Normalized on save (`normalizeSiteUrl`); a sharing link stored before
   * that still parses, and the probe refuses it in words the owner can act on.
   */
  siteUrl: z.string().trim().url().optional(),
  clientSecret: z.string().optional(),
  /**
   * When the client secret ends, as the owner read it off Entra (the secret itself carries no
   * end, and Entra does not tell an app-only caller). ISO 8601, the start of that day in UTC.
   * Platform-written from {@link CLIENT_SECRET_EXPIRY_FIELD}; absent when nobody gave it.
   */
  clientSecretExpiresAt: z.string().optional(),
  privateKey: z.string().optional(),
  certificate: z.string().optional(),
  certificateNotAfter: z.string().optional(),
  /** #3281: the current pair is the owner's own, not the platform's. Only ever `'yes'`, or absent. */
  certificateSupplied: z.literal('yes').optional(),
  nextPrivateKey: z.string().optional(),
  nextCertificate: z.string().optional(),
  nextCertificateNotAfter: z.string().optional(),
});
export type Microsoft365Secret = z.infer<typeof microsoft365Secret>;

/** The fields only the platform may write — never accepted from a caller's candidate. */
const GENERATED = [
  'clientSecretExpiresAt',
  'privateKey',
  'certificate',
  'certificateNotAfter',
  'certificateSupplied',
  'nextPrivateKey',
  'nextCertificate',
  'nextCertificateNotAfter',
] as const;

/**
 * The candidate field that asks for a new certificate now, ahead of the window. `'yes'` asks;
 * anything else, or absence, does not. It is an instruction, never stored.
 */
export const ROTATE_FIELD = 'rotateCertificate';

/**
 * #3281: the candidate field that says how the connection signs in — one of {@link SIGN_IN_METHODS}.
 * An instruction, never stored. Absent, the method is read off the candidate and the stored
 * credential as before it existed: a client secret signs in with it, a supplied pair with that
 * pair, a stored supplied pair is kept, and anything else gets a platform-generated certificate.
 */
export const SIGN_IN_FIELD = 'signInWith';
export const SIGN_IN_METHODS = ['client-secret', 'certificate', 'own-certificate'] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/**
 * #3281: the candidate fields carrying the owner's own pair — the private key (PEM, PKCS#8 or
 * PKCS#1, or a binary key's base64) and the certificate (PEM, or a DER `.cer`'s base64). Read
 * once by `prepareMicrosoft365Candidate`, never stored under these names, never echoed.
 */
export const OWN_KEY_FIELD = 'ownPrivateKey';
export const OWN_CERTIFICATE_FIELD = 'ownCertificate';

/**
 * The candidate field carrying the date a client secret expires, as Entra shows it (`YYYY-MM-DD`).
 * Optional; read into `clientSecretExpiresAt` and the connection's expiry, never stored as given.
 */
export const CLIENT_SECRET_EXPIRY_FIELD = 'clientSecretExpiresOn';

/** How long before the current certificate's end a save mints its successor. */
export const ROTATION_WINDOW_DAYS = 30;

export const LOGIN_BASE = 'https://login.microsoftonline.com';
export const GRAPH_BASE = 'https://graph.microsoft.com';

export function sendersOf(secret: Pick<Microsoft365Secret, 'senders'>): string[] {
  return secret.senders
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export type AuthMethod = 'certificate' | 'client-secret';
export const authMethodOf = (s: Microsoft365Secret): AuthMethod =>
  s.clientSecret?.trim() ? 'client-secret' : 'certificate';

/** #3281: does the connection sign in with a certificate the owner supplied (not one the platform made)? */
export const isSuppliedCertificate = (s: Pick<Microsoft365Secret, 'clientSecret' | 'certificateSupplied'>): boolean =>
  !s.clientSecret?.trim() && s.certificateSupplied === 'yes';

/**
 * Finish a candidate credential on the platform side, before it is probed and sealed.
 *
 * - A client secret: stored as given, and any generated key material dropped — with the
 *   connection's expiry the secret's end when the owner gave one, else cleared (`null`), since
 *   the certificate it described is gone.
 * - A certificate: the key is the platform's. A rotation that changes only the tenant's
 *   fields (a new sender, a corrected site) keeps the stored keypair, so the certificate the
 *   tenant already uploaded keeps working; a connection that has none, whose certificate
 *   has lapsed, or whose certificate is malformed or not its key's, gets a new one.
 *
 * Key material in the candidate's stored fields is always discarded: a caller cannot write the
 * key the platform keeps. The one way a key comes in from outside is the owner's own pair (#3281),
 * through {@link OWN_KEY_FIELD} and {@link OWN_CERTIFICATE_FIELD}, read and checked here.
 *
 * **The sign-in method** ({@link SIGN_IN_FIELD}) picks one of three:
 *
 * - `'client-secret'` — as above. Left empty, the stored secret is kept (a save that corrects a
 *   sender does not need it retyped); with none stored, refused. Its end, when the owner gives
 *   it ({@link CLIENT_SECRET_EXPIRY_FIELD}, read off Entra), is the connection's expiry; a new
 *   secret without one clears it, since the date described the old secret.
 * - `'own-certificate'` — the owner's pair, checked by `readSuppliedPair` (an unencrypted RSA key
 *   of 2048 bits or more, its certificate unexpired) and stored in the current slot, marked
 *   supplied; any pending successor is dropped. With no pair given, the stored supplied pair is
 *   kept, so a save that only corrects a sender leaves it alone; with none stored, refused.
 * - `'certificate'` — the platform's. Switching from a supplied pair goes through the successor
 *   slot: the supplied certificate keeps signing while a generated one waits beside it, promoted
 *   once Entra accepts it, so mail does not stop while the tenant uploads it.
 *
 * Absent, the method is read from what the candidate holds, then from what the stored credential
 * holds: a client secret given, a supplied pair given, a client secret stored, a supplied pair
 * stored (unless a switch to a generated one is under way), else the platform's certificate. An
 * empty client secret no longer switches a client-secret connection to a certificate by
 * itself: that takes `'certificate'`, named.
 *
 * **A supplied certificate is never rotated by the platform**: no window, no rotate flag, mints a
 * successor beside it. Only an explicit `'certificate'` does, and that is the switch above. The
 * owner replaces it with a new pair of theirs, and is warned of its end like any other.
 *
 * **Rotation** puts a second keypair beside the first, so mail never stops while the tenant
 * swaps certificates:
 *
 * - A save within {@link ROTATION_WINDOW_DAYS} days of the current certificate's end, or one that
 *   asks for it ({@link ROTATE_FIELD}), mints the successor beside it. The current one keeps
 *   signing, and the connection's expiry stays the current one's: that is the deadline.
 * - A later save signs in with the successor (`signIn`). If Entra accepts it, the tenant has
 *   uploaded it: it becomes the current certificate and the old key is dropped. If Entra does not
 *   accept it, or cannot be asked, both stay as they are. The successor's failure never touches
 *   the current one.
 * - Once the current certificate has lapsed, the successor is all that is left and takes its
 *   place.
 * - A successor already pending is kept, not re-minted, even when rotation is asked for again:
 *   the tenant may have downloaded it already. And the save that promotes one mints no new one,
 *   even with rotation asked for: a successor to the promoted certificate waits for a later save.
 */
export async function prepareMicrosoft365Candidate(
  candidate: Record<string, string>,
  previous: Record<string, string> | undefined,
  opts: {
    now: Date;
    commonName: string;
    /** Signs in with a credential. Without it, a pending successor is kept but never promoted on a save. */
    signIn?: (secret: Microsoft365Secret) => Promise<TokenOutcome>;
  },
): Promise<{ secret: Record<string, string>; expiresAt: string | null }> {
  const secret = { ...candidate };
  // The site is checked before anything else: a sharing link is a 422 in words the owner can act on,
  // never Graph's `Resource not found for the segment ':f:'` after the save.
  if (secret.siteUrl !== undefined) {
    if (secret.siteUrl.trim() === '') delete secret.siteUrl;
    else {
      const site = normalizeSiteUrl(secret.siteUrl);
      if (!site.ok) throw new Microsoft365CertificateRefusal(site.error);
      secret.siteUrl = site.siteUrl;
    }
  }
  const rotate = secret[ROTATE_FIELD] === 'yes';
  const asked = secret[SIGN_IN_FIELD];
  const ownKey = secret[OWN_KEY_FIELD] ?? '';
  const ownCertificate = secret[OWN_CERTIFICATE_FIELD] ?? '';
  const secretExpiry = secret[CLIENT_SECRET_EXPIRY_FIELD]?.trim() ?? '';
  for (const k of [ROTATE_FIELD, SIGN_IN_FIELD, OWN_KEY_FIELD, OWN_CERTIFICATE_FIELD, CLIENT_SECRET_EXPIRY_FIELD, ...GENERATED]) {
    delete secret[k];
  }
  if (asked !== undefined && !(SIGN_IN_METHODS as readonly string[]).includes(asked)) {
    throw new Microsoft365CertificateRefusal(`unknown sign-in method: choose one of ${SIGN_IN_METHODS.join(', ')}`);
  }
  const givenSecret = secret.clientSecret?.trim() ? secret.clientSecret : undefined;
  const storedSecret = previous?.clientSecret?.trim() ? previous.clientSecret : undefined;
  const ownGiven = ownKey.trim() !== '' || ownCertificate.trim() !== '';

  // The method named, or else the one the candidate or the stored credential holds (#3281).
  const method: SignInMethod =
    (asked as SignInMethod | undefined) ??
    (givenSecret
      ? 'client-secret'
      : ownGiven
        ? 'own-certificate'
        : storedSecret
          ? 'client-secret'
          : previous?.certificateSupplied === 'yes' && !previous.nextCertificate
            ? 'own-certificate'
            : 'certificate');

  if (method === 'client-secret') {
    // Left empty, the stored secret is kept — and with it the end it was given, unless a new one is.
    const clientSecret = givenSecret ?? storedSecret;
    if (!clientSecret) throw new Microsoft365CertificateRefusal('to sign in with a client secret, give the client secret');
    const expiresAt = secretExpiry
      ? clientSecretExpiryOf(secretExpiry)
      : givenSecret
        ? undefined
        : previous?.clientSecretExpiresAt;
    // Entra does not report a client secret's end to an app-only caller: it is what the owner gave, or none.
    return {
      secret: { ...secret, clientSecret, ...(expiresAt ? { clientSecretExpiresAt: expiresAt } : {}) },
      expiresAt: expiresAt ?? null,
    };
  }
  delete secret.clientSecret;

  let [current, next] = await Promise.all([
    storedKeypair(previous, 'current', opts.now),
    storedKeypair(previous, 'next', opts.now),
  ]);

  // The owner's own pair (#3281). Kept as the only pair: a successor is the platform's, and the
  // owner has chosen theirs.
  if (method === 'own-certificate') {
    if (ownGiven) {
      const pair = await readSuppliedPair(ownKey, ownCertificate, opts.now);
      const own: Keypair = { ...pair, supplied: true };
      return { secret: { ...secret, ...slot(own, 'current') }, expiresAt: own.notAfter };
    }
    if (current?.supplied) return { secret: { ...secret, ...slot(current, 'current') }, expiresAt: current.notAfter };
    // The method is the stored one even once its certificate has lapsed: a save never swaps the
    // owner's certificate for a generated one unasked, so it says what to do instead.
    const end = previous?.certificateSupplied === 'yes' ? previous.certificateNotAfter : undefined;
    if (end && !(Date.parse(end) > opts.now.getTime())) {
      throw new Microsoft365CertificateRefusal(
        `the certificate you supplied expired on ${end.slice(0, 10)}: give a new private key and certificate, or choose a platform-generated certificate`,
      );
    }
    throw new Microsoft365CertificateRefusal(
      'to sign in with your own certificate, give both the private key and the certificate — this connection holds none of yours to keep',
    );
  }

  let promoted = false;
  if (!current && next) {
    current = next;
    next = undefined;
    promoted = true;
  } else if (current && next && opts.signIn) {
    // An incomplete candidate cannot sign in; the probe after this refuses it, so promotion just waits.
    const asNext = microsoft365Secret.safeParse({ ...secret, ...slot(next, 'current') });
    const outcome = asNext.success ? await opts.signIn(asNext.data).catch(() => undefined) : undefined;
    if (outcome?.ok) {
      current = next;
      next = undefined;
      promoted = true;
    }
  }
  if (!current) {
    current = await mint(opts);
  } else if (!promoted && !next && (current.supplied || rotate || rotationDue(current.notAfter, opts.now))) {
    // Not on the save that promoted: the certificate it switched to is the one the tenant just
    // uploaded, so a successor to it is only asked for on a later save. A supplied current one is
    // here only because the platform's certificate was asked for (#3281): the switch is its successor.
    next = await mint(opts);
  }
  return {
    secret: { ...secret, ...slot(current, 'current'), ...(next ? slot(next, 'next') : {}) },
    expiresAt: current.notAfter,
  };
}

/** A client secret's end as the owner typed it (`YYYY-MM-DD`): the start of that day, UTC. */
function clientSecretExpiryOf(date: string): string {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : undefined;
  if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date) {
    throw new Microsoft365CertificateRefusal("the client secret's end date must be a date, YYYY-MM-DD, as Entra shows it");
  }
  return at.toISOString();
}

/** Is the certificate ending at `notAfter` within the rotation window at `now`? Inclusive. */
const rotationDue = (notAfter: string, now: Date): boolean =>
  deriveExpiryWarning(notAfter, now, ROTATION_WINDOW_DAYS) !== null;

interface Keypair {
  privateKey: string;
  certificate: string;
  notAfter: string;
  /** #3281: the owner's own pair. Only ever in the current slot. */
  supplied?: true;
}

const FIELDS = {
  current: { privateKey: 'privateKey', certificate: 'certificate', notAfter: 'certificateNotAfter' },
  next: { privateKey: 'nextPrivateKey', certificate: 'nextCertificate', notAfter: 'nextCertificateNotAfter' },
} as const;

/**
 * A stored keypair, kept only while it is unexpired AND its certificate reads as the certificate of
 * its key; one that does not (#2189: a non-minimal serial) is treated as absent, so the connection
 * heals on its next save.
 */
async function storedKeypair(
  stored: Record<string, string> | undefined,
  which: keyof typeof FIELDS,
  now: Date,
): Promise<Keypair | undefined> {
  const f = FIELDS[which];
  const privateKey = stored?.[f.privateKey];
  const certificate = stored?.[f.certificate];
  const notAfter = stored?.[f.notAfter];
  if (!privateKey || !certificate || !notAfter) return undefined;
  if (!(Date.parse(notAfter) > now.getTime())) return undefined;
  // A supplied pair is held to being the owner's key and its certificate, not to the shape the
  // platform mints (another issuer, another signature algorithm, extensions are all theirs).
  const supplied = which === 'current' && stored?.certificateSupplied === 'yes';
  const matches = supplied
    ? await suppliedCertificateMatchesKey(certificate, privateKey)
    : await certificateMatchesKey(certificate, privateKey);
  if (!matches) return undefined;
  return { privateKey, certificate, notAfter, ...(supplied ? { supplied: true as const } : {}) };
}

function slot(k: Keypair, which: keyof typeof FIELDS): Record<string, string> {
  const f = FIELDS[which];
  return {
    [f.privateKey]: k.privateKey,
    [f.certificate]: k.certificate,
    [f.notAfter]: k.notAfter,
    ...(which === 'current' && k.supplied ? { certificateSupplied: 'yes' } : {}),
  };
}

async function mint(opts: { now: Date; commonName: string }): Promise<Keypair> {
  const minted = await generateCertificate({ commonName: opts.commonName, now: opts.now });
  return { privateKey: minted.privateKey, certificate: minted.certificate, notAfter: minted.notAfter };
}

/**
 * The credential signing with the successor only — what checks whether the tenant uploaded it.
 * `undefined` when no rotation is under way, or the credential signs in with a client secret.
 */
export function withNextOnly(secret: Microsoft365Secret): Microsoft365Secret | undefined {
  // The successor is always the platform's, so the current pair's supplied mark does not carry over.
  const { nextPrivateKey, nextCertificate, nextCertificateNotAfter, certificateSupplied: _supplied, ...rest } = secret;
  if (authMethodOf(secret) !== 'certificate' || !nextPrivateKey || !nextCertificate || !nextCertificateNotAfter) {
    return undefined;
  }
  return {
    ...rest,
    ...slot({ privateKey: nextPrivateKey, certificate: nextCertificate, notAfter: nextCertificateNotAfter }, 'current'),
  };
}

/** What a token request came back with. */
export type TokenOutcome =
  | { ok: true; accessToken: string }
  | {
      ok: false;
      /** Entra refused the credential for good (wrong ids, a bad secret) — not "try later". */
      refused: boolean;
      error: string;
      /** Entra says the assertion's key is not on the app registration (AADSTS700027). */
      notRegistered?: true;
    };

/**
 * An app-only Graph token for this credential (client credentials grant).
 *
 * With a certificate, the client assertion is a PS256 JWT naming the key by its `x5t#S256`
 * thumbprint, as Entra specifies for certificate credentials.
 *
 * During a rotation the current certificate signs. The successor signs only when the current one
 * has lapsed, or when Entra says the current one is not on the app registration (the tenant
 * removed it after uploading the successor). Then the successor's answer is the answer, success or
 * not: the current certificate is known to be unusable, so what blocks the sign-in is whatever the
 * successor met (not uploaded either reads the same; a network error reads as one). It is also the
 * attempt a send records, so the health log and the error agree.
 */
export async function acquireToken(
  fetchImpl: FetchLike,
  secret: Microsoft365Secret,
  opts: { loginBase?: string; now: Date },
): Promise<TokenOutcome> {
  const next = withNextOnly(secret);
  const signing = signingCredential(secret, opts.now);
  if (!next || signing !== secret) return requestToken(fetchImpl, signing, opts);
  const first = await requestToken(fetchImpl, secret, opts);
  if (first.ok || !first.notRegistered) return first;
  return requestToken(fetchImpl, next, opts);
}

/**
 * The credential that signs at `now`: the successor once the current certificate has lapsed,
 * otherwise the credential as stored. A caller tells which it got by
 * identity: anything but `secret` itself is the successor.
 */
export function signingCredential(secret: Microsoft365Secret, now: Date): Microsoft365Secret {
  const next = withNextOnly(secret);
  const lapsed = secret.certificateNotAfter !== undefined && !(Date.parse(secret.certificateNotAfter) > now.getTime());
  return next && lapsed ? next : secret;
}

/**
 * One token request with exactly this credential's current certificate (or client secret) — no
 * fallback to a successor. What the probe asks, since it reports on the current certificate and
 * judges the successor on its own.
 */
export async function requestToken(
  fetchImpl: FetchLike,
  secret: Microsoft365Secret,
  opts: { loginBase?: string; now: Date },
): Promise<TokenOutcome> {
  const loginBase = opts.loginBase ?? LOGIN_BASE;
  const endpoint = `${loginBase}/${encodeURIComponent(secret.tenantId)}/oauth2/v2.0/token`;
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: secret.clientId,
    scope: `${GRAPH_BASE}/.default`,
  });
  if (authMethodOf(secret) === 'client-secret') {
    form.set('client_secret', secret.clientSecret!.trim());
  } else {
    if (!secret.privateKey || !secret.certificate) {
      return { ok: false, refused: true, error: 'no client secret and no certificate is stored for this connection' };
    }
    form.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    form.set('client_assertion', await clientAssertion(secret, endpoint, opts.now));
  }
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  } catch (e) {
    return { ok: false, refused: false, error: `Microsoft sign-in could not be reached: ${errorText(e)}` };
  }
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    error?: string;
    error_description?: string;
    error_codes?: number[];
  };
  if (res.ok && body.access_token) return { ok: true, accessToken: body.access_token };
  const refused = classifyTokenError(res.status, body);
  // The generated certificate's advice is to download it here; the owner's own one (#3281) is
  // theirs to have uploaded, and there is nothing here to download that they do not hold. And it is
  // a refusal, not "not yet": the owner gives a pair whose certificate Entra already holds, so one it
  // does not hold is the wrong pair or the wrong app, and saving it must not replace a working
  // credential. A generated certificate stays "not yet", since it cannot be uploaded before the save.
  if (refused.notRegistered && isSuppliedCertificate(secret)) {
    return {
      ...refused,
      refused: true,
      error:
        'your certificate is not on this app registration — have it uploaded under Certificates & secrets ' +
        '(the thumbprint Entra shows should match the one here), then save or test the connection again',
    };
  }
  return refused;
}

/** AADSTS700027: the assertion's key is not registered on the app (or not yet propagated). */
const KEY_NOT_REGISTERED = 700027;

/**
 * Entra's refusals, sorted by what the person connecting can do about them.
 *
 * The one that matters most is the certificate not being on the app registration yet: the
 * connection is saved BEFORE the tenant can upload the certificate (they need it from us), so
 * that answer must read as "not yet", never as a refusal that blocks saving.
 */
export function classifyTokenError(
  status: number,
  body: { error?: string; error_description?: string; error_codes?: number[] },
): TokenOutcome & { ok: false } {
  const codes = new Set(body.error_codes ?? []);
  const said = firstLine(body.error_description) ?? body.error ?? `HTTP ${status}`;
  if (status >= 500) return { ok: false, refused: false, error: `Microsoft sign-in is unavailable (${said})` };
  if (codes.has(KEY_NOT_REGISTERED)) {
    return {
      ok: false,
      refused: false,
      notRegistered: true,
      error:
        'the certificate is not on the app registration yet — download it here, upload it under ' +
        'Certificates & secrets, then test the connection again',
    };
  }
  // AADSTS700016: no such application in this directory. AADSTS90002 / 900023: no such directory.
  if (codes.has(700016)) return { ok: false, refused: true, error: `no application with this client id in the directory (${said})` };
  if (codes.has(90002) || codes.has(900023)) return { ok: false, refused: true, error: `no such directory (${said})` };
  // AADSTS7000215 / 7000222: the client secret is wrong / has expired.
  if (codes.has(7000215)) return { ok: false, refused: true, error: 'the client secret is not valid for this application' };
  if (codes.has(7000222)) return { ok: false, refused: true, error: 'the client secret has expired — create a new one' };
  return { ok: false, refused: status === 400 || status === 401, error: said };
}

async function clientAssertion(secret: Microsoft365Secret, audience: string, now: Date): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  const header = { alg: 'PS256', typ: 'JWT', 'x5t#S256': await thumbprintS256(secret.certificate!) };
  const claims = {
    aud: audience,
    iss: secret.clientId,
    sub: secret.clientId,
    jti: crypto.randomUUID(),
    nbf: iat,
    iat,
    exp: iat + 300,
  };
  const enc = (o: object) => toBase64Url(new TextEncoder().encode(JSON.stringify(o)));
  const signingInput = `${enc(header)}.${enc(claims)}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    fromBase64(secret.privateKey!),
    { name: 'RSA-PSS', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    { name: 'RSA-PSS', saltLength: 32 },
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

const firstLine = (s: string | undefined) => s?.split(/\r?\n/)[0]?.trim() || undefined;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
