import { z } from 'zod';
import { connectorCallNonce } from './connector-send-nonce.js';
import { connectorLandingDoor } from './connector-landing-door.js';
import { instant, permissionKey, scopeId, tenantId } from './ids.js';
import { connectionActivitySource, connectionId, connectionProvider } from './connections.js';
import { connectionLandingOperation, connectionLandingOptions } from './connection-landing.js';
import { domainEvent, eventType } from './events.js';
import { connectorPersonWait } from './connection-person-wait.js';
import { credentialBinding } from './credential-binding.js';
import { recordedConnector } from './dev-recording.js';
import { CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS } from './connector-call-limits.js';
import { connectorWebhookDeclaration, connectorWebhookDelivery } from './connector-webhook.js';
import { connectorFieldInjection, type CredentialInjectionScheme, type CredentialJsonScheme, type CredentialPairScheme } from './credential-injection.js';
import { errorCode, errorCodeOf, type ErrorCode } from './errors.js';
import { sourcePresignDeclaration, sourcePresignRequest, sourceProcessDeclaration, sourceProcessRequest } from './source-item.js';
import { sourceBindingLabel, sourceUploadCall, sourceUploadDeclaration } from './source-upload.js';
import { connectorOAuth } from './connector-oauth.js';
import { platformRequestFailureOrigin, type PlatformRequestFailureOrigin } from './platform-request.js';
import { EMAIL_RELAY_MAX_ATTACHMENTS, connectionCheckoutRequest } from './control-plane.js';

/**
 * Vertical-defined connectors (docs/architecture/vertical-connectors.md): the vocabulary a
 * vertical's connector declaration, the platform's call into the vertical's worker, and the
 * vertical's answer share.
 *
 * The platform keeps every piece of state and authority it holds for a first-party connector —
 * the sealed credential, the bindings, the connector state — and hands the vertical's code one
 * connection's worth of it per call (§6). Everything that crosses that call is parsed by these
 * schemas on both ends.
 */

/** A dot marks a vertical-defined provider (§4); first-party slugs never contain one. */
export function isVerticalConnectorProvider(provider: string): boolean {
  return provider.includes('.');
}

export const verticalConnectorProvider = connectionProvider.refine(
  isVerticalConnectorProvider,
  'a namespaced provider is <namespace>.<name>',
);

/**
 * One field of the credential form the dashboard renders for a vertical-defined provider — the
 * dashboard's own `ProviderField`, minus `toggle`. Every field is stored sealed regardless of
 * `secret`, which decides whether the UI echoes it back and whether it is a credential.
 *
 * `sentTo` (D-81) names where a secret field's value may be sent: the hosts, and optionally the
 * methods and path prefixes. Optional in the schema, so a version pushed before it still parses;
 * a push refuses a secret field without one (`pushedConnectorProblems`), and the `fetch` the
 * connector is handed refuses a request elsewhere that carries the value.
 *
 * `injectAs` (broker RFC §8.3, Track D, #3476) says how the platform adds the field's value to a
 * request when app code names it by reference (`x-substrat-credential`) instead of holding it: as a
 * bearer token, alone in one named header, or behind its login in one (`pair`), or in one member of a JSON body (`json`), and takes it from the connector's code on every call
 * (D-91). Absent: the field is never injected, and the code is handed it. Only a secret
 * field that names at least one host may declare it (`credentialBindingProblems` refuses it at push
 * otherwise, a field sent nowhere included), so where an injected value may go is always the field's
 * own `sentTo`.
 *
 * `reaches` (D-98, #4846) says the field holds the address of the customer's own server, so a call
 * made for that one connection may reach the host typed there, beside the version's `outbound`. At
 * most one field of a connector declares it, and that field is required and not secret: the address
 * is shown back to the person who typed it, and logged by host.
 */
export const verticalConnectorField = z
  .object({
    key: z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier'),
    label: z.string().min(1).max(80),
    secret: z.boolean(),
    placeholder: z.string().max(120).optional(),
    optional: z.literal(true).optional(),
    sentTo: credentialBinding.optional(),
    injectAs: connectorFieldInjection.optional(),
    reaches: z.literal(true).optional(),
  })
  .strict();
export type VerticalConnectorField = z.infer<typeof verticalConnectorField>;

/**
 * How a field's value is injected, or `null` when it is not: a field that is not secret, names no
 * host or is bound to none (`hosts: []`), or declares no `injectAs` is never injected, whatever a
 * version stored before the push check holds.
 */
export function injectionSchemeOf(field: Pick<VerticalConnectorField, 'secret' | 'sentTo' | 'injectAs'>): CredentialInjectionScheme | CredentialPairScheme | CredentialJsonScheme | null {
  // #4315: a key the platform signs with is never injected into a request.
  return field.secret && field.sentTo && field.sentTo.hosts.length > 0 && field.injectAs && field.injectAs.as !== 'sigv4' ? field.injectAs : null;
}

/** The shortest and the longest interval an app's connector may ask to be swept at, in minutes. */
export const CONNECTOR_SWEEP_EVERY_MINUTES_MIN = 15;
export const CONNECTOR_SWEEP_EVERY_MINUTES_MAX = 1440;
const SWEEP_EVERY_WORDS = `sweepEveryMinutes is a whole number of minutes, from ${CONNECTOR_SWEEP_EVERY_MINUTES_MIN} to ${CONNECTOR_SWEEP_EVERY_MINUTES_MAX} (a day)`;
/** How often a connector asks to be swept. One message for every way to be wrong, since a push prints it. */
export const connectorSweepEveryMinutes = z
  .number({ error: SWEEP_EVERY_WORDS })
  .int(SWEEP_EVERY_WORDS)
  .min(CONNECTOR_SWEEP_EVERY_MINUTES_MIN, SWEEP_EVERY_WORDS)
  .max(CONNECTOR_SWEEP_EVERY_MINUTES_MAX, SWEEP_EVERY_WORDS);

/**
 * The static half of one `defineConnectors` entry (§5.1), as the push manifest carries it.
 *
 * `sweeps`, `binds` and `dispatches` say which optional hooks the code supplies. The probes are
 * mandatory, so they carry no flag. `sweepsConnection` (#3376) says the code also sweeps a whole
 * connection in one call (`sweep-connection`); it is optional and present only when true, so a
 * manifest without it reads as it did before the field existed, and it implies `sweeps`. `dispatches` is true exactly when `events` routes something:
 * a routed event with no handler would fail every delivery, and a handler nothing routes to is
 * dead code the declaration should not advertise.
 *
 * A secret field with `injectAs` is never handed to the connector's code, in any call (D-91;
 * {@link credentialForCode}): the code names it by reference and the platform injects it. A field
 * without it is handed over as always, and the install review says so ({@link credentialsTheAppSees}).
 * `credential: 'injected'` (broker RFC §8.5, Track D, #3476; D-64) adds that the code holds no credential
 * at all, so every secret field must declare `injectAs`. `injectsConnectionCalls` is accepted for a
 * version that declared it while the rule was opt-in per role, and changes nothing.
 */
