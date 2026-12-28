/**
 * The uploader's half of RFC wire-signing step 2 (follow-on 3): what one upload gives the deployment
 * it goes to, and the capability record of it (§5, §6, §7, Q8).
 *
 * A deployment is given both issuers' public key lists, its own dispatch name for the audience
 * check and the state `dual`, all plain configuration, rewritten on every upload. Nothing is given
 * until the control plane's `WIRE_KEYS_ROLLOUT` says so: unset or `off` gives no deployment lists,
 * `canary:<vertical>` gives them to that one vertical's deployments only (the single canary the RFC
 * puts first in each environment), and `fleet` to every deployment. A setting that cannot be read
 * gives nothing. So with the setting unset, every upload is what it was before this existed.
 *
 * The lists are judged before they are given, by the function the platform's entry loads them with
 * (`wireUploadSettings`), so a deployment is never given lists its verifier would refuse: the upload
 * gives nothing instead, and says why. The state given is `dual`, unless the caller hands in the flip's
 * verdict (follow-on 7, `wire-down-channel.ts`): then a deployment whose own bundle can serve
 * `signed-only` (`wireSignedOnlyHolds`), and that nothing else holds, is given it, and any other is
 * given `dual`, with why.
 *
 * Every upload has a record, given lists or not, written from what the uploader built: whether the
 * bundle carries the platform's entry (which holds the verifier), the state, the audience and the key
 * ids, or why nothing was given. The vertical never declares any of it.
 */
import { PLATFORM_PASSES_MODULE, SCOPE_PROMPTS_BINDING, SOCIAL_RELAY_SELF_PROVEN_HEADER, WIRE_UP_CALL_FAMILIES, wireRolloutOf, type WireRollout, type WireAuthRecord, type WireUpCall } from '@substrat-run/contracts';
import { WIRE_UP_CALLS } from '@substrat-run/contracts/wire-up-calls';
import {
  wireUploadSettings,
  wireVerificationKeys,
  WIRE_ENVELOPE_TAG,
  WIRE_ENVELOPE_VERSION,
  WIRE_STREAM_MARKER_TAG,
  WIRE_UPLOAD_STATE,
  type WireGivenState,
} from '@substrat-run/contracts/wire-signing';
import { WIRE_NONCE_LEDGER, WIRE_NONCE_LEGACY_TABLE_NAMES } from '@substrat-run/kernel';
import { ownScripts, platformEntrySkipReason, platformHostDecision, registersScopeHost, withPlatformEntry } from './platform-entry.js';
import type { VerticalBundle } from './deploy.js';

/** The control plane's own settings for what its uploads give, as its env holds them. */
export interface WireUploadSettings {
  /** `WIRE_KEYS_ROLLOUT`: unset or `off`, `canary:<vertical>`, or `fleet`. */
  readonly rollout?: string;
  /** `WIRE_ROUTER_PUBLIC_KEYS`: the router's public keys, comma-separated. */
  readonly routerKeys?: string;
  /** `WIRE_PLATFORM_PUBLIC_KEYS`: the control plane's public keys, comma-separated. */
  readonly platformKeys?: string;
  /**
   * `WIRE_DOWN_CHANNEL` (RFC wire-signing §5, follow-on 7): unset, empty or `dual` keeps every
   * deployment `dual`; `signed-only` asks for the flip, which the uploader and the fleet walk give only
   * while its gate holds (`wireDownChannelFor`). Anything else is refused, and reads as `dual`.
   */
  readonly downChannel?: string;
  /**
   * `WIRE_CUTOVER_WINDOW_HOURS`: how many hours of clean cutover counts the flip's gate reads, 1 to the
   * week (`wireCutoverWindowOf`). Unset reads as the week; anything else holds the flip and reads as it.
   */
  readonly cutoverWindowHours?: string;
  /** Whether an upload gives its script the drain door (the control plane's `SCOPE_PROMPTS_WORKER`, #3374), which its drain asks then take. */
  readonly scopePrompts?: boolean;
}

/**
 * What the flip's gate decided for one upload or one walk pass (`wireDownChannelFor`): give
 * `signed-only` to a script that can serve it, or `dual` to every script, with why when the setting
 * asked for more. `held` is empty when it did not.
 */
export type WireDownChannelVerdict = { readonly give: 'signed-only' } | { readonly give: 'dual'; readonly held: readonly string[] };

