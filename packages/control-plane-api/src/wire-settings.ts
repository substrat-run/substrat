/**
 * The fleet walk's one write (RFC wire-signing follow-on 4): bring a deployed script's
 * `SUBSTRAT_WIRE_*` settings to what the control plane gives now, through the namespace's
 * script-settings endpoint, without uploading the script again.
 *
 * Only those (`WIRE_SETTING_NAMES`) are ever changed. Every other binding goes back exactly as it was read, and a
 * secret is never read back at all: the endpoint answers a secret's name and type without its value,
 * so secrets ride `keep_bindings`, as the store patcher's do (`createWfpBindingsPatcher`). Nothing
 * here logs, stores or echoes a binding's value; a failure names the script, the status, and binding
 * NAMES only.
 *
 * It writes nothing when they already match. Otherwise it re-reads before it writes and verifies
 * after. It writes nothing from a read showing a service binding without the props its upload gave it
 * (`propsUnread`): the endpoint answers a service binding's type, name, service, environment and
 * entrypoint and never its props (read on TEST, 17 Dec, on a script only an upload had written), so a
 * write would send such a binding back without them, and the entrypoint behind it refuses every call. It writes nothing from a read it cannot recognise as the script's own (`unidentified`): an
 * empty list, or one carrying neither identity setting its upload gives it, or another script's. The
 * write sends back what was read, so a read missing the script's bindings would otherwise be written
 * over the script and then verify, and the walk would record a stripped script as current.
 *
 * A script's bindings are also written by its uploads and by a store attached to one of its scopes.
 * The walk is not run while a push or promote of the same vertical is in flight, and every walk ends
 * with a confirming pass, which is mandatory.
 */
import {
  EGRESS_GATE_BINDING,
  EGRESS_GATE_ENTRYPOINT,
  ISSUER_MAIL_BROKER_BINDING,
  ISSUER_MAIL_BROKER_ENTRYPOINT,
  LAKE_SEALER_BINDING,
  LAKE_SEALER_ENTRYPOINT,
  PASS_PUBLIC_READS_BINDING,
  PASS_PUBLIC_READS_ENTRYPOINT,
  SCOPE_PROMPTS_BINDING,
  SCOPE_PROMPTS_ENTRYPOINT,
  SUPERVISOR_RELAY_BINDING,
  SUPERVISOR_RELAY_ENTRYPOINT,
  type WireAuthRecord,
} from '@substrat-run/contracts';
import { WIRE_AUDIENCE_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_ROUTER_KEYS_VAR, WIRE_STATE_VAR, wireUploadSettings } from '@substrat-run/contracts/wire-signing';
import { SCOPE_WORK_VERTICAL_BINDING } from '@substrat-run/kernel';

/** The settings the walk owns, and no other: the four K-58 gives. */
const WIRE_SETTING_NAMES: readonly string[] = Object.freeze([WIRE_ROUTER_KEYS_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_AUDIENCE_VAR, WIRE_STATE_VAR]);
const OWNED = new Set(WIRE_SETTING_NAMES);

/** Binding types whose values the endpoint never returns: carried by `keep_bindings`, never sent. */
export const SECRET_BINDING_TYPES: readonly string[] = Object.freeze(['secret_text', 'secret_key']);
const SECRET = new Set(SECRET_BINDING_TYPES);

/**
 * The service bindings an upload gives a script with `props` naming who calls (the app, and for some its
 * version and hosts), by name, with the entrypoint each reaches (`wfp.ts`). The entrypoint behind each
 * reads the caller from those props alone, so one written back without them refuses every call: the
 * drain door answers each of the script's drain asks 503, and the script never falls back.
 */