export const verticalConnectorDeclaration = z
  .object({
    provider: verticalConnectorProvider,
    label: z.string().min(1).max(80),
    description: z.string().max(400),
    monogram: z.string().min(1).max(3).optional(),
    fields: z
      .array(verticalConnectorField)
      .min(1)
      .max(12)
      .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, { message: 'field keys must be unique' }),
    /** The connection's standing grants. Required, so a declaration states "none" as `[]`. */
    grants: z.array(permissionKey).max(16),
    /** The event types routed to `dispatch()`. Required for the same reason. */
    events: z
      .array(eventType)
      .max(8)
      .refine((es) => new Set(es).size === es.length, { message: 'routed event types must be unique' }),
    sweeps: z.boolean(),
    sweepsConnection: z.literal(true).optional(),
    // How often the connection is swept after a sweep that went well. Optional, so a manifest without it reads
    // as it did before the field existed, and is swept at the platform's own cadence.
    sweepEveryMinutes: connectorSweepEveryMinutes.optional(),
    binds: z.boolean(),
    dispatches: z.boolean(),
    // #4315: the code answers a presigned read of one item (`presign`), signed by this scheme, so
    // the platform knows how to judge the link. Optional and present only when the code supplies the
    // hook, so a manifest without it reads as it did before the field existed.
    presign: sourcePresignDeclaration.optional(),
    // #4315 §4.11: the code answers a `process` call for one item of a binding, for the tasks named here.
    process: sourceProcessDeclaration.optional(),
    // #4315 (§5.1, §5.2, §18): uploads within these provider limits, signed and made by the platform with
    // the `presign` scheme's key fields (`presign.signing`) and judged by its rules, so refused without `presign`.
    upload: sourceUploadDeclaration.optional(),
    credential: z.literal('injected').optional(),
    injectsConnectionCalls: z.literal(true).optional(),
    // #4806: the platform runs the connector's consent round and refreshes its token
    // (`connector-oauth.ts`). Optional and present only when declared, so a manifest without it reads
    // as it did before the field existed.
    oauth: connectorOAuth.optional(),
    // #4806: the provider calls back, signed by this scheme with the secret in `secretField`, which the
    // platform verifies and the code never reads. Optional, so a manifest without it reads as before.
    webhook: connectorWebhookDeclaration.optional(),
    // #4315: where the app connects this provider. `'app-scope'`: from inside the app, one connection per
    // scope, so the dashboard lists them and offers no Connect of its own. Display only: it changes no
    // permission and no routing. Optional, so a manifest without it reads as before.
    connect: z.literal('app-scope').optional(),
    // D-91 (#3476): every call for a stored connection carries a key of that connection, for the code to
    // seal its own session with (`ConnectionContext.sessionKey`). Optional, so a manifest without it reads
    // as before; a control plane older than the field refuses the push instead of making calls without a key.
    sessionKey: z.literal(true).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.oauth) {
      const refuse = (message: string, path: (string | number)[] = ['oauth']) => ctx.addIssue({ code: 'custom', path, message });
      // The token is the platform's to hold and inject: code that could read it could log or forward it.
      if (d.credential !== 'injected') refuse("a connector whose consent round the platform runs holds no credential (credential: 'injected')", ['credential']);
      const access = d.fields.find((f) => f.key === d.oauth!.accessField);
      if (!access) refuse(`oauth.accessField '${d.oauth.accessField}' names no field`, ['oauth', 'accessField']);
      else if (injectionSchemeOf(access) === null) {
        refuse(`oauth.accessField '${access.key}' is the access token, so it is secret, names the hosts it is sent to and declares injectAs`, ['oauth', 'accessField']);
      }
      // The round fills the access field alone, so any other field a person would have to type is refused.
      // #5269: but the webhook's signing secret, which the webhook rules below require, is typed by a person
      // beside the round's token: the round never writes it, and keeps it when it renews the connection.
      for (const [i, f] of d.fields.entries()) {
        if (f.key !== d.oauth.accessField && f.key !== d.webhook?.secretField && !f.optional) refuse(`'${f.key}' is not filled by the consent round, so it is optional on a connector the platform connects by OAuth`, ['fields', i, 'optional']);
      }
    }
    if (d.webhook) {
      const at = d.fields.findIndex((f) => f.key === d.webhook!.secretField);
      const field = d.fields[at];
      const refuse = (message: string) => ctx.addIssue({ code: 'custom', path: ['webhook', 'secretField'], message });
      if (!field) refuse(`the webhook's secretField '${d.webhook.secretField}' names no field of this connector`);
      else {
        const key = field.key;
        if (!field.secret) refuse(`'${key}' holds the webhook's signing secret, so it must be secret`);
        if (field.optional) refuse(`'${key}' holds the webhook's signing secret, so it cannot be optional`);
        if (!field.sentTo || field.sentTo.hosts.length > 0) refuse(`'${key}' holds the webhook's signing secret, which the platform alone reads, so it is sent nowhere (sentTo: { hosts: [] })`);
        if (field.injectAs) refuse(`'${key}' holds the webhook's signing secret, which is never injected`);
        if (field.reaches) refuse(`'${key}' holds the webhook's signing secret, not an address`);
      }
    }
    // The platform signs in and renews there, so the code keeps no session; and a consent round can move the
    // connection to another account without changing anything a person typed, which is what the key follows.
    if (d.sessionKey && d.oauth) {
      ctx.addIssue({ code: 'custom', path: ['sessionKey'], message: 'a connector the platform connects by OAuth keeps no session of its own, so it is given no session key' });
    }
    if (d.upload && !d.presign) {
      ctx.addIssue({ code: 'custom', path: ['upload'], message: 'an upload is signed by the presign scheme: declare presign beside it' });
    }
    // #4315 §18: the key fields of the presign scheme, for the platform's signer, each kept from the code;
    // and no such field without them.
    const signing = d.presign?.signing;
    const signedBy = new Set(signing ? [signing.accessKeyId, signing.secretAccessKey, ...(signing.sessionToken !== undefined ? [signing.sessionToken] : [])] : []);
    if (signing) {
      const refuse = (message: string, at: string) => ctx.addIssue({ code: 'custom', path: ['presign', 'signing', at], message });
      const named = Object.entries(signing) as [string, string][];
      if (new Set(named.map(([, k]) => k)).size !== named.length) refuse('each part of the signing key is a field of its own', 'region');
      for (const [part, key] of named) {
        const field = d.fields.find((f) => f.key === key);
        if (!field) refuse(`presign.signing.${part} names '${key}', which is no field of this connector`, part);
        else if (part === 'region') {
          if (field.secret) refuse(`'${key}' holds the region, which is not secret`, part);
        } else if (!field.secret || field.injectAs?.as !== 'sigv4') {
          refuse(`'${key}' is part of the key the platform signs with, so it is secret and declares injectAs: { as: 'sigv4' }`, part);
        }
      }
    }
    for (const [i, f] of d.fields.entries()) {
      if (f.injectAs?.as === 'sigv4' && !signedBy.has(f.key)) {
        ctx.addIssue({ code: 'custom', path: ['fields', i, 'injectAs'], message: `'${f.key}' is signed with by the platform (sigv4), and presign.signing names no such part` });
      }
    }
    for (const [i, f] of d.fields.entries()) {
      if (f.injectAs?.as !== 'pair') continue;
      const { login } = f.injectAs;
      const refuse = (message: string) => ctx.addIssue({ code: 'custom', path: ['fields', i, 'injectAs', 'login'], message });
      const field = d.fields.find((other) => other.key === login);
      if (!field) refuse(`'${f.key}' is sent behind the login in '${login}', which is no field of this connector`);
      // A second secret in the pair would be sent without its own sentTo being asked.
      else if (field.secret) refuse(`'${login}' holds the login '${f.key}' is sent behind, so it is not secret`);
      else if (field.optional && !f.optional) refuse(`'${login}' holds the login '${f.key}' is sent behind, so it cannot be optional where '${f.key}' is not`);
    }
    if (d.credential === 'injected') {
      for (const [i, f] of d.fields.entries()) {
        // #4806: the webhook secret reaches no code at all, so it is no credential the code holds.
        if (f.secret && !f.injectAs && f.key !== d.webhook?.secretField) {
          ctx.addIssue({
            code: 'custom',
            path: ['fields', i, 'injectAs'],
            message: `a connector whose code holds no credential injects every secret field, and '${f.key}' declares no injectAs`,
          });
        }
      }
    }
    const typed = d.fields.flatMap((f, i) => (f.reaches ? [{ f, i }] : []));
    for (const { f, i } of typed) {
      const refuse = (message: string) => ctx.addIssue({ code: 'custom', path: ['fields', i, 'reaches'], message });
      if (f.secret) refuse(`'${f.key}' holds the address this connector may reach, which is shown and logged, so it cannot be secret`);
      if (f.optional) refuse(`'${f.key}' holds the address this connector may reach, so it cannot be optional`);
    }
    if (typed.length > 1) {
      ctx.addIssue({ code: 'custom', path: ['fields', typed[1]!.i, 'reaches'], message: `a connector reaches one typed address, and ${typed.map(({ f }) => `'${f.key}'`).join(' and ')} both declare it` });
    }
    // #4315: a read link is signed by the connector's code with the credential, so a connector whose code
    // holds none cannot sign one. A field with any `injectAs` (a header, or `sigv4` for the platform's
    // signer) is withheld from the code (`credentialForCode`), so it is no key the code holds.
    if (d.presign && (d.credential === 'injected' || !d.fields.some((f) => f.secret && !f.injectAs))) {
      ctx.addIssue({ code: 'custom', path: ['presign'], message: 'a connector that signs read links holds the secret it signs with, and this one is handed none' });
    }
    // #4315 §4.11: a `process` call reads an item under a binding's folder, so the connector binds one.
    if (d.process && !d.binds) {
      ctx.addIssue({ code: 'custom', path: ['process'], message: 'a connector that processes an item reads it under a binding (binds: true)' });
    }
    if (d.injectsConnectionCalls && d.credential !== 'injected') {
      ctx.addIssue({ code: 'custom', path: ['injectsConnectionCalls'], message: "a connector whose connection-level calls hold no credential holds none on its scoped calls either (credential: 'injected')" });
    }
    if (d.sweepsConnection && !d.sweeps) {
      ctx.addIssue({ code: 'custom', path: ['sweepsConnection'], message: 'a connector that sweeps a whole connection also sweeps one binding (sweeps: true)' });
    }
    if (d.sweepEveryMinutes !== undefined && !d.sweeps) {
      ctx.addIssue({ code: 'custom', path: ['sweepEveryMinutes'], message: 'sweepEveryMinutes says how often sweep runs, and this connector defines no sweep' });
    }
    if (d.dispatches !== d.events.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['dispatches'],
        message: d.dispatches ? 'dispatches is true but no event is routed to it' : 'events are routed but dispatches is false',
      });
    }
  });
