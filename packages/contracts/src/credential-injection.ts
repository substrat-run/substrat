import { z } from 'zod';
import { connectionProvider } from './connections.js';
import { credentialBinding } from './credential-binding.js';

/**
 * Credential injection in the fence (broker RFC §8.2–8.3, Track D, #3476; D-81).
 *
 * App code that needs a connection's credential on a request does not hold it. It names the
 * credential by reference, in {@link CREDENTIAL_REF_HEADER}, and the fence — the platform's
 * outbound worker, `apps/vertical-egress` — asks a resolver for the value with the caller the
 * router set on the dispatch (never one the request claims), checks the field's D-81 binding
 * against the request's host, method and path, removes the reference, adds the value the way the
 * resolver says, and sends it. The value is never in the app's request, its response, a log line
 * or a meter point.
 *
 * What it covers is what §8.3 says: a credential sent as it is, as a bearer token or one header, alone or
 * behind its login (`<login>:<secret>`), or in the one member of a JSON body its connector declares.
 * A signed request, a JWT client assertion, mTLS or an OAuth refresh needs the platform to run the
 * scheme, and is not offered here.
 *
 * Opt-in and off by default: the fence reads the reference only behind its `CREDENTIAL_INJECTION`
 * switch, and only with a resolver bound. With either missing a request is sent as it always was,
 * reference header and all; the header names a credential and carries none of it, so a request
 * that bypasses the fence (a Durable Object's own fetch) sends no secret, only a name.
 */

/** The request header that names the credential to inject. A reference, never a value. */
export const CREDENTIAL_REF_HEADER = 'x-substrat-credential';

/** The most a reference header may hold. */
export const CREDENTIAL_REF_MAX_LENGTH = 512;

/**
 * Which credential: the connector's provider, the secret field, and, for a provider keyed per
 * account, the account. The tenant, app and scope are never part of it: the fence takes those from
 * the dispatch, so a request cannot name another tenant's connection.
 */
export const credentialRef = z
  .object({
    provider: connectionProvider,
    field: z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier'),
    account: z.string().min(1).max(200).optional(),
  })
  .strict();
export type CredentialRef = z.infer<typeof credentialRef>;

/** The header value for a reference: what app code (or the SDK that wraps it) sets. */
export function credentialRefHeader(ref: CredentialRef): string {
  return JSON.stringify(credentialRef.parse(ref));
}

/** The reference a header names, or `null` when it is not one. */
export function parseCredentialRef(value: string): CredentialRef | null {
  if (value.length === 0 || value.length > CREDENTIAL_REF_MAX_LENGTH) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  const parsed = credentialRef.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Headers a credential is never injected into: those that frame the request or address it, the
 * ones that carry another party's state, and the platform's own.
 */
const UNINJECTABLE_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'connection',
  'content-length',
  'content-type',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'keep-alive',
  'proxy-authorization',
  'cookie',
  'forwarded',
  'traceparent',
  'tracestate',
]);

const injectableHeaderName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'a header name is lowercase letters, digits and dashes')
  .refine((n) => !UNINJECTABLE_HEADERS.has(n) && !n.startsWith('x-substrat-') && !n.startsWith('cf-'), 'a credential is never injected into that header');

/**
 * How the value rides on the request, which the connector declares and the resolver answers with;
 * app code never chooses it. `bearer`: `Authorization: Bearer <value>`. `header`: the value alone,
 * in the named header. Either replaces a header of that name the request already carried.
 */
const bearerScheme = z.object({ as: z.literal('bearer') }).strict();
const headerScheme = z.object({ as: z.literal('header'), name: injectableHeaderName }).strict();
export const credentialInjectionScheme = z.discriminatedUnion('as', [bearerScheme, headerScheme]);
export type CredentialInjectionScheme = z.infer<typeof credentialInjectionScheme>;

