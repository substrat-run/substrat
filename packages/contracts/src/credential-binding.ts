import { z } from 'zod';
import { matchesOutboundHost, outboundHost } from './outbound-host.js';
import type { ConnectorFieldInjection } from './credential-injection.js';

/**
 * D-81: a connection's credential is bound to the host its connector declares, and is never sent
 * to another. A connector names, per secret field, the hosts (and optionally the methods and path
 * prefixes) a value of that field may accompany. The platform reads it in two places today: a push
 * refuses a secret field that names none ({@link credentialBindingProblems}), and the `fetch` a
 * connector is handed refuses a request elsewhere that carries the value (the kernel's
 * `credentialBoundFetch`). Once the platform injects credentials (Track D), the injector reads the
 * same binding.
 *
 * Hosts use the outbound grammar (D-46): a lowercase hostname, or `*.example.com` for any subdomain
 * and never the apex. `hosts: []` says the value is sent nowhere: a key that signs locally, such as
 * a private key whose signature is what travels.
 */

/** The methods a binding may narrow to. */
export const CREDENTIAL_BINDING_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type CredentialBindingMethod = (typeof CREDENTIAL_BINDING_METHODS)[number];

/** A path prefix: absolute, no query or fragment. `/oauth2` admits `/oauth2` and `/oauth2/token`, never `/oauth2x`. */
export const credentialBindingPath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^\/[^?#\s]*$/, 'a path prefix starts with / and carries no query, fragment or space');

/** The most hosts one credential field's binding may name. */
export const CREDENTIAL_BINDING_MAX_HOSTS = 8;

export const credentialBinding = z
  .object({
    /** The hosts a value of the field may be sent to. Empty: it is sent nowhere. */
    hosts: z.array(outboundHost).max(CREDENTIAL_BINDING_MAX_HOSTS),
    /** Absent: any method. */
    methods: z.array(z.enum(CREDENTIAL_BINDING_METHODS)).min(1).max(CREDENTIAL_BINDING_METHODS.length).optional(),
    /** Absent: any path on those hosts. */
    paths: z.array(credentialBindingPath).min(1).max(16).optional(),
  })
  .strict();
export type CredentialBinding = z.infer<typeof credentialBinding>;

/** Every bound field of one credential, by field key. A field with no entry is not watched. */
export type CredentialBindings = Readonly<Record<string, CredentialBinding>>;

/** One request, as a binding judges it. */
export interface CredentialRequestTarget {
  hostname: string;
  method: string;
  pathname: string;
}

function pathAdmitted(pathname: string, prefix: string): boolean {
  if (prefix === '/') return true;
  const p = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  return pathname === p || pathname.startsWith(`${p}/`);
}

/** How many times a segment is decoded before it is judged: an escape of an escape, and once more. */
const DECODE_ROUNDS = 3;

/**
 * Why a request path is not in the one normal form a binding judges, or `null` when it is. A path a
 * credential is sent to has each segment decoded (repeatedly: an escaped escape included) and is
 * refused if any spelling of a segment holds a slash or a backslash, is a dot segment (`.` or `..`),
 * or holds a `;`. Only such a path reads the same to the binding and to the server it reaches, which
 * may decode, collapse or cut a segment its own way. An escape that does not decode is left as sent.
 */
export function credentialPathRefusal(pathname: string): string | null {
  for (const sent of pathname.split('/')) {
    let segment = sent;
    for (let round = 0; ; round++) {
      if (segment.includes('\\') || (round > 0 && segment.includes('/'))) return 'an encoded slash or a backslash in a segment';
      if (segment === '.' || segment === '..') return 'a dot segment';
      if (segment.includes(';')) return "a ';' in a segment";
      if (round === DECODE_ROUNDS || !segment.includes('%')) break;
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        break;
      }
      if (decoded === segment) break;
      segment = decoded;
    }
  }
  return null;
}

/**
 * Does `binding` admit a request to this host, with this method, at this path? A path not in the one
 * normal form ({@link credentialPathRefusal}) is admitted by no binding.
 */
export function credentialBindingAdmits(binding: CredentialBinding, target: CredentialRequestTarget): boolean {
  if (credentialPathRefusal(target.pathname) !== null) return false;
  if (!matchesOutboundHost(target.hostname, binding.hosts)) return false;
  if (binding.methods && !binding.methods.includes(target.method.toUpperCase() as CredentialBindingMethod)) return false;
  if (binding.paths && !binding.paths.some((p) => pathAdmitted(target.pathname, p))) return false;
  return true;
}

/**
 * Is a binding host inside the declared outbound surface? An exact host is judged as the egress
 * worker judges a request to it. A wildcard is covered only by a wildcard at or above it:
 * `*.a.example.com` by `*.example.com`, never by a list of exact hosts, which a wildcard may leave.
 */
export function outboundCoversHost(host: string, outbound: readonly string[]): boolean {
  if (!host.startsWith('*.')) return matchesOutboundHost(host, outbound);
  const suffix = host.slice(1);
  return outbound.some((d) => d.startsWith('*.') && (suffix === d.slice(1) || suffix.endsWith(d.slice(1))));
}

/** A field as {@link credentialBindingProblems} reads it: its key, whether it is secret, where it may go, and how it is injected. */
export interface BoundField {
  key: string;
  secret: boolean;
  sentTo?: CredentialBinding;
  injectAs?: ConnectorFieldInjection;
}

/**
 * D-81's push refusal for one connector's fields: a secret field names the hosts it may be sent to,
 * and every one of them is a host the version's `outbound` declares, since the credential could
 * not reach one it does not. A non-secret field never names any, and declares no injection scheme
 * (`injectAs`): it is not a credential. A secret field that declares one is held to its `sentTo`
 * like any other, so an injected value goes nowhere its binding does not name.
 */
export function credentialBindingProblems(provider: string, fields: readonly BoundField[], outbound: readonly string[]): string[] {
  const problems: string[] = [];
  for (const f of fields) {
    if (!f.secret) {
      if (f.sentTo) problems.push(`connector ${provider} field ${f.key}: sentTo is for a secret field, and this one is not secret`);
      if (f.injectAs) problems.push(`connector ${provider} field ${f.key}: injectAs is for a secret field, and this one is not secret`);
      continue;
    }
    if (!f.sentTo) {
      problems.push(`connector ${provider} field ${f.key}: a secret field names no host it may be sent to (sentTo)`);
      continue;
    }
    // #4315: a key the platform signs with travels nowhere; only its signature leaves.
    if (f.injectAs?.as === 'sigv4') {
      if (f.sentTo.hosts.length > 0) problems.push(`connector ${provider} field ${f.key}: the platform signs with this field (injectAs sigv4), so it is sent nowhere (sentTo: { hosts: [] })`);
      continue;
    }
    if (f.injectAs && f.sentTo.hosts.length === 0) {
      problems.push(`connector ${provider} field ${f.key}: injectAs on a field sent nowhere (sentTo.hosts is empty), so it could never be injected`);
    }
    for (const host of f.sentTo.hosts) {
      if (!outboundCoversHost(host, outbound)) {
        problems.push(`connector ${provider} field ${f.key} → ${host}: a credential host this version's outbound does not declare`);
      }
    }
  }
  return problems;
}

/** The bindings a connector's fields declare, by key: what the kernel's `credentialBoundFetch` is handed. */
export function credentialBindingsOf(fields: readonly BoundField[]): CredentialBindings {
  const out: Record<string, CredentialBinding> = {};
  for (const f of fields) if (f.secret && f.sentTo) out[f.key] = f.sentTo;
  return out;
}
