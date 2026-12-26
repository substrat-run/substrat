import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';

/**
 * An app's MACHINE client at the team auth-server it signs in with (#3134).
 *
 * A team auth-server serves machine-facing APIs of its own — SCIM at `/scim/v2` (#2941) and
 * the Management API subset at `/api/v2` (#3107) — to a client that authenticates as itself
 * with `client_credentials` (#2267). An app's sign-in client is registered for it when the
 * app is installed; its machine client was four steps by hand. An app now DECLARES the
 * issuer scopes it needs (package.json `substrat.issuerScopes`, {@link issuerScopes}) and
 * the platform registers one machine client per app at the app's own issuer, holding the
 * declared scopes the issuer's operator allows.
 *
 * This module is the vocabulary between the two ends: the control plane, which decides when,
 * and the team auth-server (`demos/auth-server`), which registers, converges and removes.
 * Three platform-gated routes on the issuer, each addressed by the issuer's OWN scope and
 * refused unless that scope is the named tenant's instance:
 *
 *   - `POST   /internal/machine-client` — ensure the app's client: register it, or converge
 *     the one it has on the name and the scopes.
 *   - `PATCH  /internal/machine-client` — pause the app's client while the app is suspended, or
 *     resume it: {@link machineClientPause}.
 *   - `DELETE /internal/machine-client` — remove the app's client, and only that one.
 *
 * ## One client per app, found by the app's scope
 *
 * SCIM lets only the client that created an account change it, so two apps sharing a
 * client would share each other's accounts. The issuer records each client it registered
 * here in its own `app_machine_client` table, keyed by the app's scope. Every verb finds
 * its client there and nowhere else, so no verb can reach a client an operator registered
 * in the console, nor one somebody registered dynamically.
 *
 * ## The ceiling stays the operator's
 *
 * The issuer's `MACHINE_SCOPES` setting bounds every machine client, this one included.
 * An ensure grants the declared scopes that are inside it and answers the rest as
 * `withheld`, by name, so the caller can say which scope is missing and where to add it.
 * Nothing is dropped silently, and nothing is granted beyond the ceiling. When the ceiling
 * widens, the next ensure grants what was withheld without issuing a new secret.
 *
 * ## The secret is answered once
 *
 * The issuer stores the secret hashed. An ensure answers it when it registered the client
 * and when the call asked to `rotate`; never otherwise. A rotation keeps the client id,
 * because the accounts a client provisioned through SCIM belong to that id.
 */

/** The issuer-side path of both verbs. */
export const MACHINE_CLIENT_PATH = '/internal/machine-client';

/**
 * The scopes a person grants by signing in. A machine client holds none of them: it has no
 * person to speak for, and the issuer's ceiling refuses them too.
 */
export const SIGN_IN_SCOPES: readonly string[] = ['openid', 'profile', 'email', 'offline_access'];

/** RFC 6749 §3.3 `scope-token`: printable ASCII without space, `"` or `\`. */
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/;

/**
 * One scope of the issuer's machine APIs, such as `read:users` or `users:provision`. A comma
 * is refused because the issuer's `MACHINE_SCOPES` setting is a comma-separated list, so a
 * scope holding one could never be put in the ceiling.
 */
export const issuerScope = z
  .string()
  .min(1)
  .max(128)
  .regex(SCOPE_TOKEN, 'a scope token: printable ASCII without space, quote or backslash')
  .refine((s) => !s.includes(','), 'a scope cannot contain a comma')
  .refine((s) => !SIGN_IN_SCOPES.includes(s), 'a scope a person grants by signing in cannot be held by a machine client');

/**
 * An app's declared issuer scopes — package.json `substrat.issuerScopes`. A request, bounded
 * by the issuer's `MACHINE_SCOPES` ceiling: declaring a scope grants nothing by itself.
 */
export const issuerScopes = z
  .array(issuerScope)
  .max(32)
  .refine((list) => new Set(list).size === list.length, 'each scope is named once');
export type IssuerScopes = z.infer<typeof issuerScopes>;

