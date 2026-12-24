/**
 * D-84, `docs/rfc/plugin-listing.md` §6 (#3615): a release of a plugin that widens what the install
 * review showed is ranked major, so the tenant's admin sees the widening at the move between majors
 * (`adopt-major`), where the review is shown again.
 *
 * An install follows its publisher within a major (K-65), and nothing asks the admin again inside
 * one. What the install review showed (`install-review.ts`: keys and roles, `ownerGrants`, delegations,
 * the apps it calls, the events it imports, its outbound hosts and connectors) is therefore the
 * ceiling a release may not raise. This reads those facts off two STORED manifests, the rows the
 * review itself is computed from, and names each one the head adds. It uses the one ranking there
 * is: the changes it returns are `major`, carried by `classify` into the same verdict a removed
 * surface gets, and a host refuses a listed promote on it as it refuses any other (K-65).
 *
 * Declared, not switched: it judges only an app whose head model carries `plugin: true` (D-84), so
 * every other app ranks as it did. A list the base does not carry reads as none, so the first host
 * or key a plugin adds is a widening. What it leaves to the classifier's other rules: a new contract
 * a plugin uses (`classifyAppContracts` ranks it major already), and anything removed (narrowing).
 */
import { appContractsOfManifestJson, callsOfManifestJson, outboundOfManifestJson, peopleOfManifestJson } from '@substrat-run/contracts';

/** One widening: a fact the head carries and the base does not. Structural, as `Change` is. */
export interface PluginWideningChange {
  readonly level: 'major';
  readonly artifact: 'manifest';
  readonly path: string;
  readonly detail: string;
  readonly flagged: true;
}

type Json = Record<string, unknown>;

const objectOf = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const listOf = (v: unknown): Json[] => (Array.isArray(v) ? v.map(objectOf).filter((o): o is Json => o !== null) : []);

function parse(text: string | null | undefined): Json | null {
  if (!text) return null;
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return null;
  }
}

/** What a delegation row may do: its keys, or the person's own (`own`, #3360), and its channels. */
const delegationOf = (row: Json): { name: string; keys: string[]; own: boolean; channels: string[] } => {
  const keys = row.permissions === 'own' ? [] : strings(row.permissions);
  return {
    name: String(row.actor ?? `contract ${String(row.contract)}`),
    keys,
    own: row.permissions === 'own',
    channels: row.channels === undefined ? ['mcp'] : strings(row.channels),
  };
};

/** The facts of a stored manifest the install review shows, as sets. */
function factsOf(manifestJson: string, raw: Json) {
  const registry = objectOf(raw.registry);
  const roles = new Map<string, Set<string>>();
  for (const r of listOf(registry?.roles)) roles.set(String(r.key), new Set(strings(r.permissions)));
  const delegations = new Map<string, ReturnType<typeof delegationOf>>();
  for (const d of listOf(registry?.delegations)) delegations.set(delegationOf(d).name, delegationOf(d));
  const imports = new Set(listOf(registry?.imports).map((i) => `${String(i.from)} ${String(i.type)}`));
  // Whom a use acts as, and whether personal data reaches it: the registry carries only the widened ones.
  const uses = new Set(listOf(registry?.uses).map((u) => `${String(u.contract)} as ${String(u.as)}${u.personalData === true ? ' with personal data' : ''}`));
  const calls = new Set(callsOfManifestJson(manifestJson) ?? []);
  const master = peopleOfManifestJson(manifestJson)?.master;
  if (master) calls.add(master);
  return {
    roles,
    delegations,
    imports,
    uses,
    calls,
    ownerGrants: new Set(strings(raw.ownerGrants)),
    outbound: new Set(outboundOfManifestJson(manifestJson) ?? []),
    // Read loosely, as the registry is: a declaration the strict reader would call malformed still names its provider.
    connectors: new Set(listOf(raw.connectors).map((c) => String(c.provider))),
  };
}

/**
 * What the head manifest of a plugin adds to what the install review showed at the base, each a
 * `major` change. Empty when either side is no manifest, the head is not a plugin, or nothing is
 * added: a manifest that cannot be read is ranked by the rules that already rank an unreadable
 * artifact, never here.
 */
export function pluginWidening(baseManifestJson: string | null | undefined, headManifestJson: string | null | undefined): PluginWideningChange[] {
  const baseRaw = parse(baseManifestJson);
  const headRaw = parse(headManifestJson);
  if (!baseRaw || !headRaw || !baseManifestJson || !headManifestJson) return [];
  if (appContractsOfManifestJson(headManifestJson)?.plugin !== true) return [];
  const b = factsOf(baseManifestJson, baseRaw);
  const h = factsOf(headManifestJson, headRaw);
  const out: PluginWideningChange[] = [];
  const widen = (path: string, detail: string) =>
    out.push({ level: 'major', artifact: 'manifest', path, detail: `${detail} — the install review the admin read no longer shows it`, flagged: true });
  const added = (base: ReadonlySet<string>, head: ReadonlySet<string>) => [...head].filter((x) => !base.has(x)).sort();

  for (const [role, keys] of [...h.roles].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const gained = added(b.roles.get(role) ?? new Set(), keys);
    if (gained.length) widen(`role ${role}`, `${b.roles.has(role) ? 'now holds' : 'added, holds'} ${gained.join(', ')}`);
  }
  const grants = added(b.ownerGrants, h.ownerGrants);
  if (grants.length) widen('owner grants', `the installing admin is now also granted ${grants.join(', ')}`);

  for (const [name, d] of [...h.delegations].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const was = b.delegations.get(name);
    if (!was) {
      widen(`delegation ${name}`, `added (may act with: ${d.own ? "the person's own keys" : d.keys.join(', ')}; over ${d.channels.join(', ')})`);
      continue;
    }
    const keys = added(new Set(was.keys), new Set(d.keys));
    const channels = added(new Set(was.channels), new Set(d.channels));
    if (d.own && !was.own) widen(`delegation ${name}`, "may now act with the person's own keys");
    else if (keys.length) widen(`delegation ${name}`, `may now act with ${keys.join(', ')}`);
    if (channels.length) widen(`delegation ${name}`, `now over ${channels.join(', ')}`);
  }
  for (const x of added(b.imports, h.imports)) widen(`import ${x}`, 'a new imported event');
  for (const x of added(b.uses, h.uses)) widen(`use ${x}`, 'a use now acts as the person or receives personal data');
  for (const x of added(b.calls, h.calls)) widen(`call target ${x}`, 'a new app it calls or takes its people from');
  for (const x of added(b.outbound, h.outbound)) widen(`outbound ${x}`, 'a new third-party host');
  for (const x of added(b.connectors, h.connectors)) widen(`connector ${x}`, 'a new connector');
  return out;
}