export const UPLOAD_PROPS_BINDINGS: ReadonlyMap<string, string> = new Map([
  [SCOPE_PROMPTS_BINDING, SCOPE_PROMPTS_ENTRYPOINT],
  [LAKE_SEALER_BINDING, LAKE_SEALER_ENTRYPOINT],
  [SUPERVISOR_RELAY_BINDING, SUPERVISOR_RELAY_ENTRYPOINT],
  [ISSUER_MAIL_BROKER_BINDING, ISSUER_MAIL_BROKER_ENTRYPOINT],
  [PASS_PUBLIC_READS_BINDING, PASS_PUBLIC_READS_ENTRYPOINT],
  [EGRESS_GATE_BINDING, EGRESS_GATE_ENTRYPOINT],
]);

const hasProps = (b: ScriptBinding) => typeof b['props'] === 'object' && b['props'] !== null;

/**
 * The service bindings, by name, not read as an upload gives them: one with an entrypoint and no props
 * (every entrypoint binding the platform gives carries them), or one the upload gives with props read
 * without its entrypoint or its props. A write sends back what was read, so such a read is never written
 * from; and since the read written from carries them, a read after the write that lost them differs.
 */
export function propsUnread(bindings: readonly ScriptBinding[]): string[] {
  const names = bindings.filter((b) => {
    if (b.type !== 'service') return false;
    const entrypoint = b['entrypoint'];
    if (typeof entrypoint === 'string' && entrypoint !== '' && !hasProps(b)) return true;
    const given = UPLOAD_PROPS_BINDINGS.get(b.name);
    return given !== undefined && (entrypoint !== given || !hasProps(b));
  });
  return [...new Set(names.map((b) => b.name))].sort();
}

/** The version a script runs, as its upload injected it (#1242). */
export const VERSION_ID_VAR = 'SUBSTRAT_VERSION_ID';

/** How many times a change between the two reads is retried from the newer read. */
export const CONCURRENT_RETRIES = 3;

/** One binding as the settings endpoint answers it. */
export interface ScriptBinding {
  readonly type: string;
  readonly name: string;
  readonly [field: string]: unknown;
}

/** The namespace's script-settings endpoint: read a script's bindings, write them back. */
export interface WireSettingsApi {
  /** `signal`, when given, ends the request. */
  read(script: string, signal?: AbortSignal): Promise<readonly ScriptBinding[]>;
  write(script: string, body: { readonly bindings: readonly ScriptBinding[]; readonly keep_bindings: readonly string[] }): Promise<void>;
  /**
   * How long to wait before each further read when the read after a write does not hold what was
   * written, for an endpoint whose read can lag its own write. Absent, the first read after decides.
   */
  readonly rereadAfterWriteMs?: readonly number[];
}

/**
 * The settings endpoint's reread schedule: Cloudflare has answered the read right after a write with the
 * value from before it (a write that did land, held as `verify`), so a read that differs is asked again
 * after 1, 2 and 4 s before it is a verify failure. A real difference still is one, 7 s later.
 */
export const WFP_REREAD_AFTER_WRITE_MS: readonly number[] = Object.freeze([1_000, 2_000, 4_000]);

/** What a desired state is: the owned settings with their text, or none of them (withdrawn). */
export type WireSettingsWanted = readonly { readonly name: string; readonly text: string }[];