/** Why a script is given `dual` though the flip's gate holds: what its own bundle cannot serve. Fixed sentences. */
export const WIRE_SIGNED_ONLY_SCRIPT_HOLDS = {
  envelope: 'it was uploaded without the platform entry, so it verifies nothing: push it again',
  versionOne:
    'its entry verifies version 1 only, so it would refuse every call the signers send on version 2, which today it serves on the shared credential beside it: push it again',
  streamMarker: 'its entry does not verify the stream marker, so it would refuse every signed streamed attachment upload: push it again',
  nonceStore:
    'its bundle carries no nonce store, so it would answer every signed call that changes state with a fault: push it again on a release whose scope host keeps nonces, or leave it in `dual` if it registers no host to keep them',
  /** An upload's alone: the counts are judged by a walk, so an upload keeps the state a walk left. */
  notWalked: 'an upload does not move a script from `dual`: the next applied walk does, on the script’s own counts',
} as const;

/**
 * What keeps one script's bundle from serving `signed-only`, from what its record states (or its
 * upload read): a platform entry that verifies version 2, the only one signed (K-66), and the
 * stream marker, and the scope's nonce store. Empty when it can. The lists, the same for every
 * script, are the gate's. An entry that verifies version 1 only is held as one: the signers send
 * version 2 in both environments, which such an entry refuses as malformed, so the shared credential
 * beside the call is all that serves it today. An idle one writes no line its own counts could hold it on.
 */
export function wireSignedOnlyHolds(entry: Pick<WireAuthRecord, 'envelope' | 'streamMarker' | 'nonceStore'>): string[] {
  const H = WIRE_SIGNED_ONLY_SCRIPT_HOLDS;
  const held: string[] = [];
  if (entry.envelope === null) held.push(H.envelope);
  else if (entry.envelope !== WIRE_ENVELOPE_VERSION) held.push(H.versionOne);
  if (entry.streamMarker !== 1) held.push(H.streamMarker);
  if (entry.nonceStore !== 1) held.push(H.nonceStore);
  return held;
}

/** Which deployments an upload gives lists to: contracts' one reading of the rollout setting (`wireRolloutOf`). */
export type WireKeysRollout = WireRollout;

/** The rollout setting's one reading, shared with the router (contracts' `wireRolloutOf`). */
export const wireKeysRolloutOf = wireRolloutOf;

/**
 * K-58 step 7 (W6): whether an app's uploads (its serving script, a version's own script, an
 * environment's script: row 11 step 1) are given values of their own in place of the
 * shared legacy credentials (`WIRE_CREDENTIAL_WITHDRAW`, read as the rollout setting is: `off`,
 * `canary:<app>` or `fleet`). A refused value withdraws nothing and says why, so a typo keeps every
 * script as it is rather than reaching one it did not name.
 */
export function wireCredentialWithdrawFor(value: unknown, vertical: string): { readonly withdraw: boolean; readonly refused?: string } {
  const setting = wireKeysRolloutOf(value);
  if ('refused' in setting) return { withdraw: false, refused: setting.refused };
  return { withdraw: setting.kind === 'fleet' || (setting.kind === 'canary' && setting.vertical === vertical) };
}

/** What one upload gives its deployment, and the record of it. */
export interface WireUpload {
  /** The vertical and the script the upload goes to. */
  readonly vertical: string;
  readonly deploymentRef: string;
  /** Plain configuration for the upload: both lists, the audience and the state, or nothing. */
  readonly bindings: readonly { readonly type: 'plain_text'; readonly name: string; readonly text: string }[];
  readonly record: WireAuthRecord;
  /** Why the setting or the lists were refused, when they were. Never a key. */
  readonly refusal: string | null;
  /** Why this script was given `dual` though the flip's gate gave `signed-only`: its bundle's holds, then the caller's. */
  readonly signedOnlyHeld?: readonly string[];
}

/**
 * What the upload of `bundle` to the script `deploymentRef`, a deployment of `vertical`, gives it
 * under `settings`, and the record of it. Gives nothing while the rollout is off or leaves the
 * vertical out, while the setting cannot be read, or while the lists would not load.
 */