/**
 * A secret that rides beside a login, as `<login>:<secret>` in one header. `login` names the
 * connector's own field holding the login, which is not secret (`verticalConnectorDeclaration` holds it to
 * that). `plain` sends the pair as it is; `basic` sends HTTP Basic, `Basic ` and the pair's base64.
 *
 * A declaration only: the resolver joins the two stored values ({@link pairedCredential}) and answers the
 * result as a `header` scheme, so the fence reads no scheme of its own for it.
 */
const pairScheme = z
  .object({
    as: z.literal('pair'),
    name: injectableHeaderName,
    login: z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier'),
    encoding: z.enum(['plain', 'basic']),
  })
  .strict();
export type CredentialPairScheme = z.infer<typeof pairScheme>;

/**
 * The header value of a login and its secret, or why there is none, naming neither value. A login holding
 * a colon is refused: the receiver splits at the first one and would read another login and another
 * secret. So is a control character, which base64 would otherwise hide from the check on a header's value.
 */
export function pairedCredential(encoding: CredentialPairScheme['encoding'], login: string, secret: string): { ok: true; value: string } | { ok: false; problem: string } {
  if (login.includes(':')) return { ok: false, problem: 'the login holds a colon, which ends the login in a login:secret pair' };
  const pair = `${login}:${secret}`;
  if (/[\u0000-\u001f\u007f]/.test(pair)) return { ok: false, problem: 'the login or the secret holds a control character' };
  if (encoding === 'plain') return { ok: true, value: pair };
  let bytes = '';
  for (const b of new TextEncoder().encode(pair)) bytes += String.fromCharCode(b);
  return { ok: true, value: `Basic ${btoa(bytes)}` };
}

/** The most a JSON body may hold that a credential is placed in: a sign-in's, never a document. */
export const CREDENTIAL_BODY_MAX_BYTES = 64 * 1024;

const credentialBodyEncoding = z.enum(['plain', 'base64']);
export type CredentialBodyEncoding = z.infer<typeof credentialBodyEncoding>;

/** What app code writes in a JSON body where the credential goes, in the encoding the provider takes there. A name, never a value. */
export function credentialBodyMarker(encoding: CredentialBodyEncoding): string {
  return `substrat-credential:${encoding}`;
}

/**
 * A secret a provider takes in a request's JSON body, as a sign-in does. `member` is the path of names to
 * the one member it goes in, and `encodings` how a request may ask for it there: as typed, or the base64
 * of its UTF-8 bytes. The request names the field in {@link CREDENTIAL_REF_HEADER} as for any other, and
 * holds {@link credentialBodyMarker} at that member. The member is the connector's to declare, so app code
 * cannot have the value written where the provider would show it back, such as a user name.
 */
const jsonScheme = z
  .object({
    as: z.literal('json'),
    member: z.array(z.string().min(1).max(100)).min(1).max(4),
    encodings: z.array(credentialBodyEncoding).min(1).max(2).refine((es) => new Set(es).size === es.length, 'an encoding is named once'),
  })
  .strict();
export type CredentialJsonScheme = z.infer<typeof jsonScheme>;

/** How the fence is told to send a value: in a header, or in the declared member of a JSON body. */
export const credentialResolutionScheme = z.discriminatedUnion('as', [bearerScheme, headerScheme, jsonScheme]);

/**
 * #4315 (`docs/rfc/source-item-presign.md` §17): a field the platform SIGNS with and sends on no request,
 * SigV4's access key id, secret and session token. Like any `injectAs`, it keeps the value from the
 * connector's code on every call (D-91); unlike a header scheme, the fence never injects it, since the
 * key never travels: the platform signs each request with it and only the signature leaves. Such a
 * field is sent nowhere (`sentTo: { hosts: [] }`), and the connector names it in `presign.signing`.
 */
export const platformSignedField = z.object({ as: z.literal('sigv4') }).strict();

/** What a connector's field may declare as `injectAs`: a header scheme the fence injects, a pair the resolver joins into one, a member of a JSON body, or a key the platform signs with. */
export const connectorFieldInjection = z.discriminatedUnion('as', [bearerScheme, headerScheme, pairScheme, jsonScheme, platformSignedField]);
export type ConnectorFieldInjection = z.infer<typeof connectorFieldInjection>;