export type VerticalConnectorDeclaration = z.infer<typeof verticalConnectorDeclaration>;

export const verticalConnectorDeclarations = z
  .array(verticalConnectorDeclaration)
  .max(8)
  .superRefine((ds, ctx) => {
    const seen = new Set<string>();
    for (const [i, d] of ds.entries()) {
      if (seen.has(d.provider)) ctx.addIssue({ code: 'custom', path: [i, 'provider'], message: `provider ${d.provider} is declared more than once` });
      seen.add(d.provider);
    }
  });

/** The platform-surface route the platform calls a vertical's connector through (§6.3). */
export const CONNECTOR_CALL_PATH = '/internal/connector-call';
/**
 * The route the connection-level roles (`probe`, `probe-candidate`, `sweep-connection`, `activity`)
 * take: no scope, no nonce (§6.3). None of them reaches a scope or writes anything in the vertical.
 */
export const CONNECTOR_PROBE_PATH = '/internal/connector-probe';
/** State per call, serialised, in and out (§6.2). */
export const CONNECTOR_CALL_STATE_MAX_BYTES = 512 * 1024;
/** State keys per call, in and out (§6.2). */
export const CONNECTOR_CALL_STATE_MAX_KEYS = 2000;
/**
 * UTF-8 bytes in one state key, without its storage prefix (§6.2): what an object key may have, so a
 * connector can key by a provider's object path as it is. It was 200 characters, which no key of at most
 * 200 characters exceeds in UTF-8 (600 bytes at the most), so nothing kept before is refused now.
 */
export const CONNECTOR_STATE_KEY_MAX_BYTES = 1024;
/** A state key's UTF-8 length, as {@link CONNECTOR_STATE_KEY_MAX_BYTES} counts it. */
export const connectorStateKeyBytes = (key: string): number => new TextEncoder().encode(key).byteLength;
const connectorStateKey = z
  .string()
  .min(1)
  .refine((k) => connectorStateKeyBytes(k) <= CONNECTOR_STATE_KEY_MAX_BYTES, { message: `a state key is at most ${CONNECTOR_STATE_KEY_MAX_BYTES} bytes` });
/** Recorded uses one call may report. */
export const CONNECTOR_CALL_MAX_USES = 100;
/** Landing inputs one `sweep-connection` answer may carry, across every scope (#3376). More waits for `more`. */
export const CONNECTOR_CONNECTION_SWEEP_MAX_LANDS = 500;

/**
 * The roles that serve no scope and change nothing in the vertical: the probe path's (§6.3). `send`
 * is among them (#3377): a message leaves as a connection, from no scope and into none, and so is
 * `webhook` (#4806): like a whole connection's sweep it answers what each scope lands, for the platform to land.
 */
export const CONNECTION_LEVEL_CONNECTOR_ROLES = ['probe-candidate', 'probe', 'sweep-connection', 'activity', 'send', 'webhook'] as const;
export type ConnectionLevelConnectorRole = (typeof CONNECTION_LEVEL_CONNECTOR_ROLES)[number];
export function isConnectionLevelConnectorRole(role: string): role is ConnectionLevelConnectorRole {
  return (CONNECTION_LEVEL_CONNECTOR_ROLES as readonly string[]).includes(role);
}

/** The connector-state key the platform keeps a scope's binding under (§6.1). */
export const VERTICAL_CONNECTOR_BINDING_PREFIX = 'vc:binding:';
/** The connector-state prefix the vertical's own state lives under (§6.2). */
export const VERTICAL_CONNECTOR_STATE_PREFIX = 'vc:state:';

/**
 * The connector-state key holding the host a person typed in for this connection on one of the platform's
 * own surfaces (D-98, #4846). A call is opened for the address in the credential only while the two name
 * one host, so an address an app stored itself, before its version declared the field, opens nothing. The
 * platform's alone, as a binding is: no call carries it and no answer writes it.
 */
export const VERTICAL_CONNECTOR_HOST_KEY = 'vc:host';
export const verticalConnectorHost = z.object({ host: z.string().min(1), typedAt: z.string().min(1) }).strict();
export type VerticalConnectorHost = z.infer<typeof verticalConnectorHost>;

/**
 * The connector-state key holding the connection's session key, sealed (control-plane-api's
 * `connector-session-key.ts`). The platform's alone, as the host above is: no call carries the row and no
 * answer writes it.
 */
export const VERTICAL_CONNECTOR_SESSION_KEY = 'vc:session-key';

export function verticalConnectorBindingKey(scopeId: string): string {
  return `${VERTICAL_CONNECTOR_BINDING_PREFIX}${scopeId}`;
}

/** `vc:state:-:` for connection-level state, `vc:state:<scopeId>:` for one scope's. */
export function verticalConnectorStatePrefix(scopeId: string | null): string {
  return `${VERTICAL_CONNECTOR_STATE_PREFIX}${scopeId ?? '-'}:`;
}

export function verticalConnectorStateKey(scopeId: string | null, key: string): string {
  return `${verticalConnectorStatePrefix(scopeId)}${key}`;
}

const stateEntries = (what: string) =>
  z
    .array(z.object({ key: connectorStateKey, value: z.unknown() }).strict())
    .max(CONNECTOR_CALL_STATE_MAX_KEYS, { message: `${what} carries at most ${CONNECTOR_CALL_STATE_MAX_KEYS} keys` })
    .superRefine((entries, ctx) => {
      if (new Set(entries.map((e) => e.key)).size !== entries.length) ctx.addIssue({ code: 'custom', message: `${what} names a key twice` });
      const bytes = new TextEncoder().encode(JSON.stringify(entries)).byteLength;
      if (bytes > CONNECTOR_CALL_STATE_MAX_BYTES) {
        ctx.addIssue({ code: 'custom', message: `${what} is ${bytes} bytes serialised; at most ${CONNECTOR_CALL_STATE_MAX_BYTES}` });
      }
    });

/** The connector's state as a call carries it in: the keys, without their storage prefix. */
export const connectorCallState = stateEntries('connector state');
export type ConnectorCallState = z.infer<typeof connectorCallState>;

/** The connector's state writes as a call carries them out. A `null` value deletes the key. */
export const connectorCallStateWrites = stateEntries('connector state writes');
export type ConnectorCallStateWrites = z.infer<typeof connectorCallStateWrites>;

/**
 * #3377 (D-73): the connector's compare-and-swap writes as a call carries them out. Each writes `value`
 * (`null` deletes) only while the row still holds `expected`, the value the call was carried; `null` or
 * absent means no live row. Each lands on its own, and one that lost (the row moved since the call was
 * carried) is dropped, as a swap that lost in process is. So a connector answers one only where losing
 * it is safe, because whoever moved the row read at least what this call did.
 *
 * Applied only to a call that carried its state (control-plane-api's `withCarriedState`), and only over
 * the rows it carried. Every other caller applies none: it reads them as lost, never as plain writes.
 */
export const connectorCallStateSwaps = z
  .array(z.object({ key: connectorStateKey, expected: z.unknown(), value: z.unknown() }).strict())
  .max(CONNECTOR_CALL_STATE_MAX_KEYS, { message: `connector state swaps carry at most ${CONNECTOR_CALL_STATE_MAX_KEYS} keys` })
  .superRefine((entries, ctx) => {
    if (new Set(entries.map((e) => e.key)).size !== entries.length) ctx.addIssue({ code: 'custom', message: 'connector state swaps name a key twice' });
    const bytes = new TextEncoder().encode(JSON.stringify(entries)).byteLength;
    if (bytes > CONNECTOR_CALL_STATE_MAX_BYTES) {
      ctx.addIssue({ code: 'custom', message: `connector state swaps are ${bytes} bytes serialised; at most ${CONNECTOR_CALL_STATE_MAX_BYTES}` });
    }
  });
