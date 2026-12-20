import { z } from 'zod';
import { connectionProbe, connectionProvider, type ConnectionId } from './connections.js';
import { credentialInjectionScheme } from './credential-injection.js';
import { permissionKey } from './ids.js';
import { outboundHost } from './outbound-host.js';
import {
  CONNECTOR_CALL_PATH,
  CONNECTOR_PROBE_PATH,
  connectorBindResult,
  connectorScriptCallRequest,
  connectorSweepResult,
} from './vertical-connector.js';

/**
 * A connector that lives outside this repository, uploaded as a release and run only after a staff
 * approval of its exact bytes (docs/rfc/outside-connectors.md §1–§2, #2614).
 *
 * A release is a set of modules, one of which is {@link OUTSIDE_CONNECTOR_MANIFEST_MODULE}: the
 * manifest below, as JSON. The control plane names the release by the digest it takes of the bytes
 * it received (the same digest a vertical's version is admitted on, #3612), so the manifest is
 * covered by the digest and its facts cannot change under an approval. A release's worker speaks the
 * connector worker protocol below, and runs as a script of its own per digest
 * ({@link outsideConnectorScriptName}) behind a narrow relay (RFC Q1, {@link outsideConnectorEgressCall}). A connection selects
 * its release by digest and moves between approved ones explicitly (Q2, {@link OutsideConnectorSelection}).
 */

/** The module that carries a release's manifest. */
export const OUTSIDE_CONNECTOR_MANIFEST_MODULE = 'substrat-connector.json';
/** The connector worker protocol majors this platform accepts. A release naming another is refused at upload. */
export const OUTSIDE_CONNECTOR_PROTOCOL_MAJORS: readonly number[] = [1];
/** A release's bytes, all modules together, as the control plane receives them. */
export const OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES = 10 * 1024 * 1024;
/** How many modules one release may carry. */
export const OUTSIDE_CONNECTOR_RELEASE_MAX_MODULES = 1000;

/**
 * The roles a first outside connector may declare (RFC §6 Q6): probe, bind, sweep and dispatch.
 * Callback, consent and mail need worker protocols of their own and are not offered.
 */
export const outsideConnectorRole = z.enum(['probe', 'bind', 'sweep', 'dispatch']);
export type OutsideConnectorRole = z.infer<typeof outsideConnectorRole>;

/**
 * An outside provider's slug: a plain lowercase slug. A dotted `<namespace>.<name>` is a
 * vertical-defined connector's (vertical-connectors.md §4), which a release can never claim.
 */
export const outsideConnectorProvider = connectionProvider.refine((p) => !p.includes('.'), {
  message: 'an outside connector provider is a plain slug; a dotted name is a namespaced connector',
});

/** A module's name in a release: relative, printable ASCII without spaces, never climbing out. */
export const outsideConnectorModuleName = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\x21-\x7e]+$/, 'a module name is printable ASCII without spaces')
  .refine((name) => !name.startsWith('/') && !name.includes('\\') && name.split('/').every((p) => p !== '' && p !== '.' && p !== '..'), {
    message: 'a module name is a relative path that does not climb',
  });

const uniqueStrings = <T extends z.ZodType<string>>(item: T, max: number) =>
  z.array(item).max(max).refine((list) => new Set(list).size === list.length, { message: 'each entry once' });

/** The keys every binding carries beside its options, which no option may be named. */
export const OUTSIDE_CONNECTOR_BINDING_FIXED_KEYS: readonly string[] = ['scopeId', 'operation', 'permission', 'tenantId', 'vertical'];
/** The longest string option, declared or not. */
export const OUTSIDE_CONNECTOR_BINDING_STRING_MAX = 1024;

const bindingOptionName = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,63}$/)
  .refine((name) => !OUTSIDE_CONNECTOR_BINDING_FIXED_KEYS.includes(name), { message: 'a name every binding already carries' });