export async function wireUploadFor(
  settings: WireUploadSettings | undefined,
  upload: {
    readonly vertical: string;
    readonly deploymentRef: string;
    readonly bundle: Pick<VerticalBundle, 'entry' | 'modules'> & Partial<Pick<VerticalBundle, 'supplySweeper' | 'supplyBroker'>>;
  },
  downChannel?: WireDownChannelVerdict,
  held: readonly string[] = [],
): Promise<WireUpload> {
  // The up-calls are read from the modules as uploaded: the platform's sweeper and broker, which
  // the uploader adds, make one of them (`withPlatformEntry` is what the uploader runs, and is pure).
  const entry: WireEntry = {
    ...wireEntryOf(upload.bundle),
    upCalls: wireUpCallsOf(withPlatformEntry(upload.bundle).modules, settings?.scopePrompts === true),
    ...(await wirePlatformHostOf(upload.bundle)),
  };
  return wireUploadGiven(settings, { vertical: upload.vertical, deploymentRef: upload.deploymentRef, entry }, downChannel, held);
}

/**
 * K-64 (#4187): the record's `platformHost`, when the release runs on the platform's prebuilt host, read
 * off the bundle as the push and the uploader read it (`platformHostDecision`), whatever this plane's
 * table says of the build: the reader judges the digest by its own table at every use. Nothing for a
 * release on its own entry, and nothing for one the decision refuses (the push refused it already).
 */
export async function wirePlatformHostOf(bundle: Pick<VerticalBundle, 'entry' | 'modules'>): Promise<Pick<WireEntry, 'platformHost'>> {
  const host = await platformHostDecision(bundle);
  return 'supply' in host && host.supply ? { platformHost: { digest: host.digest } } : {};
}

/**
 * Whether a bundle carries the platform's entry, which holds the verifier, as a record states it, and
 * whether its own scope host keeps the nonces a signed call spends (`wireNonceStoreOf`).
 */
export function wireEntryOf(
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
): Pick<WireEntry, 'envelope' | 'entrySkipped' | 'streamMarker' | 'nonceStore' | 'mcpLineCaller'> {
  const skipped = platformEntrySkipReason(bundle) ?? null;
  if (skipped !== null) return { envelope: null, entrySkipped: skipped };
  // The entry an upload gives verifies the stream marker (RFC §3.6, Q5) as well as both versions, and
  // admits the MCP line's caller row (K-66 amended, #4149).
  return {
    envelope: WIRE_ENVELOPE_VERSION,
    entrySkipped: null,
    streamMarker: 1,
    mcpLineCaller: 1,
    ...(wireNonceStoreOf(bundle.modules) ? { nonceStore: 1 as const } : {}),
  };
}