export type ConnectorCallStateSwaps = z.infer<typeof connectorCallStateSwaps>;

/** Landings one `reconcile` answer may carry (`connectorCallLandings`). */
export const CONNECTOR_CALL_MAX_LANDINGS = 16;

/**
 * #3377 (D-73, Stripe first): what a `reconcile` call answers it lands, when it was handed no door into
 * its scope. Each is one invocation of `operation` with `input`, made by the platform after the call, as
 * the connection, in the call's one scope, in order. So a reconcile that crosses a hop lands what an
 * in-process one invoked through its scope door, and its connection's grants decide what it may land,
 * exactly as they decide what the door admits. A landing must be safe to repeat: one that fails stops
 * the rest, nothing the answer writes is applied, and the record is reconciled again.
 *
 * Applied only to a call that carried its state and was handed no scope door (control-plane-api's
 * `withCarriedState`, with a landing). A `reconcile` or `checkout` caller that applies none refuses an
 * answer that carries one, since a landing dropped is a payment outcome lost; no other role answers one.
 */
export const connectorCallLandings = z
  // The binding's own rule, uncapped as it is: what a landing names is what a binding admitted. The
  // answer's bytes are bounded below.
  .array(z.object({ operation: connectionLandingOperation, input: z.unknown() }).strict())
  .max(CONNECTOR_CALL_MAX_LANDINGS, { message: `a reconcile answers at most ${CONNECTOR_CALL_MAX_LANDINGS} landings` })
  .superRefine((entries, ctx) => {
    const bytes = new TextEncoder().encode(JSON.stringify(entries)).byteLength;
    if (bytes > CONNECTOR_CALL_STATE_MAX_BYTES) {
      ctx.addIssue({ code: 'custom', message: `connector landings are ${bytes} bytes serialised; at most ${CONNECTOR_CALL_STATE_MAX_BYTES}` });
    }
  });
export type ConnectorCallLandings = z.infer<typeof connectorCallLandings>;

/**
 * #3377 (D-73): rows a call's landings hold to. Each names a row the call carried and the value it was
 * carried (`expected`, `null` for none). The platform reads each live just before it lands anything, and
 * one that no longer holds stops the call: nothing lands and nothing is written, and the record is
 * reconciled again. So what a landing was decided against (Stripe: the binding naming the operation it
 * lands through) cannot have moved while the provider was read. Compare only: a hold writes nothing.
 * Over carried rows only, applied with the call's landings.
 */
export const connectorCallStateHolds = z
  .array(z.object({ key: connectorStateKey, expected: z.unknown() }).strict())
  .max(CONNECTOR_CALL_MAX_LANDINGS, { message: `a call holds at most ${CONNECTOR_CALL_MAX_LANDINGS} rows` })
  .superRefine((entries, ctx) => {
    if (new Set(entries.map((e) => e.key)).size !== entries.length) ctx.addIssue({ code: 'custom', message: 'connector state holds name a key twice' });
    const bytes = new TextEncoder().encode(JSON.stringify(entries)).byteLength;
    if (bytes > CONNECTOR_CALL_STATE_MAX_BYTES) {
      ctx.addIssue({ code: 'custom', message: `connector state holds are ${bytes} bytes serialised; at most ${CONNECTOR_CALL_STATE_MAX_BYTES}` });
    }
  });
export type ConnectorCallStateHolds = z.infer<typeof connectorCallStateHolds>;

const useTiming = {
  durationMs: z.number().nonnegative().optional(),
  status: z.number().int().optional(),
  timedOut: z.boolean().optional(),
};

/** One recorded use of the connection — the kernel's `ConnectionUseOutcome`, on the wire. */
export const connectionUseOutcome = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), ...useTiming }).strict(),
  z.object({ ok: z.literal(false), error: z.string().max(600), ...useTiming }).strict(),
]);
export type ConnectionUseOutcomeWire = z.infer<typeof connectionUseOutcome>;

/** A binding the platform holds for a vertical-defined connection (§6.1), at `vc:binding:<scopeId>`. */
export const verticalConnectorBinding = z
  .object({
    scopeId,
    operation: connectionLandingOperation,
    permission: permissionKey,
    /** The options the connector sees: what its `bind` hook normalised them to. */
    options: connectionLandingOptions,
    /**
     * The options as the landing or the binding door supplied them, before `bind` normalised
     * them. What a declaration is compared with, so a hook that rewrites an option (a folder path
     * to its id) does not read as a changed declaration and re-bind on every pass.
     */
    declared: connectionLandingOptions,
    boundAt: instant,
  })
  .strict();
export type VerticalConnectorBinding = z.infer<typeof verticalConnectorBinding>;

/**
 * A first-party provider: a plain slug, no dot (§4). What a connector deployed as its own platform
 * script is called for (docs/rfc/connector-scripts.md), so the two kinds can never be confused on
 * one wire.
 */
export const firstPartyConnectorProvider = connectionProvider.refine(
  (p) => !isVerticalConnectorProvider(p),
  'a first-party provider is a plain slug, with no dot',
);

const connectorCallConnectionOf = <P extends z.ZodType<string, string>, E extends z.ZodRawShape>(provider: P, extra: E) =>
  z
    .object({
      id: connectionId,
      tenantId,
      vertical: z.string().min(1),
      provider,
      externalAccountRef: z.string().nullable(),
      expiresAt: instant.nullable(),
      secret: z.record(z.string(), z.string()),
      ...extra,
    })
    .strict();

/**
 * D-93 Q4: what a vertical's call carries beside its connection when the connection is a named
 * environment's whose calls are answered from a recording (`recorded-connections`): the recording, which
 * the vertical's host answers the connector's requests from, sending none. Strict, so a host built before
 * it refuses the call before the connector runs. A first-party call carries none: the platform serves
 * those itself.
 */
const recordedConnectionExtra = {
  recorded: recordedConnector.optional(),
  /** The connection's session key, only when the version declares `sessionKey`. */
  sessionKey: z.string().min(1).max(200).optional(),
};

/** The connection a call is made for, with its opened credential. Never anything else's. */
export const connectorCallConnection = connectorCallConnectionOf(verticalConnectorProvider, recordedConnectionExtra);
export type ConnectorCallConnection = z.infer<typeof connectorCallConnection>;

/**
 * The part of a credential the connector's code is handed, on every call: every field but those the
 * version declares `injectAs` for (D-91), which the platform adds at its exit and app code never reads.
 * Where a version injects any, a key it does not declare is left out too, since nothing says it is not
 * the injected secret under an earlier name. The field a version's webhook verifies with (#4806) is left
 * out the same way, and so are undeclared keys beside it.
 */
export function credentialForCode(
  declaration: { readonly fields: readonly Pick<VerticalConnectorField, 'key' | 'injectAs'>[]; readonly webhook?: { readonly secretField: string } },
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  if (!injectsAnyField(declaration) && !declaration.webhook) return { ...values };
  // #4806: the webhook's signing secret is the platform's to read, never the code's.
  const handed = new Set(declaration.fields.filter((f) => !f.injectAs && f.key !== declaration.webhook?.secretField).map((f) => f.key));
  return Object.fromEntries(Object.entries(values).filter(([key]) => handed.has(key)));
}

/** Whether a version's code is kept from any of its connector's fields. */
export function injectsAnyField(declaration: { readonly fields: readonly Pick<VerticalConnectorField, 'injectAs'>[] }): boolean {
  return declaration.fields.some((f) => f.injectAs !== undefined);
}

/**
 * The field holding the address of the customer's own server, which a call for that connection may
 * reach (D-98, #4846), or `undefined` for a connector that reaches only what the version declares.
 */
export function typedHostFieldOf<F extends Pick<VerticalConnectorField, 'reaches'>>(declaration: { readonly fields?: readonly F[] }): F | undefined {
  return declaration.fields?.find((f) => f.reaches);
}

/** What such a connector may do, for every reader of a review or a permission diff to show as written. */
export const REACHES_TYPED_HOST_NOTE = 'may call the server whose address the person connecting types in';

