/**
 * Spike: can the separate declarations between two apps be read off ONE `dependencies` entry per
 * pair, and re-emitted byte-identically, for every demo? (target §3, one-model §5.4, app-contracts.md)
 *
 * Run from the repo root after `pnpm --filter @substrat-run/contracts build`:
 *   pnpm exec tsx spikes/one-dependency/run.mts
 *
 * Experiment code: kept on its own branch, cited by the README; not merged (D-82).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '../..');
const contracts = (await import(pathToFileURL(join(ROOT, 'packages/contracts/dist/index.js')).href)) as typeof import('../../packages/contracts/src/index.js');
const { z, peersDeclaredBy, permissionsUsedBy } = contracts;

type Json = unknown;
const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

// ── 1. Today: every declaration between apps, per demo ──────────────────────────────────────────
type Today = {
  slug: string;
  calls?: string[];
  people?: { master: string; ttlSeconds?: number };
  entryPeople?: { resolve: string; profile?: string };
  refreshTokens?: boolean;
  provides?: string[];
  requires?: string[];
  peers?: { vertical: string; operations: string[]; permissions: string[] }[];
  delegations?: { actor: string; permissions: string[]; channels?: string[] }[];
  exports?: unknown[];
  consumesFrom?: { type: string; schemaVersion: number; from: string }[];
};

const demos = readdirSync(join(ROOT, 'demos')).filter((d) => existsSync(join(ROOT, 'demos', d, 'package.json')));
const today = new Map<string, Today>();
const scanned: string[] = [];
const manifestsOf = new Map<string, Record<string, unknown>[]>();

for (const d of demos) {
  const dir = join(ROOT, 'demos', d);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const s = pkg.substrat ?? {};
  if (!s.slug) continue;
  const t: Today = { slug: s.slug };
  for (const k of ['calls', 'people', 'provides', 'requires'] as const) if (s[k] !== undefined) (t as Record<string, unknown>)[k] = s[k];
  if (s.entry?.people) t.entryPeople = s.entry.people;
  if (s.entry?.refreshTokens) t.refreshTokens = s.entry.refreshTokens;

  // Manifests: every exported object in src/manifest.ts that parses as a module manifest.
  const mf = join(dir, 'src/manifest.ts');
  const found: Record<string, unknown>[] = [];
  if (existsSync(mf)) {
    const mod = (await import(pathToFileURL(mf).href)) as Record<string, unknown>;
    for (const v of Object.values(mod)) {
      if (v && typeof v === 'object' && 'events' in v && 'id' in v) found.push(v as Record<string, unknown>);
    }
  }
  manifestsOf.set(t.slug, found);
  for (const m of found) {
    const ev = m.events as { exports?: unknown[]; consumes: { type: string; schemaVersion: number; from?: string }[] };
    if (m.peers) t.peers = [...(t.peers ?? []), ...(m.peers as Today['peers'])!];
    if (m.delegations) t.delegations = [...(t.delegations ?? []), ...(m.delegations as Today['delegations'])!];
    if (ev.exports?.length) t.exports = [...(t.exports ?? []), ...ev.exports];
    const cf = ev.consumes.filter((c) => c.from !== undefined) as Today['consumesFrom'];
    if (cf!.length) t.consumesFrom = [...(t.consumesFrom ?? []), ...cf!];
  }
  // A demo whose modules are not in src/manifest.ts: the declarations by text, so none is missed.
  const srcFiles = readdirSync(join(dir, 'src'), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && !f.includes('generated') && f !== 'manifest.ts');
  for (const f of srcFiles) {
    const text = readFileSync(join(dir, 'src', f), 'utf8');
    if (/peersDeclaredBy\(|\bdelegations:\s*\[|\bexports:\s*\[\s*\{|\bfrom:\s*'[a-z][a-z0-9-]*'/.test(text)) scanned.push(`demos/${d}/src/${f}`);
  }
  today.set(t.slug, t);
}
// Engines never declare a peer or a delegation; checked rather than assumed.
const engineHits: string[] = [];
for (const e of readdirSync(join(ROOT, 'engines'))) {
  const src = join(ROOT, 'engines', e, 'src');
  if (!existsSync(src)) continue;
  for (const f of readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))) {
    const text = readFileSync(join(src, f), 'utf8');
    if (/peersDeclaredBy\(|\bpeers:\s*\[|\bdelegations:\s*\[/.test(text)) engineHits.push(`engines/${e}/src/${f}`);
  }
}

console.log('## Today\n');
for (const t of today.values()) {
  const keys = Object.keys(t).filter((k) => k !== 'slug');
  console.log(`${t.slug.padEnd(12)} ${keys.length ? keys.join(', ') : '(nothing between apps)'}`);
}
console.log(`\ntext scan outside src/manifest.ts: ${scanned.length ? scanned.join(', ') : 'nothing'}`);
console.log(`engines declaring peers or delegations: ${engineHits.length ? engineHits.join(', ') : 'none'}`);

// ── 2. Reading A: each app keeps its half of the pair, in one entry per other app ─────────────
type Dependency = {
  calls?: true; // this app makes peer calls to the other
  people?: { ttlSeconds?: number; resolve?: string; profile?: string }; // the other is this app's master
  admits?: { operations: string[]; permissions: string[] }; // the other may call this app as itself
  asPerson?: { permissions: string[]; channels?: string[] }; // the other may call this app as the person
  consumes?: { type: string; schemaVersion: number }[]; // events of the other this app receives
};
type Lifted = { dependencies: Record<string, Dependency>; offers?: { events?: unknown[]; capabilities?: string[] }; uses?: { capabilities?: string[] }; callsOrder?: string[]; refreshTokens?: boolean };

function lift(t: Today): Lifted {
  const deps: Record<string, Dependency> = {};
  const at = (app: string) => (deps[app] ??= {});
  for (const c of t.calls ?? []) at(c).calls = true;
  if (t.people) {
    const p: Dependency['people'] = {};
    if (t.people.ttlSeconds !== undefined) p.ttlSeconds = t.people.ttlSeconds;
    if (t.entryPeople?.resolve) p.resolve = t.entryPeople.resolve;
    if (t.entryPeople?.profile) p.profile = t.entryPeople.profile;
    at(t.people.master).people = p;
  }
  for (const p of t.peers ?? []) at(p.vertical).admits = { operations: p.operations, permissions: p.permissions };
  for (const d of t.delegations ?? []) at(d.actor).asPerson = d.channels ? { permissions: d.permissions, channels: d.channels } : { permissions: d.permissions };
  for (const c of t.consumesFrom ?? []) (at(c.from).consumes ??= []).push({ type: c.type, schemaVersion: c.schemaVersion });
  const out: Lifted = { dependencies: deps };
  // Not between a PAIR: an export is offered to any app; provides/requires name no app at all.
  if (t.exports || t.provides) out.offers = { ...(t.exports ? { events: t.exports } : {}), ...(t.provides ? { capabilities: t.provides } : {}) };
  if (t.requires) out.uses = { capabilities: t.requires };
  // Byte identity needs the order `calls` was written in; nothing reads that order (a set).
  if (t.calls) out.callsOrder = t.calls;
  if (t.refreshTokens) out.refreshTokens = t.refreshTokens;
  return out;
}

function lower(slug: string, l: Lifted): Today {
  const t: Today = { slug };
  const entries = Object.entries(l.dependencies);
  const calls = entries.filter(([, d]) => d.calls).map(([a]) => a);
  if (calls.length) t.calls = l.callsOrder ?? calls;
  const masters = entries.filter(([, d]) => d.people);
  if (masters.length > 1) throw new Error(`${slug}: two masters`);
  if (masters.length === 1) {
    const [master, p] = masters[0]!;
    t.people = p.people!.ttlSeconds !== undefined ? { master, ttlSeconds: p.people!.ttlSeconds } : { master };
    if (p.people!.resolve) t.entryPeople = p.people!.profile ? { resolve: p.people!.resolve, profile: p.people!.profile } : { resolve: p.people!.resolve };
  }
  if (l.refreshTokens) t.refreshTokens = l.refreshTokens;
  if (l.offers?.capabilities) t.provides = l.offers.capabilities;
  if (l.uses?.capabilities) t.requires = l.uses.capabilities;
  const peers = entries.filter(([, d]) => d.admits).sort(([a], [b]) => a.localeCompare(b)).map(([vertical, d]) => ({ vertical, ...d.admits! }));
  if (peers.length) t.peers = peers;
  const del = entries.filter(([, d]) => d.asPerson).map(([actor, d]) => ({ actor, ...d.asPerson! }));
  if (del.length) t.delegations = del;
  if (l.offers?.events) t.exports = l.offers.events;
  const cf = entries.flatMap(([from, d]) => (d.consumes ?? []).map((c) => ({ ...c, from })));
  if (cf.length) t.consumesFrom = cf;
  return t;
}

console.log('\n## Reading A: each app keeps its half, one entry per other app\n');
const FIELDS = ['calls', 'people', 'entryPeople', 'refreshTokens', 'provides', 'requires', 'peers', 'delegations', 'exports', 'consumesFrom'] as const;
let aFailures = 0;
for (const t of today.values()) {
  const l = lift(t);
  const back = lower(t.slug, l);
  const bad = FIELDS.filter((f) => !same(t[f], back[f]));
  aFailures += bad.length;
  const pairs = Object.keys(l.dependencies);
  const outside = [l.offers?.events ? 'exports' : '', l.offers?.capabilities ? 'provides' : '', l.uses?.capabilities ? 'requires' : ''].filter(Boolean);
  console.log(
    `${t.slug.padEnd(12)} pairs: ${pairs.length ? pairs.join(', ') : '-'}; byte-identical: ${bad.length ? 'NO (' + bad.join(', ') + ')' : 'yes'}` +
      (outside.length ? `; not between a pair: ${outside.join(', ')}` : ''),
  );
  if (pairs.length) console.log('  ' + JSON.stringify({ dependencies: l.dependencies }));
}

// ── 3. Reading B: the dependent declares the pair once, the other side is derived ─────────────
// One entry, written by the app that USES the other: which of its operations it calls, as itself
// or as the person. The serving side's `peers` and `delegations` are derived from it plus the
// serving app's own operations (their keys), the way peersDeclaredBy derives keys today.
console.log('\n## Reading B: one side declares the pair, the other side is derived\n');
const todoModel = await import(pathToFileURL(join(ROOT, 'demos/todo/spec/model.ts')).href);
const notesModel = await import(pathToFileURL(join(ROOT, 'demos/notes/spec/model.ts')).href);
const opsOf: Record<string, Record<string, object>> = { todo: todoModel.todoOperations, notes: notesModel.notesOperations };

// What each app's single entry would have to say. The operation lists are NOT in the caller's
// declarations today: Notes' are in Todo's `peers`; Todo's are only in route code
// (demos/todo/src/export-routes.ts, `door.peerAs(c, 'notes', 'notes/list-notes' | 'notes/add-note')`).
const declaredByDependent: Record<string, Record<string, { asApp?: string[]; asPerson?: string[]; channels?: string[] }>> = {
  notes: { todo: { asApp: [...(today.get('todo')!.peers!.find((p) => p.vertical === 'notes')!.operations)] } },
  todo: { notes: { asPerson: ['notes/add-note', 'notes/list-notes'], channels: ['peer'] } },
};
for (const [server, ops] of Object.entries(opsOf)) {
  const t = today.get(server)!;
  const asApp: Record<string, string[]> = {};
  const asPerson: { actor: string; permissions: string[]; channels?: string[] }[] = [];
  for (const [caller, deps] of Object.entries(declaredByDependent)) {
    const d = deps[server];
    if (!d) continue;
    if (d.asApp) asApp[caller] = d.asApp;
    if (d.asPerson) {
      const keys = permissionsUsedBy(Object.fromEntries(d.asPerson.map((o) => [o, ops[o]!])));
      asPerson.push(d.channels ? { actor: caller, permissions: keys, channels: d.channels } : { actor: caller, permissions: keys });
    }
  }
  const derivedPeers = Object.keys(asApp).length ? peersDeclaredBy(ops, asApp as never).peers : [];
  // A delegated call also passes the caller's peer admission (#3161), so a person-only caller
  // is a peer with no operations; its key is the server's own switch, which no caller can name.
  const switchOnly = (t.peers ?? []).filter((p) => p.operations.length === 0);
  const peersB = [...derivedPeers, ...switchOnly].sort((a, b) => a.vertical.localeCompare(b.vertical));
  console.log(`${server}.peers        derived from the dependents: ${same(t.peers ?? [], peersB) ? 'byte-identical' : 'DIFFERS'}`);
  console.log(`  today:   ${JSON.stringify(t.peers ?? [])}`);
  console.log(`  derived: ${JSON.stringify(derivedPeers)}${switchOnly.length ? ` + server-owned switch ${JSON.stringify(switchOnly)}` : ''}`);
  console.log(`${server}.delegations  derived from the dependents: ${same(t.delegations ?? [], asPerson) ? 'byte-identical' : 'DIFFERS'}`);
  console.log(`  today:   ${JSON.stringify(t.delegations ?? [])}`);
  console.log(`  derived: ${JSON.stringify(asPerson)}`);
}

// ── 4. The contract the pair speaks, against app-contracts §4's decidable subset and #3977 ──────
console.log('\n## The shapes the pair exchanges, against app-contracts §4 (and #3977)\n');
const SUBSET = new Set(['type', 'properties', 'required', 'items', 'enum', 'additionalProperties', '$ref', '$defs', 'definitions', '$schema']);
const ANNOT = new Set(['description', 'title', 'examples', '$comment', 'default', 'deprecated', 'readOnly', 'writeOnly']);
function keywords(s: unknown, out = new Map<string, number>()): Map<string, number> {
  if (Array.isArray(s)) s.forEach((x) => keywords(x, out));
  else if (s && typeof s === 'object') {
    for (const [k, v] of Object.entries(s)) {
      out.set(k, (out.get(k) ?? 0) + 1);
      if (k === 'properties' || k === '$defs' || k === 'definitions') Object.values(v as object).forEach((x) => keywords(x, out));
      else keywords(v, out);
    }
  }
  return out;
}
const members: [string, string, unknown][] = [];
for (const [app, ops, names] of [
  ['todo', opsOf.todo!, ['todo/resolve-person', 'todo/person-profile', 'todo/vouch-access']],
  ['notes', opsOf.notes!, ['notes/add-note', 'notes/list-notes']],
] as const) {
  for (const n of names) {
    const op = ops[n] as { input?: unknown; output?: unknown };
    if (op.input) members.push([app, `${n} input`, op.input]);
    else console.log(`${(n + ' input').padEnd(30)} none declared`);
    if (op.output) members.push([app, `${n} output`, op.output]);
  }
}
const outsideAll = new Map<string, string[]>();
for (const [, name, schema] of members) {
  const js = z.toJSONSchema(schema as never, { io: name.endsWith('input') ? 'input' : 'output' });
  const ks = keywords(js);
  const outside = [...ks.keys()].filter((k) => !SUBSET.has(k) && !ANNOT.has(k));
  // Is every anyOf the nullable form #3977 proposes accepting, `anyOf [X, {type:'null'}]`?
  const anyOfs: unknown[] = [];
  (function walk(v: unknown) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'anyOf') anyOfs.push(x); walk(x); }
  })(js);
  const nullable = anyOfs.filter((a) => Array.isArray(a) && a.length === 2 && a.some((b) => (b as { type?: string }).type === 'null'));
  if (anyOfs.length) outside.push(`(anyOf: ${nullable.length}/${anyOfs.length} nullable)`);
  for (const k of outside) outsideAll.set(k, [...(outsideAll.get(k) ?? []), name]);
  console.log(`${name.padEnd(30)} ${outside.length ? 'outside: ' + outside.join(', ') : 'inside the subset'}`);
}
console.log('\nkeywords outside the subset, and where:');
for (const [k, where] of outsideAll) console.log(`  ${k.padEnd(22)} ${where.length}× (${[...new Set(where)].join('; ')})`);
console.log(`\nreading A failures: ${aFailures}`);