/** The claim as a scope host defines it, body and all: a comment or a string naming the method is not one. */
const DEFINES_THE_CLAIM = /\bclaimWireNonceLocal\s*\([^()]*\)\s*\{/;
/**
 * The statement that builds the table it spends a nonce in, which the table's name alone is not: the
 * ledger, or the table a kernel from before it builds (#5385), which a live bundle still carries.
 */
const BUILDS_THE_TABLE = new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?(?:${WIRE_NONCE_LEDGER}|${WIRE_NONCE_LEGACY_TABLE_NAMES[0]})\\b`);

/**
 * Whether the vertical keeps the nonces a signed call spends (RFC wire-signing §4), read from its own
 * modules as the platform's entry finds out at run time: the entry asks the scope host the bundle
 * registered (`nonceStoreOf`) for its claim. So a bundle has the store when all three are in it:
 *
 * - it registers a host (`registersScopeHost`): the registry key reaches a bundle only with
 *   `mountPlatformSurface`, or with an app's own registration, as the auth server's of its issuer object;
 * - the host defines the claim (`claimWireNonceLocal`);
 * - and the table it spends a nonce in is built.
 *
 * Names alone are no evidence. `@substrat-run/contracts` and the kernel name the method (in a comment a
 * bundler keeps) and the table in every bundle, so an auth server from before it
 * registered a store of its own read as keeping nonces, and in `signed-only` would have refused every
 * platform call that changes state.
 *
 * Text only, as `wireUpCallsOf` reads up-calls: a bundler keeps all three, a property the entry looks
 * up, a registry key and SQL text. A build that loses one reads as having no store, which keeps the
 * script in `dual`. The platform's own modules are never read: its entry and sweeper name the claim and
 * the key themselves, and would vouch for a host they only ask.
 */
export function wireNonceStoreOf(modules: VerticalBundle['modules']): boolean {
  const own = [...ownScripts({ modules })];
  return registersScopeHost({ modules }) && own.some((text) => DEFINES_THE_CLAIM.test(text)) && own.some((text) => BUILDS_THE_TABLE.test(text));
}

const isScriptModule = (m: VerticalBundle['modules'][number]) => m.contentType.includes('javascript') || /\.(m?js|cjs)$/.test(m.name);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Each family's paths as one pattern, each path whole: not followed by more of a path. */
const UP_CALL_PATTERNS = WIRE_UP_CALL_FAMILIES.map((family) => [family, new RegExp(`(?:${WIRE_UP_CALLS[family].map(escape).join('|')})(?![\\w/-])`)] as const);

/**
 * The up-call families (`WIRE_UP_CALLS`) whose route path the script modules write as text, in that
 * table's order. Every script module is read, the platform's included, since the supplied sweeper
 * makes one; an asset or a data module is not. Text only: a path assembled at run time is not seen.
 *
 * The container passes module (`PLATFORM_PASSES_MODULE`, D-85) is not read either. The worker imports
 * it only to publish each pass's source as text; the pass runs in a container that reaches nothing but
 * its door, so it makes no up-call. A pass built on a contracts root from before `/wire-up-calls` carries the up-call table,
 * every path in it, and read here it listed every family, the drain prompt beside the binding included.
 *
 * With `scopePrompts`, the script is given the drain door (#3374), and a module that names the door's
 * binding beside the drain route asks over it (`scopePromptOf`, which is the one place a kernel that
 * knows the door writes the route), so its drain prompt is no credential up-call. A module from before
 * the door names the route alone and still counts.
 *
 * The Auth Server's self-heal (`social-relay-self`) is made on the caller the egress proves alone
 * (#3374 (d)(2)), and a build since K-58 step 7's mark says so with `SOCIAL_RELAY_SELF_PROVEN_HEADER`,
 * which the control plane never lets in on the shared credential. A module naming the mark beside the
 * path is therefore no credential up-call. One built before names the path alone, may still send the
 * credential, and still counts.
 */
export function wireUpCallsOf(modules: readonly VerticalBundle['modules'][number][], scopePrompts = false): WireUpCall[] {
  const decoder = new TextDecoder();
  const found = new Set<WireUpCall>();
  for (const m of modules) {
    if (!isScriptModule(m) || m.name === PLATFORM_PASSES_MODULE) continue;
    const text = decoder.decode(m.content);
    for (const [family, pattern] of UP_CALL_PATTERNS) {
      if (family === 'drain-prompt' && scopePrompts && text.includes(SCOPE_PROMPTS_BINDING)) continue;
      if (family === 'social-relay-self' && text.includes(SOCIAL_RELAY_SELF_PROVEN_HEADER)) continue;
      if (!found.has(family) && pattern.test(text)) found.add(family);
    }
  }
  return WIRE_UP_CALL_FAMILIES.filter((f) => found.has(f));
}

/** What a push tells its builder about a bundle built on an older release than the platform's settings ask of it. Fixed sentences. */
export const WIRE_UPLOAD_WARNINGS = {
  drainPrompt:
    'this version asks for its scope drains with the shared credential, not over the drain binding the platform gives it: its bundle was built on an @substrat-run/adapter-cloudflare before 0.260. Push it again built on a current release',
  nonceStore:
    'this version keeps no nonces, so it cannot be moved to signed calls only and holds the platform there: either its bundle was built on an @substrat-run/adapter-cloudflare before 0.163, and pushing it again built on a current release mends it, or it registers no host to keep them (mountPlatformSurface registers one), and it stays as it is until it does',
} as const;

/**
 * The warnings a push answers with (#4347's rebuild round), from the record its upload just wrote: the
 * drain prompt still on the shared credential while the control plane gives the drain door, and no
 * nonce store on a script the wire is live for. Neither refuses the push: the version runs as it did.
 */
export function wireUploadWarnings(
  settings: Pick<WireUploadSettings, 'scopePrompts'> | undefined,
  record: Pick<WireAuthRecord, 'envelope' | 'state' | 'nonceStore' | 'upCalls'>,
): string[] {
  const W = WIRE_UPLOAD_WARNINGS;
  const warnings: string[] = [];
  if (settings?.scopePrompts === true && record.upCalls?.includes('drain-prompt')) warnings.push(W.drainPrompt);
  if (record.envelope !== null && record.state !== 'legacy-only' && record.nonceStore !== 1) warnings.push(W.nonceStore);
  return warnings;
}

/**
 * The newest envelope version an already-uploaded entry module verifies, read from its own text: an
 * entry built to parse version 2 carries its tag ({@link WIRE_ENVELOPE_TAG}), and one uploaded before
 * version 2 existed never does. For a script the walk reads back with no record, so it never
 * records an older entry as verifying version 2 (K-66, #3372). An upload knows its bundle carries the
 * current entry and records {@link WIRE_ENVELOPE_VERSION} without reading it.
 */
export function wireEntryEnvelopeOf(content: Uint8Array): 1 | 2 {
  return new TextDecoder().decode(content).includes(WIRE_ENVELOPE_TAG) ? 2 : 1;
}

/**
 * Whether an already-uploaded entry module verifies a streamed call's stream marker (RFC wire-signing
 * §3.6, Q5), read from its own text as {@link wireEntryEnvelopeOf} reads its version: an entry that
 * parses the marker carries its tag (`WIRE_STREAM_MARKER_TAG`), since the marker begins with it, and
 * one built before it never does. `undefined` is the record's absent field: it does not.
 */
export function wireEntryStreamMarkerOf(content: Uint8Array): 1 | undefined {
  return new TextDecoder().decode(content).includes(WIRE_STREAM_MARKER_TAG) ? 1 : undefined;
}

/**
 * The fleet MCP endpoint, the one route at which the router's route may name its caller (K-66 amended,
 * #4149; contracts' `wireCallerShapesOf`). The entry carries the verifier's table of such routes, so its
 * text holds this path only since the amendment: an entry built before it never names the endpoint.
 */
export const WIRE_MCP_LINE_ROUTE = '/api/mcp';

/**
 * Whether an already-uploaded entry module admits the MCP line's caller row (#4159), read from its own
 * text as {@link wireEntryStreamMarkerOf} reads the stream marker. `undefined` is the record's absent
 * field: it does not, and refuses the row as `caller`.
 */
export function wireEntryMcpLineCallerOf(content: Uint8Array): 1 | undefined {
  return new TextDecoder().decode(content).includes(WIRE_MCP_LINE_ROUTE) ? 1 : undefined;
}

/**
 * The record's half that is a fact about the bundle: its envelope version, or why the entry was left
 * off, whether it verifies the stream marker, and the up-calls it can make when they were read.
 */
export type WireEntry = Pick<WireAuthRecord, 'envelope' | 'entrySkipped' | 'upCalls' | 'streamMarker' | 'nonceStore' | 'mcpLineCaller' | 'perDeployment' | 'platformHost'>;

/**
 * `wireUploadFor` from a bundle's entry state already known (`wireEntryOf`, or a record of the
 * script's upload): what the settings give the script now, and the record of it. The fleet walk's
 * reading of the same rule, so a walked script and an uploaded one are given the same. Without the
 * flip's verdict, or with one that gives `dual`, the state is `dual`; with one that gives
 * `signed-only`, a script whose bundle can serve it (`wireSignedOnlyHolds`) and that the caller does not
 * hold is given it. `held` is the caller's reasons: the walk's, from the script's own counts
 * (`wireScriptCutoverHolds`), or an upload's, for a script a walk left `dual`.
 */
export async function wireUploadGiven(
  settings: WireUploadSettings | undefined,
  upload: { readonly vertical: string; readonly deploymentRef: string; readonly entry: WireEntry },
  downChannel?: WireDownChannelVerdict,
  held: readonly string[] = [],
): Promise<WireUpload> {
  const { vertical, deploymentRef } = upload;
  const entry: WireEntry = {
    envelope: upload.entry.envelope,
    entrySkipped: upload.entry.entrySkipped,
    ...(upload.entry.streamMarker !== undefined ? { streamMarker: upload.entry.streamMarker } : {}),
    ...(upload.entry.nonceStore !== undefined ? { nonceStore: upload.entry.nonceStore } : {}),
    ...(upload.entry.mcpLineCaller !== undefined ? { mcpLineCaller: upload.entry.mcpLineCaller } : {}),
    ...(upload.entry.upCalls !== undefined ? { upCalls: [...upload.entry.upCalls] } : {}),
    ...(upload.entry.platformHost !== undefined ? { platformHost: { digest: upload.entry.platformHost.digest } } : {}),
  };
  // Q10: per-deployment values ride only beside lists given. A script that would be given none keeps
  // no claim to them here; the walk refuses to withdraw the lists of a script that holds them.
  const perDeployment = upload.entry.perDeployment ? { perDeployment: { ...upload.entry.perDeployment } } : {};
  const nothing = (withheld: NonNullable<WireAuthRecord['withheld']>, refusal: string | null = null): WireUpload => ({
    vertical,
    deploymentRef,
    bindings: [],
    record: { ...entry, state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld },
    refusal,
  });
  const rollout = wireKeysRolloutOf(settings?.rollout);
  if ('refused' in rollout) return nothing('rollout-refused', rollout.refused);
  if (rollout.kind === 'off') return nothing('unconfigured');
  if (rollout.kind === 'canary' && rollout.vertical !== vertical) return nothing('not-in-rollout');
  // The flip (follow-on 7): the gate's verdict, then what this script's own bundle can serve, and what holds it.
  const signedOnlyHeld = downChannel?.give === 'signed-only' ? [...wireSignedOnlyHolds(entry), ...held] : [];
  const state: WireGivenState = downChannel?.give === 'signed-only' && signedOnlyHeld.length === 0 ? 'signed-only' : WIRE_UPLOAD_STATE;
  try {
    const given = await wireUploadSettings({
      routerKeys: settings?.routerKeys ?? '',
      platformKeys: settings?.platformKeys ?? '',
      audience: deploymentRef,
      state,
    });
    return {
      vertical,
      deploymentRef,
      bindings: given.settings.map((setting) => ({ type: 'plain_text', ...setting })),
      record: {
        ...entry,
        ...perDeployment,
        state,
        audience: deploymentRef,
        routerKids: given.routerKids,
        platformKids: given.platformKids,
        withheld: null,
      },
      refusal: null,
      ...(signedOnlyHeld.length > 0 ? { signedOnlyHeld } : {}),
    };
  } catch (error) {
    return nothing('lists-refused', await refusedList(settings, error));
  }
}

/**
 * Whether the settings themselves are refused: the rollout setting does not parse, or, where it gives
 * lists to anything, the lists do not load. `null` when they are usable, `off` included. An upload under
 * refused settings gives nothing and says why; the fleet walk refuses the whole pass instead, since
 * giving nothing to every script would withdraw the lists fleet-wide. The decision is the uploader's
 * own (`wireUploadGiven`, asked for a deployment inside the rollout), so the two cannot drift; the
 * reason names the setting, never a key.
 */
export async function wireSettingsRefusal(
  settings: WireUploadSettings | undefined,
): Promise<{ readonly withheld: 'rollout-refused' | 'lists-refused'; readonly reason: string } | null> {
  const rollout = wireKeysRolloutOf(settings?.rollout);
  const vertical = 'refused' in rollout || rollout.kind !== 'canary' ? 'wire-settings-check' : rollout.vertical;
  const given = await wireUploadGiven(settings, { vertical, deploymentRef: 'wire-settings-check', entry: { envelope: 1, entrySkipped: null } });
  const withheld = given.record.withheld;
  return given.refusal !== null && (withheld === 'rollout-refused' || withheld === 'lists-refused') ? { withheld, reason: given.refusal } : null;
}

/**
 * Why the lists were refused, naming the setting to fix: each list is loaded alone, and the first
 * that fails is named with its problem. When each loads alone (a key in both, or an audience the
 * encoder would not carry), the refusal is the one given. The parser's messages are fixed text
 * naming a problem, never a key.
 */
async function refusedList(settings: WireUploadSettings | undefined, error: unknown): Promise<string> {
  const problem = (e: unknown) => (e instanceof Error ? e.message : 'the list did not load').replace(/^a store public key/, 'a public key');
  for (const [name, router, platform] of [
    ['WIRE_ROUTER_PUBLIC_KEYS', settings?.routerKeys, undefined],
    ['WIRE_PLATFORM_PUBLIC_KEYS', undefined, settings?.platformKeys],
  ] as const) {
    const list = router ?? platform;
    if (!list?.trim()) return `${name} lists no key`;
    try {
      await wireVerificationKeys({ router, platform });
    } catch (e) {
      return `${name}: ${problem(e)}`;
    }
  }
  return problem(error);
}
