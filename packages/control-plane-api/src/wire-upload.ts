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
 * gives nothing instead, and says why. No code here can give a state other than `dual`: moving a
 * deployment to `signed-only` is the flip, a later and separate step. Beside the lists, and only while
 * the control plane's `WIRE_ENVELOPE_MIN` is `2`, a deployment is also told to refuse version 1 (K-66).
 *
 * Every upload has a record, given lists or not, written from what the uploader built: whether the
 * bundle carries the platform's entry (which holds the verifier), the state, the audience and the key
 * ids, or why nothing was given. The vertical never declares any of it.
 */
import { verticalSlug, WIRE_UP_CALL_FAMILIES, WIRE_UP_CALLS, type WireAuthRecord, type WireUpCall } from '@substrat-run/contracts';
import {
  wireEnvelopeMinOf,
  wireEnvelopeTag,
  wireUploadSettings,
  wireVerificationKeys,
  WIRE_ENVELOPE_VERSION,
  WIRE_STREAM_MARKER_TAG,
  WIRE_UPLOAD_STATE,
} from '@substrat-run/contracts/wire-signing';
import { platformEntrySkipReason, withPlatformEntry } from './platform-entry.js';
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
   * `WIRE_ENVELOPE_MIN`: exactly `2` refuses version 1 (K-66), by giving every deployment the rollout
   * gives lists to the setting its entry reads (`SUBSTRAT_WIRE_ENVELOPE_MIN`). Unset or anything else
   * gives nothing more. A person's step, once every signer has sent only version 2 for a week.
   */
  readonly envelopeMin?: string;
}

/** Which deployments an upload gives lists to. */
export type WireKeysRollout =
  | { readonly kind: 'off' }
  | { readonly kind: 'canary'; readonly vertical: string }
  | { readonly kind: 'fleet' };

const CANARY = 'canary:';

/**
 * The rollout setting's one reading. Unset, empty or `off` is off; `fleet` is every deployment;
 * `canary:<vertical>` is one vertical, named as the registry names it. Anything else is refused
 * with the reason, a second vertical in a canary included: the RFC's canary is one, before the rest.
 */
export function wireKeysRolloutOf(value: unknown): WireKeysRollout | { readonly refused: string } {
  if (value === undefined || value === null) return { kind: 'off' };
  if (typeof value !== 'string') return { refused: 'the rollout setting is not text' };
  const text = value.trim();
  if (text === '' || text === 'off') return { kind: 'off' };
  if (text === 'fleet') return { kind: 'fleet' };
  if (!text.startsWith(CANARY)) return { refused: 'the rollout setting is `off`, `canary:<vertical>` or `fleet`' };
  const vertical = text.slice(CANARY.length).trim();
  if (/[,\s]/.test(vertical)) return { refused: 'a canary names one vertical' };
  if (!verticalSlug.safeParse(vertical).success) return { refused: 'a canary names a vertical by its registry slug' };
  return { kind: 'canary', vertical };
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
): Promise<WireUpload> {
  // The up-calls are read from the modules as uploaded: the platform's sweeper and broker, which
  // the uploader adds, make one of them (`withPlatformEntry` is what the uploader runs, and is pure).
  const entry: WireEntry = { ...wireEntryOf(upload.bundle), upCalls: wireUpCallsOf(withPlatformEntry(upload.bundle).modules) };
  return wireUploadGiven(settings, { vertical: upload.vertical, deploymentRef: upload.deploymentRef, entry });
}

/** Whether a bundle carries the platform's entry, which holds the verifier, as a record states it. */
export function wireEntryOf(bundle: Pick<VerticalBundle, 'entry' | 'modules'>): Pick<WireEntry, 'envelope' | 'entrySkipped' | 'streamMarker'> {
  const skipped = platformEntrySkipReason(bundle) ?? null;
  // The entry an upload gives verifies the stream marker (RFC §3.6, Q5) as well as both versions.
  return skipped === null ? { envelope: WIRE_ENVELOPE_VERSION, entrySkipped: null, streamMarker: 1 } : { envelope: null, entrySkipped: skipped };
}