export type WireSettingsOutcome =
  /** They already match: nothing was written. */
  | { readonly outcome: 'unchanged' }
  /** A dry run: what would change, by name. Nothing was written. */
  | { readonly outcome: 'would-change'; readonly changes: readonly string[] }
  /** Written and verified. */
  | { readonly outcome: 'updated'; readonly changes: readonly string[] }
  /** The bindings kept changing between the two reads: nothing was written. */
  | { readonly outcome: 'concurrent-change' }
  /** A serving script whose version is not the one served: nothing was written, or the serve moved after it was. */
  | { readonly outcome: 'serve-in-flight'; readonly written: boolean }
  /**
   * Written, but the read after it differs, in these binding names; `types` says, for each, the binding
   * types the write expected under that name and the types read after it (the same types: another value).
   */
  | { readonly outcome: 'verify'; readonly bindings: readonly string[]; readonly types: readonly WireBindingTypes[] }
  /**
   * A setting the walk owns is stored on the script as a secret binding: nothing was written. A write
   * sends it as plain text, which replaces the secret, and a secret's value cannot be read to compare.
   */
  | { readonly outcome: 'secret-held'; readonly bindings: readonly string[] }
  /** A read before the write is not recognisably the script's own (`recognised`): nothing was written. */
  | { readonly outcome: 'unidentified' }
  /**
   * A write is wanted, and a read before it shows service bindings, by name, without the props (or
   * entrypoint) their upload gave them (`propsUnread`): nothing was written, since the write would send
   * them back so. A script whose settings already match is `unchanged` instead: nothing would be written.
   */
  | {
      readonly outcome: 'props-unread';
      readonly bindings: readonly string[];
      /** The owned settings that differ from what is wanted, by name. */
      readonly changes: readonly string[];
      /** What they say as read, or null where they do not read as settings an upload gives. */
      readonly carried: WireSettingsCarried | null;
    };

/** The owned settings a script carries, in a record's terms: public key ids, never a key. */
export type WireSettingsCarried = Pick<WireAuthRecord, 'state' | 'audience' | 'routerKids' | 'platformKids'>;

/** Read them off a script's bindings, or null where one is missing, is no plain text or does not load. */
async function carriedBy(bindings: readonly ScriptBinding[]): Promise<WireSettingsCarried | null> {
  const [routerKeys, platformKeys, audience, state] = WIRE_SETTING_NAMES.map((name) => plainText(bindings, name));
  if (routerKeys === undefined || platformKeys === undefined || audience === undefined || (state !== 'dual' && state !== 'signed-only')) return null;
  try {
    const { routerKids, platformKids } = await wireUploadSettings({ routerKeys, platformKeys, audience, state });
    return { state, audience, routerKids, platformKids };
  } catch {
    return null;
  }
}

/** One differing name after a write: the binding types expected under it, and those read. Never a value. */
export interface WireBindingTypes {
  readonly name: string;
  readonly expected: readonly string[];
  readonly read: readonly string[];
}

/**
 * Who the script is, as its upload names it in its settings: the vertical's slug
 * (`SUBSTRAT_VERTICAL`, #3316) and, for a version's own script, the version (`SUBSTRAT_VERSION_ID`,
 * #1242). A serving script's version is `servedVersion`'s to judge, since it moves at a promote.
 */
export interface WireScriptIdentity {
  readonly vertical: string;
  readonly versionId?: string;
}

/** A binding's identity: its type and name. Two bindings of one name and different types are two. */
const keyOf = (b: ScriptBinding) => `${b.type}:${b.name}`;

/** The plain-text value of one of them, or `undefined` when the script does not carry it as plain text. */
function plainText(bindings: readonly ScriptBinding[], name: string): string | undefined {
  const b = bindings.find((x) => x.name === name);
  return b && b.type === 'plain_text' && typeof b['text'] === 'string' ? (b['text'] as string) : undefined;
}

/** The names among the owned settings whose value (or presence, or type) differs from what is wanted. */
export function wireSettingsChanges(bindings: readonly ScriptBinding[], wanted: WireSettingsWanted): string[] {
  const want = new Map(wanted.map((w) => [w.name, w.text]));
  const changes: string[] = [];
  for (const name of WIRE_SETTING_NAMES) {
    const present = bindings.filter((b) => b.name === name);
    const text = want.get(name);
    if (text === undefined ? present.length > 0 : present.length !== 1 || plainText(bindings, name) !== text) changes.push(name);
  }
  return changes;
}

/**
 * A comparable form of what was read: every binding by identity, a non-secret one with all its
 * fields, a secret one by name and type alone (its value is never in the answer, and never used).
 */
