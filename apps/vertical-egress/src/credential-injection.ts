/**
 * Credential injection in the fence (broker RFC §8.2–8.3, Track D, #3476; D-81).
 *
 * This worker is the only place a credential is added to a request. App code names a credential
 * by reference (`x-substrat-credential`), never holds it; here the reference is resolved with the
 * caller the router set on the dispatch, the field's D-81 binding is checked against the request's
 * host, method and path, the reference is removed and the value is added as the connector declares.
 * The value is never logged, metered, put in a refusal or handed back. One placed in a JSON body
 * (`credential-body.ts`) is looked for in the answer too, which is withheld when it repeats it.
 *
 * **Off by default, and off means untouched.** Only `CREDENTIAL_INJECTION=on` makes this worker
 * read the reference header at all; otherwise every request is judged and sent exactly as before,
 * the header with it (it names a credential and carries none of it). With the switch on, a resolver
 * must be bound as `CREDENTIALS`; until one is, a request asking for injection is refused, never
 * sent bare.
 *
 * The resolver is the control plane's `CredentialResolverCalls` entrypoint (control-plane-api's
 * `resolveInjectedCredential`), behind its own `CREDENTIAL_RESOLVER` switch; every environment binds it
 * here as `CREDENTIALS` (wrangler.jsonc). The scheme is the connector field's own `injectAs`. On a call through the egress
 * gate (`fenceGatedCall`) only on its trusted path, for the caller the directory confirmed (D-91), and never otherwise:
 * the tenant such a call claims is not the platform's.
 */
import {
  CREDENTIAL_REF_HEADER,
  credentialBindingAdmits,
  credentialResolution,
  injectedHeader,
  parseCredentialRef,
  type CredentialRef,
  type CredentialResolutionCaller,
  type CredentialResolver,
  type ErrorCode,
} from '@substrat-run/contracts';

import { answerWithoutCredential, fillCredentialBody } from './credential-body.js';

export interface InjectionEnv {
  /** `on` turns injection on. Anything else, or absent: off, and the reference header is never read. */
  CREDENTIAL_INJECTION?: string;
  /** The holder of the sealed credentials, as an RPC binding. Not bound in any environment yet. */
  CREDENTIALS?: CredentialResolver;
}

/** The dispatch's caller, as the router set it (`OUTBOUND_POLICY`). */
export interface InjectionCaller {
  slug: string | null;
  tenant: string;
  scope?: string;
  /** The connection a connection-level connector call is made for; read only when no scope is named. */
  connection?: string;
  /** The typed credential a trial is made with, sealed by the control plane; read only when neither is named. */
  candidate?: string;
}

/** The caller the resolver is asked with: the dispatch's scope, else the one connection or typed credential it was made for. */
export function resolutionCallerOf(caller: InjectionCaller | undefined): CredentialResolutionCaller | null {
  if (!caller?.slug || !caller.tenant) return null;
  const app = { vertical: caller.slug, tenantId: caller.tenant };
  if (caller.scope) return { ...app, scopeId: caller.scope };
  if (caller.connection) return { ...app, connectionId: caller.connection };
  return caller.candidate ? { ...app, candidate: caller.candidate } : null;
}

/** The reference header's raw value when injection is on and the request carries one; otherwise `null`. */
export function injectionReference(request: Request, env: InjectionEnv): string | null {
  if (env.CREDENTIAL_INJECTION !== 'on') return null;
  return request.headers.get(CREDENTIAL_REF_HEADER);
}

/** Told when an answer is withheld. The request itself was sent, so this says so. */
export const CREDENTIAL_ANSWER_WITHHELD =
  'the request was sent, and its answer is withheld: it repeats the credential the platform placed in the request, or is too long to be checked for it (D-91)';

export type Injection =
  /** `screen`: set for a value placed in a body. The answer passes through it, and null means it is withheld. */
  | { ok: true; request: Request; ref: CredentialRef; screen?: (response: Response) => Promise<Response | null> }
  | { ok: false; code: ErrorCode; detail: string }
  | { ok: false; status: number; detail: string };

/**
 * Resolve the reference and build the request to send: the reference removed, the value added. A
 * refusal names the rule that refused and never the value.
 */
export async function inject(
  request: Request,
  hostname: string,
  reference: string,
  asking: CredentialResolutionCaller | null,
  env: InjectionEnv,
): Promise<Injection> {
  const ref = parseCredentialRef(reference);
  if (ref === null) {
    return { ok: false, code: 'validation_failed', detail: `the ${CREDENTIAL_REF_HEADER} header does not name a credential: {"provider", "field", "account"?} (#3476)` };
  }
  // A credential goes on the wire encrypted or not at all: the app never held it, so cleartext
  // would be the platform's choice alone. Refused before the resolver is asked.
  const url = new URL(request.url);
  if (url.protocol !== 'https:') {
    return { ok: false, code: 'forbidden', detail: `a credential is injected only into an https request; this one is ${url.protocol.replace(/:$/, '')} (#3476)` };
  }
  if (!env.CREDENTIALS) {
    return {
      ok: false,
      code: 'unavailable',
      detail: 'credential injection is not available in this environment: the egress worker has no CREDENTIALS binding to a credential resolver (#3476)',
    };
  }
  if (asking === null) {
    return {
      ok: false,
      code: 'forbidden',
      detail: 'credential injection refused: this call carries no caller identity. It is made from a request the router dispatched, not from inside a Durable Object (#3476).',
    };
  }
  let answer: unknown;
  try {
    answer = await env.CREDENTIALS.resolve(asking, ref);
  } catch {
    // Not passed on: a resolver's own failure may carry what it was opening.
    answer = undefined;
  }
  const resolved = credentialResolution.safeParse(answer);
  if (!resolved.success) {
    return { ok: false, code: 'unavailable', detail: `the credential resolver gave no usable answer for ${ref.provider} field '${ref.field}'` };
  }
  if (!resolved.data.ok) return { ok: false, status: resolved.data.status, detail: resolved.data.reason };
  const target = { hostname: hostname.toLowerCase(), method: request.method.toUpperCase(), pathname: url.pathname };
  const { binding } = resolved.data;
  if (!credentialBindingAdmits(binding, target)) {
    const where = binding.hosts.length === 0 ? 'nowhere' : `only to ${binding.hosts.join(', ')}`;
    return {
      ok: false,
      code: 'forbidden',
      detail:
        `${ref.provider}: the credential field '${ref.field}' may be sent ${where}` +
        `${binding.methods ? ` (${binding.methods.join(', ')})` : ''}${binding.paths ? ` under ${binding.paths.join(', ')}` : ''}; ` +
        `a ${target.method} request to ${target.hostname} asked for it and was refused (D-81)`,
    };
  }
  const headers = new Headers(request.headers);
  headers.delete(CREDENTIAL_REF_HEADER);
  const { scheme, value } = resolved.data;
  if (scheme.as === 'json') {
    const filled = await fillCredentialBody(request, scheme, value);
    if (!filled.ok) return { ok: false, code: 'validation_failed', detail: `${ref.provider}: the credential field '${ref.field}' was not placed in this request: ${filled.detail} (D-91)` };
    // The runtime counts the body it is handed; the app's count is of the marker.
    headers.delete('content-length');
    const sent = new Request(request.url, { method: request.method, headers, body: filled.body, redirect: 'manual' });
    return { ok: true, request: sent, ref, screen: (response) => answerWithoutCredential(response, value) };
  }
  const header = injectedHeader(scheme, value);
  headers.set(header.name, header.value);
  return { ok: true, request: new Request(request, { headers, redirect: 'manual' }), ref };
}