const isScriptModule = (m: VerticalBundle['modules'][number]) => m.contentType.includes('javascript') || /\.(m?js|cjs)$/.test(m.name);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Each family's paths as one pattern, each path whole: not followed by more of a path. */
const UP_CALL_PATTERNS = WIRE_UP_CALL_FAMILIES.map((family) => [family, new RegExp(`(?:${WIRE_UP_CALLS[family].map(escape).join('|')})(?![\\w/-])`)] as const);

/**
 * The up-call families (`WIRE_UP_CALLS`) whose route path the script modules write as text, in that
 * table's order. Every script module is read, the platform's included, since the supplied sweeper
 * makes one; an asset or a data module is not. Text only: a path assembled at run time is not seen.
 */
export function wireUpCallsOf(modules: readonly VerticalBundle['modules'][number][]): WireUpCall[] {
  const decoder = new TextDecoder();
  const found = new Set<WireUpCall>();
  for (const m of modules) {
    if (!isScriptModule(m)) continue;
    const text = decoder.decode(m.content);
    for (const [family, pattern] of UP_CALL_PATTERNS) {
      if (!found.has(family) && pattern.test(text)) found.add(family);
    }
  }
  return WIRE_UP_CALL_FAMILIES.filter((f) => found.has(f));
}

/**
 * The newest envelope version an already-uploaded entry module verifies, read from its own text: an
 * entry built to parse version 2 carries that version's tag (`wireEnvelopeTag(2)`), and one uploaded
 * before version 2 existed never does. For a script the walk reads back with no record, so it never
 * records an older entry as verifying version 2 (K-66, #3372). An upload knows its bundle carries the
 * current entry and records {@link WIRE_ENVELOPE_VERSION} without reading it.
 */
export function wireEntryEnvelopeOf(content: Uint8Array): 1 | 2 {
  return new TextDecoder().decode(content).includes(wireEnvelopeTag(2)) ? 2 : 1;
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
 * The record's half that is a fact about the bundle: its envelope version, or why the entry was left
 * off, whether it verifies the stream marker, and the up-calls it can make when they were read.
 */
export type WireEntry = Pick<WireAuthRecord, 'envelope' | 'entrySkipped' | 'upCalls' | 'streamMarker' | 'perDeployment'>;

/**
 * `wireUploadFor` from a bundle's entry state already known (`wireEntryOf`, or a record of the
 * script's upload): what the settings give the script now, and the record of it. The fleet walk's
 * reading of the same rule, so a walked script and an uploaded one are given the same.
 */
export async function wireUploadGiven(
  settings: WireUploadSettings | undefined,
  upload: { readonly vertical: string; readonly deploymentRef: string; readonly entry: WireEntry },
): Promise<WireUpload> {
  const { vertical, deploymentRef } = upload;
  const entry: WireEntry = {
    envelope: upload.entry.envelope,
    entrySkipped: upload.entry.entrySkipped,
    ...(upload.entry.streamMarker !== undefined ? { streamMarker: upload.entry.streamMarker } : {}),
    ...(upload.entry.upCalls !== undefined ? { upCalls: [...upload.entry.upCalls] } : {}),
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
  const envelopeMin = wireEnvelopeMinOf(settings?.envelopeMin);
  try {
    const given = await wireUploadSettings({
      routerKeys: settings?.routerKeys ?? '',
      platformKeys: settings?.platformKeys ?? '',
      audience: deploymentRef,
      envelopeMin,
    });
    return {
      vertical,
      deploymentRef,
      bindings: given.settings.map((setting) => ({ type: 'plain_text', ...setting })),
      record: {
        ...entry,
        ...perDeployment,
        state: WIRE_UPLOAD_STATE,
        audience: deploymentRef,
        routerKids: given.routerKids,
        platformKids: given.platformKids,
        withheld: null,
        // Recorded, so the walk's shortcut and the readiness report see a change of the setting (K-66).
        ...(envelopeMin === 2 ? { envelopeMin } : {}),
      },
      refusal: null,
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