const bindingOptionText = { label: z.string().min(1).max(128).optional(), description: z.string().min(1).max(512).optional() };
const finite = z.number().finite();
/**
 * One option a binding of a release takes (RFC §1, §3): a flat, typed field. The platform checks a
 * binding's options against the release's declaration before the release is called, and a connect or
 * bind form can be drawn from it; the release's own `bind` stays a second check. Deliberately small: no
 * nested objects and no pattern, since a pattern from an uploaded manifest is a regular expression the
 * platform would run on a person's input.
 */
export const outsideConnectorBindingOption = z.discriminatedUnion('type', [
  z
    .object({
      name: bindingOptionName,
      type: z.literal('string'),
      required: z.boolean().optional(),
      /** At most {@link OUTSIDE_CONNECTOR_BINDING_STRING_MAX}, which also holds when it is absent. */
      maxLength: z.number().int().min(1).max(1024).optional(),
      /** The values it may take, when it is a choice. */
      enum: uniqueStrings(z.string().min(1).max(256), 64)
        .refine((values) => values.length > 0, { message: 'at least one value' })
        .optional(),
      ...bindingOptionText,
    })
    .strict(),
  z
    .object({ name: bindingOptionName, type: z.literal('integer'), required: z.boolean().optional(), min: z.number().int().optional(), max: z.number().int().optional(), ...bindingOptionText })
    .strict()
    .refine((o) => o.min === undefined || o.max === undefined || o.min <= o.max, { message: 'min is above max' }),
  z
    .object({ name: bindingOptionName, type: z.literal('number'), required: z.boolean().optional(), min: finite.optional(), max: finite.optional(), ...bindingOptionText })
    .strict()
    .refine((o) => o.min === undefined || o.max === undefined || o.min <= o.max, { message: 'min is above max' }),
  z.object({ name: bindingOptionName, type: z.literal('boolean'), required: z.boolean().optional(), ...bindingOptionText }).strict(),
]);
export type OutsideConnectorBindingOption = z.infer<typeof outsideConnectorBindingOption>;

/**
 * The validator a release's declared binding options make: a strict object, so an option the release
 * did not declare is refused rather than dropped. An absent declaration takes no options.
 */
export function outsideConnectorBindingOptionsSchema(declared: readonly OutsideConnectorBindingOption[] | undefined) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const option of declared ?? []) {
    let field: z.ZodTypeAny;
    switch (option.type) {
      case 'string': {
        const text = z.string().max(option.maxLength ?? OUTSIDE_CONNECTOR_BINDING_STRING_MAX);
        field = option.enum ? text.refine((v) => option.enum!.includes(v), { message: `one of ${option.enum.join(', ')}` }) : text;
        break;
      }
      case 'integer':
      case 'number': {
        let n = option.type === 'integer' ? z.number().int() : z.number().finite();
        if (option.min !== undefined) n = n.min(option.min);
        if (option.max !== undefined) n = n.max(option.max);
        field = n;
        break;
      }
      case 'boolean':
        field = z.boolean();
        break;
    }
    shape[option.name] = option.required ? field : field.optional();
  }
  return z.object(shape).strict();
}

/**
 * What a release says about itself (RFC §1). Fixed by the digest: the manifest is one of the modules
 * the digest covers, so a later approval of the same digest sees the same facts.
 */