/** The credentials a connector's app sees: its secret fields that are not injected. What an install review names. */
export function credentialsTheAppSees<F extends Pick<VerticalConnectorField, 'key' | 'secret' | 'injectAs'>>(declaration: {
  readonly fields: readonly F[];
  readonly webhook?: { readonly secretField: string };
}): F[] {
  return declaration.fields.filter((f) => f.secret && !f.injectAs && f.key !== declaration.webhook?.secretField);
}

/**
 * The connection as one call carries it, its credential cut to what the running version's code is
 * handed. Decided per call, from that call's own declaration, since one connection's bindings may run
 * different versions.
 */
export function callConnectionFor(declaration: Pick<VerticalConnectorDeclaration, 'fields' | 'webhook'>, opened: ConnectorCallConnection): ConnectorCallConnection {
  return { ...opened, secret: credentialForCode(declaration, opened.secret) };
}

/**
 * An address a sent message names, optionally with a display name. The check is the email adapter's,
 * lax on purpose, and nothing is bounded the relay does not bound: a message it admits is a call.
 */
const connectorMailAddress = z.object({ email: z.string().regex(/^[^@\s]+@[^@\s]+$/), name: z.string().min(1).optional() }).strict();

/**
 * The message a `send` call carries (#3377, Microsoft 365 first): the relay's message after it was
 * validated, with each attachment named by its file and its size rather than carried. The bytes are
 * the platform's to read, as the sending connection, before the connector is called, and a hop does
 * not carry them: in process they are handed beside the call, in the order listed here.
 */
export const connectorSendMessage = z
  .object({
    from: connectorMailAddress,
    to: z.array(connectorMailAddress).min(1).max(500),
    replyTo: connectorMailAddress.optional(),
    subject: z.string().min(1),
    html: z.string().min(1),
    text: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
    attachments: z
      .array(z.object({ filename: z.string().min(1), contentType: z.string().min(1), size: z.number().int().nonnegative() }).strict())
      .max(EMAIL_RELAY_MAX_ATTACHMENTS),
  })
  .strict();
export type ConnectorSendMessage = z.infer<typeof connectorSendMessage>;

/**
 * The call, one shape per role, for a provider rule. Two instances exist and they differ only in
 * the rule and in what the probes, the sweep and the dispatch may carry beside the credential: a
 * vertical's call (dotted provider, nothing else) and a first-party connector script's (plain slug,
 * and the deployment's configuration). One factory, so a role added to one is added to both.
 */
function connectorCallRequestOf<
  P extends z.ZodType<string, string>,
  C extends z.ZodRawShape,
  S extends z.ZodRawShape,
  D extends z.ZodRawShape,
  N extends z.ZodRawShape,
  M extends z.ZodRawShape,
  R extends z.ZodRawShape,
  W extends z.ZodRawShape,
>(provider: P, probeExtra: C, sweepExtra: S, dispatchExtra: D, connectionExtra: N, sendExtra: M, reconcileExtra: R, sweepRoleExtra: W) {
  const connection = connectorCallConnectionOf(provider, connectionExtra);
  return z
    .discriminatedUnion('role', [
      z.object({ role: z.literal('probe-candidate'), provider, secret: z.record(z.string(), z.string()), ...probeExtra }).strict(),
      z.object({ role: z.literal('probe'), provider, connection, state: connectorCallState, ...probeExtra }).strict(),
      // #3377 (Scrive first): a console's read of what one connection has done, where answering it
      // calls the provider (the provider's own archive, or its current state joined onto the
      // connector's records). Connection-level, like a probe: no scope, and nothing written. `source`
      // and `live` are the console's own switches; the answer's `result` is `connectionActivity`. A
      // read that calls no provider is no call: the platform projects the connector's state itself.
      z
        .object({
          role: z.literal('activity'),
          provider,
          connection,
          state: connectorCallState,
          source: connectionActivitySource,
          live: z.boolean(),
          ...probeExtra,
        })
        .strict(),
      // A bind takes the sweep's extras (#3377, Microsoft 365 first): a first-party call's `config`,
      // which provider hosts the options are resolved against.
      z
        .object({
          role: z.literal('bind'),
          provider,
          connection,
          scopeId,
          options: z.record(z.string(), z.unknown()),
          ...sweepExtra,
        })
        .strict(),
      z
        .object({
          role: z.literal('sweep'),
          provider,
          connection,
          binding: verticalConnectorBinding,
          state: connectorCallState,
          ...sweepExtra,
          ...sweepRoleExtra,
        })
        .strict(),
      // #3377 (Scrive first): the return path of a connector whose own records say where an answer
      // lands, rather than a binding. One record (`record`, the connector's own key for it: Scrive's
      // signing instance) read against the provider and landed in the one scope that record names
      // (`scopeId`), which the platform opened the connection for. Scoped, like a sweep: it changes
      // that scope. `state` is the connection's; the answer's `result` is the connector's own.
      z
        .object({
          role: z.literal('reconcile'),
          provider,
          connection,
          scopeId,
          record: z.string().min(1).max(200),
          state: connectorCallState,
          ...sweepExtra,
          ...reconcileExtra,
        })
        .strict(),
      // #3376: the whole connection in one call. Connection-level, like a probe: the connector reads
      // the provider once and answers what each bound scope should land; the platform lands it, in
      // each scope's own deployment, through the binding's operation. `state` is the connection's.
      // It takes the sweep's extras (#3377, Planima first): a first-party call's `config`.
      z
        .object({
          role: z.literal('sweep-connection'),
          provider,
          connection,
          bindings: z
            .array(verticalConnectorBinding)
            .min(1)
            .max(CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS)
            .refine((bs) => new Set(bs.map((b) => b.scopeId)).size === bs.length, { message: 'a sweep-connection call names a scope once' }),
          state: connectorCallState,
          ...sweepExtra,
        })
        .strict(),
      // #3377 (Microsoft 365 first): one message sent as the connection, an address the platform has
      // already judged the connection may send as. Connection-level, like a probe: it reaches no scope,
      // and the platform chose the connection, read the attachments and decides what a failure means.
      // `state` is the connection's; the answer's `result` is `connectorSendResult`. It takes the
      // sweep's extras: a first-party call's `config`.
      z
        .object({
          role: z.literal('send'),
          provider,
          connection,
          message: connectorSendMessage,
          state: connectorCallState,
          ...sweepExtra,
          ...sendExtra,
        })
        .strict(),
      // #4315 (source-item-presign.md §4.4): one presigned read of one item of the scope's binding,
      // asked by the platform after it redeemed a person's proof. Scoped: the binding is the scope's,
      // and the connector resolves the item before it signs. The answer's `result` is
      // `sourcePresignAnswer`, and the platform judges the resolution and the link itself before
      // anyone sees it. `state` is the scope's; a presign writes none that matters.
      z
        .object({
          role: z.literal('presign'),
          provider,
          connection,
          scopeId,
          binding: verticalConnectorBinding,
          request: sourcePresignRequest,
          state: connectorCallState,
        })
        .strict(),
      // #4315 (source-item-presign.md §5.1): one step of an upload to the scope's binding, asked by the
      // platform after it redeemed a person's proof. Scoped, like a presign: the binding is the scope's,
      // and the key is the one the platform built. The answer's `result` is the step's
      // (`sourceUploadAnswers`), and the platform judges every link and resolution before anyone sees
      // it. `state` is the scope's; an upload step writes none that matters.
      z
        .object({
          role: z.literal('upload'),
          provider,
          connection,
          scopeId,
          binding: verticalConnectorBinding,
          request: sourceUploadCall,
          state: connectorCallState,
        })
        .strict(),
      // #4315 (source-item-presign.md §4.9): one file under the scope's binding for the platform's header
      // check. Scoped like `presign`, and handed `fetch` (it may list the folder) but no landing. The
      // answer's `result` is `sourcePresignSampleAnswer`; the platform signs that item itself with the
      // check's values through `presign`, judges it, and fetches one byte.
      z
        .object({
          role: z.literal('presign-sample'),
          provider,
          connection,
          scopeId,
          binding: verticalConnectorBinding,
          state: connectorCallState,
        })
        .strict(),
      // #4315 (source-item-presign.md §4.11): one task on one item of the scope's binding, asked by the
      // platform after it redeemed a proof minted for `process`. Handed `fetch`, as a sweep is, and no
      // landing: the answer's `result` is `sourceProcessAnswer`, whose `land` the platform lands through
      // the binding's operation only once `resolved` is judged inside the root.
      z
        .object({
          role: z.literal('process'),
          provider,
          connection,
          scopeId,
          binding: verticalConnectorBinding,
          request: sourceProcessRequest,
          state: connectorCallState,
        })
        .strict(),
      z
        .object({
          role: z.literal('dispatch'),
          provider,
          connection,
          scopeId,
          binding: verticalConnectorBinding.nullable(),
          event: domainEvent,
          state: connectorCallState,
          ...dispatchExtra,
        })
        .strict(),
    ])
    .superRefine(connectionIsForProvider);
}