/** The issuer the call addresses: its own scope, and the tenant that scope must belong to. */
const issuerAddress = {
  tenantId,
  scopeId,
};

/**
 * `POST /internal/machine-client` — ensure the app's machine client. With no client recorded
 * for `appScopeId` the issuer registers one and answers its secret. With one recorded it
 * converges the name and the scopes and answers no secret, unless `rotate` asks for a new one.
 */
export const machineClientEnsure = z.object({
  ...issuerAddress,
  appScopeId: scopeId,
  clientName: z.string().trim().min(1).max(200),
  scopes: issuerScopes,
  rotate: z.boolean().optional(),
});
export type MachineClientEnsure = z.infer<typeof machineClientEnsure>;

/**
 * What an ensure answers. `clientSecret` is present ONLY when this call registered the client
 * or rotated its secret; the issuer stores it hashed and cannot answer it again. `scopes` are
 * the ones the client holds now; `withheld` are the declared ones outside the issuer's ceiling.
 */
export const ensuredMachineClient = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1).optional(),
  scopes: z.array(z.string()),
  withheld: z.array(z.string()),
});
export type EnsuredMachineClient = z.infer<typeof ensuredMachineClient>;

/** `DELETE /internal/machine-client` — remove the app's machine client and its tokens. */
export const machineClientRemove = z.object({
  ...issuerAddress,
  appScopeId: scopeId,
});
export type MachineClientRemove = z.infer<typeof machineClientRemove>;

/** What a remove did: the client it deleted, or null when the app had none recorded. */
export const removedMachineClient = z.object({ removed: z.string().nullable() });
export type RemovedMachineClient = z.infer<typeof removedMachineClient>;

/**
 * `PATCH /internal/machine-client` — pause the app's machine client while the app is suspended, or
 * resume it when the app is unsuspended. Never a delete and never a new registration: the accounts
 * the client provisioned through SCIM belong to its id, so a suspended app comes back as the same
 * client, with the secret it already holds.
 *
 * Paused, the client is `disabled`: the token endpoint refuses it, and the machine APIs refuse every
 * token it was issued, since they read the client's row on each request. Its stored access tokens are
 * deleted. A `client_credentials` client has no person, so it holds no session and no refresh token.
 * A signed access token issued before the pause that has not yet expired is accepted again after the
 * resume, which gives the app nothing its own secret would not.
 *
 * The resume gives back what `disabled` was before the pause, so a client an operator had disabled
 * stays disabled. Repeating either is a no-op, and a repeated pause keeps what the first one saved.
 */
export const machineClientPause = z.object({
  ...issuerAddress,
  appScopeId: scopeId,
  paused: z.boolean(),
});
export type MachineClientPause = z.infer<typeof machineClientPause>;

/** The client the pause or resume was for, or null when this issuer holds none for the app. */
export const pausedMachineClient = z.object({ clientId: z.string().nullable() });
export type PausedMachineClient = z.infer<typeof pausedMachineClient>;

/**
 * The declared issuer scopes of a STORED manifest — `callsOfManifestJson`'s sibling. Empty
 * when the manifest declares none, cannot be read, or was pushed before the declaration
 * existed: all three mean the app asks for no machine client. A stored entry that is not a
 * valid scope is left out rather than trusted.
 */
export function issuerScopesOfManifestJson(manifestJson: string | null | undefined): string[] {
  if (!manifestJson) return [];
  try {
    const m = JSON.parse(manifestJson) as { issuerScopes?: unknown };
    if (!Array.isArray(m.issuerScopes)) return [];
    return [...new Set(m.issuerScopes.filter((v): v is string => issuerScope.safeParse(v).success))];
  } catch {
    return [];
  }
}

/**
 * The manifest's `issuerScopes` against the registry's copy (#3134, part 4). The registry is what
 * the permission digest covers, so the two must name the same scopes: otherwise a push could widen
 * what its machine client asks for while the promote checkpoint saw nothing move. A function
 * beside `pushedConnectorProblems`, which holds connectors to their registry copy the same way.
 */