function snapshot(bindings: readonly ScriptBinding[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of bindings) {
    out.set(keyOf(b), SECRET.has(b.type) ? '' : JSON.stringify(Object.keys(b).sort().map((k) => [k, b[k]])));
  }
  return out;
}

/**
 * Whether a read is the script's own: not empty, carrying at least one of the two identity settings
 * (a script uploaded before either has neither, and is pushed again before a walk writes it), and
 * none naming another script. A read that is not is never written from.
 */
function recognised(bindings: readonly ScriptBinding[], identity: WireScriptIdentity): boolean {
  const vertical = plainText(bindings, SCOPE_WORK_VERTICAL_BINDING);
  const version = plainText(bindings, VERSION_ID_VAR);
  if (vertical === undefined && version === undefined) return false;
  if (vertical !== undefined && vertical !== identity.vertical) return false;
  return identity.versionId === undefined || version === undefined || version === identity.versionId;
}

const sameSnapshot = (a: Map<string, string>, b: Map<string, string>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** The owned settings a script holds as a secret binding, by name. */
function secretHeld(bindings: readonly ScriptBinding[]): string[] {
  return [...new Set(bindings.filter((b) => OWNED.has(b.name) && SECRET.has(b.type)).map((b) => b.name))].sort();
}

/** For each name, the binding types under it in each of two snapshots. */
function typesOf(names: readonly string[], expected: Map<string, string>, read: Map<string, string>): WireBindingTypes[] {
  const under = (m: Map<string, string>, name: string) =>
    [...m.keys()].filter((k) => k.slice(k.indexOf(':') + 1) === name).map((k) => k.slice(0, k.indexOf(':'))).sort();
  return names.map((name) => ({ name, expected: under(expected, name), read: under(read, name) }));
}

/** The binding names whose snapshot differs between two reads, a name once. */
function differingNames(before: Map<string, string>, after: Map<string, string>): string[] {
  const names = new Set<string>();
  for (const [k, v] of before) if (after.get(k) !== v) names.add(k.slice(k.indexOf(':') + 1));
  for (const k of after.keys()) if (!before.has(k)) names.add(k.slice(k.indexOf(':') + 1));
  return [...names].sort();
}

/** The write body: every non-secret binding as read but the owned ones, then those wanted. */
function bodyOf(bindings: readonly ScriptBinding[], wanted: WireSettingsWanted) {
  return {
    bindings: [
      ...bindings.filter((b) => !SECRET.has(b.type) && !OWNED.has(b.name)),
      ...wanted.map((w) => ({ type: 'plain_text', name: w.name, text: w.text })),
    ],
    keep_bindings: SECRET_BINDING_TYPES,
  };
}

/**
 * Bring `script`'s owned settings to `wanted` (as the uploader gives them, or none to withdraw them). With `apply`
 * false it only reads: the write is unreachable. Every read before the write is held to `identity`,
 * a dry run's included, so a pass that would refuse to write says so before it is applied. With `servedVersion`, the script is a serving
 * script and that is the version the directory says it serves; `servedVersionAfter` reads the
 * directory again after the write.
 */
export async function applyWireSettings(
  api: WireSettingsApi,
  script: string,
  wanted: WireSettingsWanted,
  opts: {
    readonly apply: boolean;
    readonly identity: WireScriptIdentity;
    readonly servedVersion?: string;
    readonly servedVersionAfter?: () => Promise<string | null>;
  },
): Promise<WireSettingsOutcome> {
  const servesOther = (bindings: readonly ScriptBinding[]) =>
    opts.servedVersion !== undefined && plainText(bindings, VERSION_ID_VAR) !== opts.servedVersion;
  let current = await api.read(script);
  if (!recognised(current, opts.identity)) return { outcome: 'unidentified' };
  const secret = secretHeld(current);
  if (secret.length > 0) return { outcome: 'secret-held', bindings: secret };
  if (servesOther(current)) return { outcome: 'serve-in-flight', written: false };
  let changes = wireSettingsChanges(current, wanted);
  if (changes.length === 0) return { outcome: 'unchanged' };
  // Only where something would be written: a current script is current, whatever the read cannot show.
  const unread = propsUnread(current);
  if (unread.length > 0) return { outcome: 'props-unread', bindings: unread, changes, carried: await carriedBy(current) };
  if (!opts.apply) return { outcome: 'would-change', changes };

  for (let attempt = 1; ; attempt++) {
    const again = await api.read(script);
    if (sameSnapshot(snapshot(current), snapshot(again))) break;
    if (attempt >= CONCURRENT_RETRIES) return { outcome: 'concurrent-change' };
    current = again;
    if (!recognised(current, opts.identity)) return { outcome: 'unidentified' };
    const secretNow = secretHeld(current);
    if (secretNow.length > 0) return { outcome: 'secret-held', bindings: secretNow };
    if (servesOther(current)) return { outcome: 'serve-in-flight', written: false };
    changes = wireSettingsChanges(current, wanted);
    if (changes.length === 0) return { outcome: 'unchanged' };
    const unreadNow = propsUnread(current);
    if (unreadNow.length > 0) return { outcome: 'props-unread', bindings: unreadNow, changes, carried: await carriedBy(current) };
  }

  const body = bodyOf(current, wanted);
  await api.write(script, body);
  // What the read after must hold: the body as sent, and every secret read before (kept, not sent).
  // The read it was built from carried every upload-given binding as the upload gave it (`propsUnread`
  // refused one that did not), so this is also what the upload set, props included.
  const expected = snapshot([...body.bindings, ...current.filter((b) => SECRET.has(b.type))]);
  let read = snapshot(await api.read(script));
  let differing = differingNames(expected, read);
  // A read that lags the write is asked again on the endpoint's schedule; one that still differs is held.
  for (const ms of api.rereadAfterWriteMs ?? []) {
    if (differing.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, ms));
    read = snapshot(await api.read(script));
    differing = differingNames(expected, read);
  }
  if (differing.length > 0) return { outcome: 'verify', bindings: differing, types: typesOf(differing, expected, read) };
  if (opts.servedVersionAfter && (await opts.servedVersionAfter()) !== opts.servedVersion) return { outcome: 'serve-in-flight', written: true };
  return { outcome: 'updated', changes };
}