/**
 * A call's connection is for the provider the call names: a credential for one provider is never
 * labelled and served as another's. A check on the union, so a union rebuilt from its members
 * (`connectorScriptCallRequest`) applies it again.
 */
function connectionIsForProvider(parsed: unknown, ctx: z.RefinementCtx): void {
  // Read structurally: the provider rule is generic here, which narrows nothing.
  const req = parsed as { provider: string; connection?: { provider: string } };
  if (req.connection && req.connection.provider !== req.provider) {
    ctx.addIssue({ code: 'custom', path: ['connection', 'provider'], message: `the connection is for ${req.connection.provider}, not ${req.provider}` });
  }
}

const verticalCallRequest = connectorCallRequestOf(verticalConnectorProvider, {}, {}, {}, recordedConnectionExtra, {}, {}, {});

/**
 * #4806: one verified webhook delivery, handed to the app after the platform answered the provider.
 * Connection-level, like `sweep-connection`: it carries every binding on the serving script and the
 * connection's state, read only, and answers `connectorConnectionSweepResult`, whose inputs the
 * platform lands in each scope. It answers no state writes: deliveries run side by side, under no
 * lease, so a cursor stays the sweep's. A vertical's role only; a first-party connector verifies its
 * own provider's callbacks in the control plane.
 */
export const connectorWebhookCall = z
  .object({
    role: z.literal('webhook'),
    provider: verticalConnectorProvider,
    connection: connectorCallConnection,
    bindings: z
      .array(verticalConnectorBinding)
      .max(CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS)
      .refine((bs) => new Set(bs.map((b) => b.scopeId)).size === bs.length, { message: 'a webhook call names a scope once' }),
    state: connectorCallState,
    delivery: connectorWebhookDelivery,
  })
  .strict();

/** The platform's call into a vertical's worker (§6.3), one per role. */
export const connectorCallRequest = z
  .discriminatedUnion('role', [...verticalCallRequest.options, connectorWebhookCall])
  .superRefine(connectionIsForProvider);
export type ConnectorCallRequest = z.infer<typeof connectorCallRequest>;

/** The sealed cells one first-party dispatch may carry opened (`connectorCallOpened`). */
export const CONNECTOR_CALL_MAX_OPENED_CELLS = 256;
/** The attachments one first-party dispatch may declare opened (`connectorCallOpened`). */
export const CONNECTOR_CALL_MAX_OPENED_ATTACHMENTS = 8;

/**
 * #3377 (D-73): what the platform opened for one first-party dispatch, carried in the call rather than
 * handed beside it as the delivery's doors. A sealed cell's private key never leaves the platform, so
 * the platform opens each cell the connector names and the call carries its value beside the cell it
 * came from (`keyId` and `ciphertext`, which the connector matches against the cell it reads). An
 * attachment is opened by the platform too, as the delivery: the call declares each one (its id, the
 * filename and content type of its record, and the length of its bytes), and the bytes travel with the
 * call, in the order declared, never inside it: as streams in process, and framed into the call's one body
 * over a hop (`connectorCallFrame`). Optional on a first-party dispatch; a vertical's call
 * carries none, since its connector is handed no sealed cell.
 */
export const connectorCallOpened = z
  .object({
    cells: z
      .array(
        z
          .object({
            keyId: z.string().min(1).max(200),
            ciphertext: z.string().min(1).max(8_192),
            value: z.string().max(4_096),
          })
          .strict(),
      )
      .max(CONNECTOR_CALL_MAX_OPENED_CELLS),
    attachments: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            filename: z.string().min(1).max(1024),
            contentType: z.string().min(1).max(255),
            length: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(CONNECTOR_CALL_MAX_OPENED_ATTACHMENTS)
      .refine((as) => new Set(as.map((a) => a.id)).size === as.length, { message: 'a call declares an attachment once' }),
  })
  .strict();
export type ConnectorCallOpened = z.infer<typeof connectorCallOpened>;

/** Keys a connector script's per-call configuration may carry. */
export const CONNECTOR_SCRIPT_CONFIG_MAX_KEYS = 16;

/**
 * The deployment's configuration for one call into a first-party connector script: which provider
 * environment, which host overrides. Sent by the control plane, which holds it, so a script holds
 * no configuration of its own and the hosts its egress admits are derived from the same values.
 * Never a credential: that travels as `secret` or `connection.secret`.
 */
export const connectorScriptConfig = z
  .record(z.string().min(1).max(64), z.string().max(2048))
  .refine((c) => Object.keys(c).length <= CONNECTOR_SCRIPT_CONFIG_MAX_KEYS, {
    message: `a connector script's configuration carries at most ${CONNECTOR_SCRIPT_CONFIG_MAX_KEYS} keys`,
  });

/** Bound fields one script call may carry a binding for. */
export const CONNECTOR_SCRIPT_BINDING_MAX_FIELDS = 16;

/**
 * D-81 inside a connector's own script (owner decision 2026-12-08, B16): the credential binding the
 * script ENFORCES on the call's `fetch`, by secret field, as the control plane's registration reads it
 * for this deployment and this credential (`credentialHosts`). A request carrying a bound value
 * somewhere its binding does not admit is refused before it is sent, and a redirect is judged hop by
 * hop, exactly as the control plane's own guard enforces in process.
 *
 * Every provider's binding is enforced (D-81), and a probe is sent to a script only where the deployed
 * script has declared that it reads one ({@link connectorScriptDescription}), carrying it. A script built
 * before the field existed refuses a call carrying it (the contract is strict) before anything is sent,
 * so a rollback between the declaration and the call leaves the credential nowhere but the script. A
 * call that carries none is held by the script to its connector's own declaration (Bolagsverket's is).
 */
export const connectorScriptCredentialBinding = z
  .record(z.string().min(1).max(64), credentialBinding)
  .refine((b) => Object.keys(b).length <= CONNECTOR_SCRIPT_BINDING_MAX_FIELDS, {
    message: `a connector script call carries a binding for at most ${CONNECTOR_SCRIPT_BINDING_MAX_FIELDS} fields`,
  });
export type ConnectorScriptCredentialBinding = z.infer<typeof connectorScriptCredentialBinding>;

/**
 * The door a first-party connector script answers what its version declares on (B16): a `GET`, which
 * the router sends with no credential, no body and no egress host. A script built before the door
 * existed answers 404 or 405, which declares nothing.
 */
export const CONNECTOR_DESCRIBE_PATH = '/internal/connector-describe';

/**
 * What a connector script's version declares, read before a credential is sent to it. `credentialBinding`:
 * it enforces a {@link connectorScriptCredentialBinding} its probes carry. Not strict, so a later version
 * may declare more and an older control plane still reads this.
 */
export const connectorScriptDescription = z.object({
  provider: firstPartyConnectorProvider,
  credentialBinding: z.boolean(),
  /**
   * It serves a `sweep` that lands through the door the call carries (§5.1). Absent from a version that
   * does not, which a control plane reads as no: that sweep stays in process.
   */
  sweepDoor: z.boolean().optional(),
});
export type ConnectorScriptDescription = z.infer<typeof connectorScriptDescription>;

/**
 * The same call, made to a first-party connector deployed as its own platform script rather than
 * run inside the control plane (docs/rfc/connector-scripts.md). The response is
 * `connectorCallResponse`, unchanged.
 *
 * `config` rides on the probes (and the `activity` read, which takes the probes' extras) and, since #3377, on the two scoped roles a first-party connector
 * needs the deployment's configuration for, so each is answered from the call alone rather than from
 * configuration handed beside it: `dispatch` (which provider environment a lookup reaches) and `sweep`
 * (which provider hosts one scope's poll reads, and the consent it is held to), and, with the sweep's
 * extras, `reconcile` (which provider environment a record is read back from), `send` (which provider
 * hosts a message is signed in and sent through), `sweep-connection`
 * (which provider host a whole connection's sweep reads) and `bind` (which provider hosts a binding's
 * options are resolved against). Optional on each, so
 * a call that carries none parses as before. A vertical's call carries none: it has no deployment
 * configuration of its own.
 *
 * A dispatch may also carry what the platform opened for it (`opened`, #3377): see {@link connectorCallOpened}.
 *
 * A first-party call has one role a vertical's has not: `checkout` (#3377, Stripe first), see
 * {@link connectorCheckoutCall}. `prepare` is no member either: it is a call of its own, made in the
 * control plane's process alone ({@link connectorPrepareCall}).
 */