export function pushedIssuerScopeProblems(manifest: {
  issuerScopes?: readonly string[];
  registry?: { issuerScopes?: readonly string[] };
}): string[] {
  const declared = new Set(manifest.issuerScopes ?? []);
  const registered = new Set(manifest.registry?.issuerScopes ?? []);
  if (declared.size > 0 && manifest.registry?.issuerScopes === undefined) {
    return [
      'issuerScopes: absent from registry.issuerScopes, the copy the promote checkpoint compares; ' +
        'push with a newer @substrat-run/cli, which carries it',
    ];
  }
  const problems: string[] = [];
  for (const s of declared) if (!registered.has(s)) problems.push(`issuerScopes ${s}: absent from registry.issuerScopes`);
  for (const s of registered) if (!declared.has(s)) problems.push(`registry.issuerScopes ${s}: no issuerScopes declares it`);
  return problems;
}

/**
 * ## The app's end (#3134, part 2)
 *
 * The control plane, not the dashboard, holds the whole exchange: it reads the declaration off
 * the version the app RUNS, finds the issuer the platform recorded for the app's sign-in (K-67),
 * ensures the client there, and delivers the credentials to the app through its own
 * `/internal/configure`, under {@link MACHINE_CLIENT_CONFIG_KEY}. The secret goes to the app and
 * nowhere else: no answer of the control plane carries it, and no log line quotes it.
 *
 * Its own key beside `substrat:auth`, so that re-asserting one never re-delivers the other's
 * secret. Written only when the issuer answered a secret (a registration or a rotation), so an
 * ensure that changed nothing leaves the secret the app holds alone. `""` clears it.
 */
export const MACHINE_CLIENT_CONFIG_KEY = 'substrat:machine';

/** The value delivered under {@link MACHINE_CLIENT_CONFIG_KEY}, as JSON. */
export const machineClientDelivery = z.object({
  /** The issuer, `https://<hostname>`: where the app asks for a `client_credentials` token. */
  issuer: z.string().url(),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  /** The scopes the client holds at delivery. The issuer re-checks them on every request. */
  scopes: z.array(z.string()),
});
export type MachineClientDelivery = z.infer<typeof machineClientDelivery>;

/**
 * `POST /tenants/:tenantId/scopes/:scopeId/machine-client` — converge the app's machine client
 * on what its running version declares. `rotate` gives the client a new secret and delivers it.
 */
export const appMachineClientSettle = z.object({ rotate: z.boolean().optional() }).strict();
export type AppMachineClientSettle = z.infer<typeof appMachineClientSettle>;

/**
 * `DELETE /tenants/:tenantId/scopes/:scopeId/machine-client` — remove the app's machine client
 * at one of the tenant's own auth-servers: the one an app left on an Identity change, or the one
 * it signed in at when it is deleted. Named, because by then the recorded sign-in may name
 * another issuer, or none.
 */
export const appMachineClientRemove = z.object({ issuerScopeId: scopeId }).strict();
export type AppMachineClientRemove = z.infer<typeof appMachineClientRemove>;

/**
 * What a settle did. Never a secret.
 *
 *   - `ensured`: the client exists at `issuerScopeId` holding `scopes`; `withheld` are the declared
 *     scopes outside the issuer's ceiling, by name. `delivered` says whether a NEW secret went to
 *     the app in this call.
 *   - `removed`: the app declares no scopes, so its client was removed there (`clientId`, or null
 *     when it had none).
 *   - `none`: the app signs in at no auth-server of its own team, so there is nowhere to register.
 */
export const appMachineClientOutcome = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ensured'),
    issuerScopeId: scopeId,
    clientId: z.string().min(1),
    scopes: z.array(z.string()),
    withheld: z.array(z.string()),
    delivered: z.boolean(),
  }),
  z.object({ status: z.literal('removed'), issuerScopeId: scopeId, clientId: z.string().nullable() }),
  z.object({ status: z.literal('none'), reason: z.string() }),
]);
export type AppMachineClientOutcome = z.infer<typeof appMachineClientOutcome>;