/**
 * The `WireSettingsApi` over the namespace's script-settings endpoint. A failure names the script and
 * the status only, never a response body: the body of a settings answer holds binding values.
 */
export function createWfpWireSettingsApi(opts: { readonly accountId: string; readonly namespace: string; readonly apiToken: string }): WireSettingsApi {
  const urlOf = (script: string) =>
    `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
    `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(script)}/settings`;
  const auth = { authorization: `Bearer ${opts.apiToken}` };
  return {
    rereadAfterWriteMs: WFP_REREAD_AFTER_WRITE_MS,
    async read(script, signal) {
      const res = await fetch(urlOf(script), { headers: auth, ...(signal ? { signal } : {}) });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`the settings of '${script}' could not be read (${res.status})`);
      }
      const parsed = (await res.json().catch(() => null)) as { result?: { bindings?: unknown }; bindings?: unknown } | null;
      const bindings = parsed?.result?.bindings ?? parsed?.bindings;
      if (!Array.isArray(bindings) || !bindings.every((b) => b && typeof b === 'object' && typeof b.type === 'string' && typeof b.name === 'string')) {
        throw new Error(`the settings of '${script}' did not read as a list of bindings`);
      }
      return bindings as ScriptBinding[];
    },
    async write(script, body) {
      const form = new FormData();
      form.set('settings', new Blob([JSON.stringify(body)], { type: 'application/json' }), 'settings.json');
      const res = await fetch(urlOf(script), { method: 'PATCH', headers: auth, body: form });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`the settings of '${script}' could not be written (${res.status})`);
    },
  };
}