export const outsideConnectorManifest = z
  .object({
    provider: outsideConnectorProvider,
    /** The package and version the release was built from, recorded for review. Never what names it. */
    packageName: z.string().min(1).max(214).regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/),
    packageVersion: z.string().min(1).max(64).regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/),
    /** The connector worker protocol major the bundle targets. */
    protocolMajor: z.number().int().min(1),
    /** The module the worker's entry is. */
    entry: outsideConnectorModuleName,
    roles: uniqueStrings(outsideConnectorRole, 4).refine((r) => r.length > 0, { message: 'at least one role' }),
    /** The permission keys a connection of it holds standing (its landing keys). */
    grants: uniqueStrings(permissionKey, 64),
    /** The hosts it may call. */
    outbound: uniqueStrings(outboundHost, 64),
    /**
     * The credential's input fields, each with the hosts its value may be sent to (D-81) and how the
     * relay adds it to a request that names it by reference (`injectAs`, as a vertical connector's field
     * declares it). A release is never handed a value, so a field without `injectAs` is never sent.
     */
    credentialFields: z
      .array(
        z
          .object({
            name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/),
            sentTo: uniqueStrings(outboundHost, 16).refine((h) => h.length > 0, { message: 'at least one host' }),
            injectAs: credentialInjectionScheme.optional(),
          })
          .strict(),
      )
      .max(16)
      .refine((fields) => new Set(fields.map((f) => f.name)).size === fields.length, { message: 'each field once' }),
    /** The file-source contract version, for a connector that lands `fileSourceChange`. */
    fileSourceContract: z.number().int().min(1).optional(),
    /**
     * The options a binding of it takes ({@link outsideConnectorBindingOption}), checked by the platform
     * before the release is called. Absent: a binding takes none.
     */
    bindingOptions: z
      .array(outsideConnectorBindingOption)
      .max(32)
      .refine((options) => new Set(options.map((o) => o.name)).size === options.length, { message: 'each option once' })
      .optional(),
  })
  .strict();
export type OutsideConnectorManifest = z.infer<typeof outsideConnectorManifest>;

/** A source reference a reviewer records: an HTTPS repository and a full commit. */
export const outsideConnectorSourceReference = z
  .object({
    repository: z.string().min(1).max(1024).refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.search && !url.hash;
      } catch {
        return false;
      }
    }, { message: 'a source repository is an HTTPS URL with no credentials, query or fragment' }),
    commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  })
  .strict();

/** A release as it is uploaded: every module, base64. The control plane computes the digest itself. */
export const outsideConnectorReleaseUpload = z
  .object({
    modules: z
      .array(z.object({ name: outsideConnectorModuleName, contentBase64: z.string() }).strict())
      .min(1)
      .max(OUTSIDE_CONNECTOR_RELEASE_MAX_MODULES),
    /** Where the uploader says it came from. Recorded, never trusted: the digest names the release. */
    sourceReferences: z.array(outsideConnectorSourceReference).max(16).optional(),
  })
  .strict();
export type OutsideConnectorReleaseUpload = z.infer<typeof outsideConnectorReleaseUpload>;

/**
 * The isolation review an approval records (RFC §2): each condition, whether it is met and the
 * evidence. A condition recorded unmet is visible on the release and blocks its activation (Q3, owner
 * decision 2026-12-08): the platform refuses every use of the release while its live approval has one.
 */
export const OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS = ['egressLimitedToDeclaredHosts', 'credentialBehindRelay', 'resourceLimitsEnforced'] as const;
export type OutsideConnectorIsolationCondition = (typeof OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS)[number];

/** The audit rows of a release's life, written by `HostAdmin.recordOutsideConnectorRelease`. */
export type OutsideConnectorReleaseAudit =
  | {
      readonly action: 'upload';
      readonly provider: string;
      readonly digest: string;
      readonly manifest: OutsideConnectorManifest;
      readonly sourceReferences: readonly { readonly repository: string; readonly commit: string }[];
    }
  | {
      readonly action: 'approve';
      readonly provider: string;
      readonly digest: string;
      readonly approvalId: string;
      readonly reason: string;
      readonly manifest: OutsideConnectorManifest;
      readonly sourceReferences: readonly { readonly repository: string; readonly commit: string }[];
      readonly isolationReview: { readonly [C in OutsideConnectorIsolationCondition]: { readonly met: boolean; readonly evidence: string } };
    }
  | {
      readonly action: 'revoke';
      readonly provider: string;
      readonly digest: string;
      readonly approvalId: string;
      readonly reason: string;
      readonly emergency: boolean;
    };

/**
 * A connection's move to a release (RFC §3, Q2): `from` is the digest the caller read on it (`null`
 * when it has chosen none), `to` the approved one it holds afterwards, and `approvalId` the live
 * approval the move was admitted on. A rollback is the same move to an earlier digest.
 */