const firstPartyCallRequest = connectorCallRequestOf(
  firstPartyConnectorProvider,
  // B16: only a probe (and the `activity` read, which takes the probes' extras) is sent to a script.
  { config: connectorScriptConfig.optional(), credentialBinding: connectorScriptCredentialBinding.optional() },
  { config: connectorScriptConfig.optional() },
  // D-73's Bolagsverket pilot: a dispatch placed on its script carries the credential's binding, for the script
  // to enforce, as a probe placed there carries it. One served in process is held by the guard and carries none.
  { config: connectorScriptConfig.optional(), opened: connectorCallOpened.optional(), credentialBinding: connectorScriptCredentialBinding.optional() },
  {},
  // §5.2 (owner decision 2026-12-08): a send placed on a script carries the nonce the platform claimed
  // for it, which the script's door consumes before anything is sent (`connector-send-nonce.ts`). A send
  // served in process crosses no wire and carries none.
  // D-81, B16: and the credential's binding, for the script to enforce, as a probe placed there carries it.
  { nonce: connectorCallNonce.optional(), credentialBinding: connectorScriptCredentialBinding.optional() },
  // §5.1 (owner decision 2026-12-08): a reconcile placed on a script carries the door the router signed for
  // it, through which it lands (`connector-landing-door.ts`), and the credential's binding, as a send does.
  // One served in process is handed its doors.
  { door: connectorLandingDoor.optional(), credentialBinding: connectorScriptCredentialBinding.optional() },
  // §5.1, for a scope's sweep (the same door, the same binding, both optional): a sweep placed on a script
  // that lands as it goes, through the door the router signed for it, as a reconcile does. A sweep served in
  // process carries neither, and a script built before these fields existed refuses a call carrying one
  // (the contract is strict), so a rollback between the declaration and the call sends nothing half.
  { door: connectorLandingDoor.optional(), credentialBinding: connectorScriptCredentialBinding.optional() },
);

/**
 * #3377 (D-73, Stripe first): a checkout opened inside a vertical's request. The vertical asks the
 * platform to open a payment for one of its records (`connectionCheckoutRequest`, through the relay);
 * the platform opens the connection the install pays through and makes this call, carrying the
 * credential, the scope the payment lands in and the request (`checkout`: the vertical's reference, the
 * lines, the return addresses). The answer's `result` is `connectionCheckoutResult`. Scoped, like a
 * `reconcile`: reopening a reference may land the outcome of the checkout it replaces in that scope.
 * `state` is the connection's. A first-party role only: a vertical-defined connector opens no checkout.
 */
export const connectorCheckoutCall = z
  .object({
    role: z.literal('checkout'),
    provider: firstPartyConnectorProvider,
    connection: connectorCallConnectionOf(firstPartyConnectorProvider, {}),
    scopeId,
    checkout: connectionCheckoutRequest.omit({ tenantId: true, scopeId: true, provider: true }),
    state: connectorCallState,
    config: connectorScriptConfig.optional(),
  })
  .strict();

// The members alone carry no union-level check: the provider rule is applied again, and reaches `checkout` too.
export const connectorScriptCallRequest = z
  .discriminatedUnion('role', [...firstPartyCallRequest.options, connectorCheckoutCall])
  .superRefine(connectionIsForProvider);
export type ConnectorScriptCallRequest = z.infer<typeof connectorScriptCallRequest>;

/**
 * The exact body a first-party script call is sent as: the call parsed, then serialized. The router
 * sends this and nothing else, and a send's nonce is bound to its digest (§5.2), so both sides take it
 * from here rather than each serializing what it holds.
 */
export function connectorScriptCallBody(request: unknown): string {
  return JSON.stringify(connectorScriptCallRequest.parse(request));
}

/**
 * #3377 (D-73, WooCommerce first): finish a credential a person entered, before it is checked and
 * stored: judge it, ask the provider what it is for, and answer the credential to store. `previous` is
 * the credential the connection holds, absent at a first connect; there is no connection to name yet.
 * The answer's `result` is {@link connectorPrepareResult}.
 *
 * The answer carries a credential, so the call is made in the control plane's own process and nowhere
 * else: it is deliberately not a member of {@link connectorScriptCallRequest}, which is all the router
 * sends a script ({@link connectorScriptCallBody} refuses it). Optional: a connector that prepares
 * nothing does not serve it. The offline half of a preparation (D-93 Q4) is no call.
 */
export const connectorPrepareCall = z
  .object({
    role: z.literal('prepare'),
    provider: firstPartyConnectorProvider,
    candidate: z.record(z.string(), z.string()),
    previous: z.record(z.string(), z.string()).optional(),
    config: connectorScriptConfig.optional(),
  })
  .strict();
export type ConnectorPrepareCall = z.infer<typeof connectorPrepareCall>;

/**
 * The roles a connector script's signed door covers (docs/rfc/connector-scripts.md §3.5, D-73): the
 * router signs a call to a script with its K-58 key only for these, behind its `CONNECTOR_SCRIPT_WIRE`
 * switch, and a script whose wire state is `signed-only` refuses every other role before it runs
 * anything, signed or not. A script keeps no nonce memory, so a role is listed only when a replay inside
 * the envelope's window acts on nothing outside: the probes mint a token and make one authenticated read.
 * A role that acts at the provider joins only once something stops a second act, and one that carries
 * bytes beside the call only once its declarations carry their digests.
 */
export const CONNECTOR_SCRIPT_SIGNED_ROLES = Object.freeze(['probe-candidate', 'probe'] as const);

/** The header a connector script answers its wire state in (`legacy-only`, `dual` or `signed-only`), for the router's log line. */
export const CONNECTOR_SCRIPT_WIRE_STATE_HEADER = 'x-substrat-wire-state';

const uses = z.array(connectionUseOutcome).max(CONNECTOR_CALL_MAX_USES);

/**
 * The vertical's answer. On `ok: false` no state write is applied; `refused` says the connector
 * threw `ConnectorRefusal` (terminal) rather than failing in a way worth retrying.
 *
 * A failure may also say what the platform reads off a throw (#3377), so a connector that answers
 * rather than throws loses nothing the drain decides from:
 *
 * - `status` — the HTTP status the failure carried: the provider's answer, or the problem
 *   catalog's for one of ours. What decides a dispatch's terminality (a non-retryable 4xx).
 * - `origin` — who refused (#841): `platform` before anything reached the provider, `provider`
 *   when it answered and refused, `unknown` when the two could not be told apart.
 * - `code` — the taxonomy code of a `platform` refusal, so it can be said precisely.
 * - `permission` — the permission key a `platform` refusal names (a landing or a delivery door the
 *   vertical refused), so the drain need not recover it from the message.
 * - `retryAfterSeconds` — how long the refuser asked to be left alone (a throttle's `Retry-After`),
 *   so a caller that retries waits at least that long (the email relay, #2102). At most a day:
 *   {@link connectorCallFailureOf} clamps a longer wait to it.
 *
 * All are optional and absent on an answer written before they existed, which the platform reads
 * as it always did: a failure with no status, attributed by no one. {@link connectorCallFailureOf}
 * reads them off a throw by the drain's own rules.
 */
/** The longest wait a failed call may ask for: a day. */
export const CONNECTOR_CALL_MAX_RETRY_AFTER_SECONDS = 86_400;