/** The header a scheme writes, and its value. */
export function injectedHeader(scheme: CredentialInjectionScheme, value: string): { name: string; value: string } {
  return scheme.as === 'bearer' ? { name: 'authorization', value: `Bearer ${value}` } : { name: scheme.name, value };
}

/**
 * The most a sealed candidate ({@link credentialResolutionCaller}) may hold. It rides in the dispatch's
 * parameters, so it is bounded; a credential that seals longer is not tried, and the tenant is told.
 */
export const CREDENTIAL_CANDIDATE_MAX_LENGTH = 32_768;

/** A credential a person typed and nobody stored, sealed by the control plane: opaque to everyone else. */
export const credentialCandidateToken = z.string().min(1).max(CREDENTIAL_CANDIDATE_MAX_LENGTH);

/**
 * Who is asking, as the router set it on the dispatch: a scope of the app, or, for a connection-level
 * connector call (`probe`, `sweep-connection`), which serves no scope, the one connection the call was
 * made for, or, for the trial of a typed credential (`probe-candidate`), which no connection holds yet,
 * that credential sealed. Exactly one of the three: a caller naming two is refused.
 */
export const credentialResolutionCaller = z.union([
  z.object({ vertical: z.string().min(1).max(200), tenantId: z.string().min(1).max(200), scopeId: z.string().min(1).max(200) }).strict(),
  z.object({ vertical: z.string().min(1).max(200), tenantId: z.string().min(1).max(200), connectionId: z.string().min(1).max(200) }).strict(),
  z.object({ vertical: z.string().min(1).max(200), tenantId: z.string().min(1).max(200), candidate: credentialCandidateToken }).strict(),
  /**
   * #2614: a call an outside connector's release makes for one connection, as the control plane named
   * it on the dispatch (`outsideConnectorEgressCall`): the release's provider and digest beside it, so
   * the resolver answers only while that connection still selects that release.
   */
  z
    .object({
      outsideConnector: z.object({ provider: connectionProvider, digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
      vertical: z.string().min(1).max(200),
      tenantId: z.string().min(1).max(200),
      connectionId: z.string().min(1).max(200),
    })
    .strict(),
]);
export type CredentialResolutionCaller = z.infer<typeof credentialResolutionCaller>;

/**
 * No control character, so a value that could end a header line is never sent. In a header, no leading or
 * trailing space either, which its value loses on the way (`Headers.set` strips it), so the value
 * sent would not be the value stored. Refused, never trimmed.
 */
const injectableValue = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[^\u0000-\u001f\u007f]+$/, 'a credential to inject holds no control character');

/**
 * The resolver's answer. `ok`: the value, the field's D-81 binding and how to inject it. Otherwise
 * the status the fence answers with and a reason it may show the app, which names no value.
 */
export const credentialResolution = z.discriminatedUnion('ok', [
  z
    .object({ ok: z.literal(true), value: injectableValue, binding: credentialBinding, scheme: credentialResolutionScheme })
    .strict()
    .refine((r) => r.scheme.as === 'json' || (!r.value.startsWith(' ') && !r.value.endsWith(' ')), 'a credential to inject has no leading or trailing space, which a header would drop'),
  z.object({ ok: z.literal(false), status: z.number().int().min(400).max(599), reason: z.string().min(1).max(600) }).strict(),
]);
export type CredentialResolution = z.infer<typeof credentialResolution>;

/**
 * The fence's port to whoever holds the sealed credential (the control plane, where it is stored).
 * Arguments are `unknown` because the resolver parses them: the fence is not where a caller is
 * decided to be valid. The resolver checks that the caller's app and tenant own a live connection
 * for the reference, and answers its binding with the value.
 */
export interface CredentialResolver {
  resolve(caller: unknown, ref: unknown): Promise<unknown>;
}