export interface OutsideConnectorSelection {
  readonly connectionId: ConnectionId;
  readonly from: string | null;
  readonly to: string;
  readonly approvalId: string;
}

/** How many of the connections holding a release a refused revoke names. */
export const OUTSIDE_RELEASE_HOLDERS_MAX = 10;

/** The admin action each step of a release's life is recorded as. */
export const OUTSIDE_CONNECTOR_RELEASE_ACTIONS = {
  upload: 'uploadOutsideConnectorRelease',
  approve: 'approveOutsideConnectorRelease',
  revoke: 'revokeOutsideConnectorRelease',
} as const satisfies { readonly [K in OutsideConnectorReleaseAudit['action']]: string };

/**
 * The connector worker protocol, major 1 (RFC §1, D-73): the one call contract every connector speaks,
 * `connectorScriptCallRequest` → `connectorCallResponse`, as a first-party connector script is called,
 * narrowed to what a release may be handed.
 *
 * - **The roles a manifest may declare**, each its own wire role: `probe` (a stored connection's), `bind`,
 *   `sweep`, `dispatch`. A call for a role the release's manifest does not declare is refused before it
 *   is sent. `probe-candidate` is not offered: it exists to carry a credential not stored yet.
 * - **Never a credential value** (target §8): the connection's `secret` is empty on every call. A
 *   credential is used by reference, through the platform's relay or the fence's injection, never read
 *   by the release's code.
 * - **No deployment configuration and nothing opened**: `config` and `opened` are first-party facts.
 *
 * The call is a `POST` of the request as JSON to the release's entry, at {@link outsideConnectorCallPath}
 * of its role, with {@link OUTSIDE_CONNECTOR_PROTOCOL_HEADER} naming the major, and the answer is a 200
 * carrying `connectorCallResponse` as JSON, whose `result` on success is the role's
 * ({@link outsideConnectorResultOf}). It is a fetch handler's contract, so it holds however the entry
 * is reached: a worker of its own per digest, a loaded isolate, or the control plane's own (RFC Q1).
 */
export const OUTSIDE_CONNECTOR_PROTOCOL_HEADER = 'x-substrat-connector-protocol';
/** The most bytes a release's answer may carry, read no further: state writes and a result, bounded. */
export const OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

/** One call into a release's worker: the connector script's call, narrowed by the protocol. */
export const outsideConnectorCallRequest = connectorScriptCallRequest.superRefine((parsed, ctx) => {
  const req = parsed as { role: string; connection?: { secret: Record<string, string> }; config?: unknown; opened?: unknown };
  if (!outsideConnectorRole.safeParse(req.role).success) {
    ctx.addIssue({ code: 'custom', path: ['role'], message: `an outside connector serves ${outsideConnectorRole.options.join(', ')}, not '${req.role}'` });
  }
  if (req.connection && Object.keys(req.connection.secret).length > 0) {
    ctx.addIssue({ code: 'custom', path: ['connection', 'secret'], message: 'an outside connector is never handed a credential value' });
  }
  if (req.config !== undefined) ctx.addIssue({ code: 'custom', path: ['config'], message: 'an outside connector is handed no deployment configuration' });
  if (req.opened !== undefined) ctx.addIssue({ code: 'custom', path: ['opened'], message: 'an outside connector is handed nothing opened' });
});
export type OutsideConnectorCallRequest = z.infer<typeof outsideConnectorCallRequest>;

/** The path a role's call takes on the release's entry: a probe's is the connection-level path. */
export function outsideConnectorCallPath(role: OutsideConnectorRole): string {
  return role === 'probe' ? CONNECTOR_PROBE_PATH : CONNECTOR_CALL_PATH;
}

/** What a successful answer's `result` is, per role. A dispatch's is the connector's own. */
export function outsideConnectorResultOf(role: OutsideConnectorRole): z.ZodType {
  switch (role) {
    case 'probe':
      return connectionProbe;
    case 'bind':
      return connectorBindResult;
    case 'sweep':
      return connectorSweepResult;
    case 'dispatch':
      return z.unknown();
  }
}