export const connectorCallFailure = z
  .object({
    ok: z.literal(false),
    refused: z.boolean(),
    error: z.string().min(1).max(600),
    uses,
    status: z.number().int().min(100).max(599).optional(),
    origin: platformRequestFailureOrigin.optional(),
    code: errorCode.optional(),
    permission: permissionKey.optional(),
    retryAfterSeconds: z.number().positive().max(CONNECTOR_CALL_MAX_RETRY_AFTER_SECONDS).optional(),
    /**
     * D-73's Bolagsverket pilot: what a `dispatch` placed on its script landed before it failed, as
     * {@link connectorCallLandings}. In process a dispatch lands through its scope door and then throws, and the
     * landing stays (Bolagsverket lands a refused credential's outcome, then fails terminally); over the hop the
     * platform lands these, then raises the failure, so the two placements leave the same rows and the same error.
     * Read by that caller alone; every other caller of a failure ignores it, as it did before the field.
     */
    land: connectorCallLandings.optional(),
    /**
     * A failed `sweep` that had begun nothing in its scope: no landing, no operation, no upload. An app's
     * connector lands in its own deployment, where the platform does not see it, so only the app's host can
     * say so. Counted by what was begun, never by what succeeded: a landing whose answer was lost was begun.
     * Absent says nothing either way.
     */
    nothingLanded: z.literal(true).optional(),
    /**
     * A failed `sweep` or `sweep-connection` that can only go on once a person has done something at the
     * provider. The platform then stops the scheduled calls until that is done, and says so on the connection.
     */
    waitsForPerson: connectorPersonWait.optional(),
    /**
     * A calendar-style connector that was sent on to another host than the one it was admitted to: the host, and
     * nothing else (no scheme, port, path or query), for the platform to judge and, if it admits it, call again with
     * that host admitted in the call's egress and in the credential's binding. The script trusts nothing the
     * platform says back and never receives a URL; this is a request, not a decision.
     */
    hop: z
      .object({ host: z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((f) => f.code === undefined || f.origin === 'platform', {
    path: ['code'],
    message: "a taxonomy code is carried only by a failure whose origin is 'platform'",
  })
  .refine((f) => f.permission === undefined || f.origin === 'platform', {
    path: ['permission'],
    message: "a permission key is carried only by a failure whose origin is 'platform'",
  });
export type ConnectorCallFailure = z.infer<typeof connectorCallFailure>;

/** What {@link connectorCallFailureOf} reads off a throw: the failure's fields beside its message. */
export type ConnectorCallFailureFacts = Pick<ConnectorCallFailure, 'status' | 'code' | 'permission' | 'retryAfterSeconds'> & {
  origin: PlatformRequestFailureOrigin;
};

/** The wait a throw asks for (`retryAfter`, seconds, as a sender sets it), clamped to a day; none when it asks for none. */
function retryAfterFieldOf(e: unknown): Pick<ConnectorCallFailure, 'retryAfterSeconds'> {
  const raw = (e as { retryAfter?: unknown } | null)?.retryAfter;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return {};
  return { retryAfterSeconds: Math.min(raw, CONNECTOR_CALL_MAX_RETRY_AFTER_SECONDS) };
}

/** The permission key a throw carries as a field (`permission`, or a problem's `extensions.permission`). */
function permissionFieldOf(e: unknown): ConnectorCallFailure['permission'] {
  const own = permissionKey.safeParse((e as { permission?: unknown } | null)?.permission);
  if (own.success) return own.data;
  const ext = permissionKey.safeParse((e as { extensions?: { permission?: unknown } } | null)?.extensions?.permission);
  return ext.success ? ext.data : undefined;
}

/**
 * What a connector's failed call says beside its message (#3377): spread into its `ok: false` answer,
 * so a connector that answers rather than throws loses nothing the drain decides from.
 *
 * Read by the rules the drain reads a throw by (control-plane-api's `attributeFailure`), so the
 * answer settles as the throw would have: a taxonomy code or a `ControlPlaneError` (a call the
 * platform made to the vertical, refused) is the platform's, a bare HTTP status is the provider's,
 * anything else is `unknown`. Only an HTTP status (100–599) is carried: a transport failure's 0 was
 * never terminal either. A platform refusal also carries the permission key it names, when the
 * throw holds one as a field; one spelled only in its message is left for the drain to read there.
 * Whoever refused, a throw's `retryAfter` (seconds) is carried as `retryAfterSeconds`.
 */
export function connectorCallFailureOf(e: unknown): ConnectorCallFailureFacts {
  const raw = (e as { status?: unknown } | null)?.status;
  const status = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  const http = status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {};
  const code: ErrorCode | undefined = errorCodeOf(e);
  const wait = retryAfterFieldOf(e);
  const platform = code !== undefined || (e as { name?: unknown } | null)?.name === 'ControlPlaneError';
  if (platform) {
    const permission = permissionFieldOf(e);
    return { ...http, origin: 'platform', ...(code !== undefined ? { code } : {}), ...(permission !== undefined ? { permission } : {}), ...wait };
  }
  if (status !== undefined) return { ...http, origin: 'provider', ...wait };
  return { origin: 'unknown', ...wait };
}

export const connectorCallResponse = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      result: z.unknown(),
      state: connectorCallStateWrites,
      swaps: connectorCallStateSwaps.optional(),
      land: connectorCallLandings.optional(),
      holds: connectorCallStateHolds.optional(),
      uses,
    })
    .strict(),
  connectorCallFailure,
]);
export type ConnectorCallResponse = z.infer<typeof connectorCallResponse>;

/**
 * `result` of a `send` call (#3377): the immediate outcome per recipient, on the email adapter's
 * neutral names (the kernel's `MailSendResult`), and the provider's id for the message when it gives one.
 */
export const connectorSendResult = z
  .object({
    delivered: z.array(z.string()).max(500),
    queued: z.array(z.string()).max(500),
    bounced: z.array(z.string()).max(500),
    messageId: z.string().min(1).max(998).optional(),
  })
  .strict();
export type ConnectorSendResult = z.infer<typeof connectorSendResult>;

/**
 * `result` of a `sweep` call. A `probe` or `probe-candidate` call answers `connectionProbe`, and an
 * `activity` call answers `connectionActivity`.
 */
export const connectorSweepResult = z.object({ landed: z.number().int().nonnegative(), more: z.boolean() });
export type ConnectorSweepResult = z.infer<typeof connectorSweepResult>;

/**
 * `result` of a `sweep-connection` call (#3376): per bound scope, the inputs the platform lands through
 * that scope's binding operation, in order, and connection-state writes that apply only once every one
 * of that scope's inputs landed. The answer's own `state` writes apply whenever the call succeeded, so
 * a cursor no scope may run ahead of is a per-scope write, and a value shared by every scope (a token,
 * a rate window) is the answer's. A scope the call carried and the result leaves out had nothing to land.
 */
export const connectorConnectionSweepResult = z
  .object({
    scopes: z
      .array(z.object({ scopeId, land: z.array(z.unknown()), state: connectorCallStateWrites.default([]) }).strict())
      .max(CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS)
      .superRefine((scopes, ctx) => {
        if (new Set(scopes.map((s) => s.scopeId)).size !== scopes.length) ctx.addIssue({ code: 'custom', message: 'a sweep-connection result names a scope once' });
        const lands = scopes.reduce((n, s) => n + s.land.length, 0);
        if (lands > CONNECTOR_CONNECTION_SWEEP_MAX_LANDS) {
          ctx.addIssue({ code: 'custom', message: `a sweep-connection result lands at most ${CONNECTOR_CONNECTION_SWEEP_MAX_LANDS} inputs, not ${lands}; answer more: true for the rest` });
        }
      }),
    more: z.boolean(),
  })
  .strict();
export type ConnectorConnectionSweepResult = z.infer<typeof connectorConnectionSweepResult>;

/**
 * `result` of a `bind` call: the options normalised, which the platform stores on the binding, and
 * optionally (#4315) the text a person reads as where the binding points ("the folder"), in the
 * connector's own words. The platform stores the text beside the binding (`sourceBindingLabelKey`) and
 * shows it on its own pages; it never reads a root of its own from it. An answer without it reads as it
 * did before the field existed.
 */
export const connectorBindResult = z.object({ options: z.record(z.string(), z.unknown()), label: sourceBindingLabel.optional() });
export type ConnectorBindResult = z.infer<typeof connectorBindResult>;

/**
 * `result` of a `prepare` call: the credential to store, with the expiry the provider knows (`null`
 * clears the one the connection holds, absent leaves it), or why it will not be stored, in words for
 * the person connecting. A refusal is the call's answer, not its failure: `422` for a credential that
 * will not do, `503` for a provider that did not say. Its words carry no credential.
 */
export const connectorPrepareResult = z.union([
  z.object({ secret: z.record(z.string(), z.string()), expiresAt: instant.nullable().optional() }).strict(),
  z.object({ refusal: z.object({ status: z.union([z.literal(422), z.literal(503)]), error: z.string().min(1).max(600) }).strict() }).strict(),
]);
export type ConnectorPrepareResult = z.infer<typeof connectorPrepareResult>;