/**
 * The script a release runs as, in the outside connectors' own dispatch namespace (RFC §4, Q1 decided
 * 2026-12-08): one per approved digest. The digest covers the manifest, which names the provider, so
 * no two providers' releases share a script. Sixty hex digits keep the name inside the 63 characters
 * a script name may have.
 */
export const OUTSIDE_CONNECTOR_SCRIPT_PREFIX = 'oc-';
export function outsideConnectorScriptName(digest: string): string {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('an outside connector release digest is 64 lowercase hex characters');
  return `${OUTSIDE_CONNECTOR_SCRIPT_PREFIX}${digest.slice(0, 60)}`;
}

/**
 * The dispatch parameter the control plane sets on every call into a release's script, under this
 * name, and the only thing the relay (the outbound worker of that namespace) judges the script's
 * requests by. The script cannot see or change it: a dispatch's outbound parameters reach the
 * outbound worker alone. It names the one connection the call is made for, so a release cannot reach
 * another connection's credential by naming it, and the hosts its manifest declares.
 */
export const OUTSIDE_CONNECTOR_EGRESS_PARAMETER = 'OUTSIDE_CONNECTOR';
export const outsideConnectorEgressCall = z
  .object({
    provider: outsideConnectorProvider,
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    vertical: z.string().min(1).max(200),
    tenant: z.string().min(1).max(200),
    connection: z.string().min(1).max(200),
    hosts: uniqueStrings(outboundHost, 64),
  })
  .strict();
export type OutsideConnectorEgressCall = z.infer<typeof outsideConnectorEgressCall>;

/**
 * The ceilings one call into a release's script runs under, set by the dispatch itself (Workers for
 * Platforms' custom limits), so the manifest does not choose them: CPU time and subrequests.
 */
export const OUTSIDE_CONNECTOR_CALL_LIMITS = { cpuMs: 10_000, subRequests: 100 } as const;

/**
 * The provider's hold around a release's use (RFC §3). Every call into a release, a retried delivery
 * among them, first writes a start: a lease row in the directory, naming the release the call will run.
 * Only then is the release's approval read, so a start written after a revoke's row reads that revoke
 * and is refused. A revoke, once its row is written, waits until every start written before it has
 * ended or its lease has run out. The script's entry refuses a lease that has run out before any of the
 * release's own code is loaded ({@link OUTSIDE_CONNECTOR_START_LEASE_HEADER}), so no call that read the
 * approval as live can begin once the revoke has answered. A call that began before it may finish.
 */
export const OUTSIDE_CONNECTOR_START_LEASE_MS = 5_000;
/** The lease's end, as an ISO instant, on the request the control plane sends into a release's script. */
export const OUTSIDE_CONNECTOR_START_LEASE_HEADER = 'x-substrat-start-lease-expires';
/** The status the script's entry answers a call whose lease has run out, before loading the release. */
export const OUTSIDE_CONNECTOR_START_EXPIRED_STATUS = 412;
/** The header the start module marks that refusal with, so it is told apart from an answer of the release's own. */
export const OUTSIDE_CONNECTOR_START_REFUSED_HEADER = 'x-substrat-start';

/**
 * A start's ask (RFC §3): the connection a call is for and the release it holds now. A delivery names
 * itself: the first start of a delivery stamps the release on it, and every later start of the same
 * delivery runs that release, whatever the connection has moved to meanwhile, until it settles.
 */
export interface OutsideConnectorStartAsk {
  readonly provider: string;
  readonly digest: string;
  readonly connectionId: ConnectionId;
  readonly delivery?: { readonly key: string; readonly tenantId: string };
  readonly leaseMs: number;
}

/** A start written: its id, the release the call runs (a delivery's stamped one) and when its lease ends. */
export interface OutsideConnectorStart {
  readonly startId: string;
  readonly digest: string;
  readonly leaseExpiresAt: string;
}

/** What holds a release against a normal revoke: live connections that select it, deliveries stamped with it. */
export interface OutsideReleaseHolders {
  readonly connections: readonly ConnectionId[];
  readonly deliveries: readonly string[];
}
