/**
 * The permission-diff human checkpoint (CLAUDE.md), made mechanical.
 *
 * Renders each demo vertical's permission surface — key → description → which
 * roles hold it — into a checked-in `demos/<name>/PERMISSIONS.md`. CI re-emits
 * with `--check` and fails on drift, so an agent that widens a role must show it
 * in the PR diff rather than in a console nobody opens.
 *
 * It reads the SAME objects the running host does: each vertical exports
 * `MODULES` (what `buildHost` registers) and `ROLES` (what `seed` defines), so
 * the artifact cannot drift from what is actually enforced. That is
 * `tools/boundary-lint.mjs`'s principle — the repo checks itself with the code
 * it ships — applied to permissions.
 *
 * Nothing here boots a host. Roles are tenant-agnostic constants and manifests
 * are exported consts, so the whole artifact is a pure function of code. That is
 * also why it is deterministic: no ULID, timestamp, or path can reach the output
 * because none is ever read.
 *
 * Exit codes follow boundary-lint's: 0 = fine, 1 = drift (the checkpoint firing),
 * 2 = the tool could not do its job. A checkpoint that checked nothing must never
 * print a green light.
 *
 * `--root <dir>` targets ONE project instead of the sweep (#628). A vertical the
 * builder studio generates lives under `.builder/projects/*` — its own repo, not
 * a member of `demos/` or `apps/` — so the sweep never sees it, and the studio's
 * standalone permission gate was declared-and-skipped rather than run. Same
 * discovery (`substrat.permissions` in package.json), same render, same
 * string-equality drift check, same 0/1/2: the only difference is where the tool
 * looks. Deliberately mirrors `boundary-lint --root`, which solved the same
 * monorepo-sweep-versus-one-project problem first.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot, toPosix } from './repo-path.mjs';
import { declaredOwnerGrants, ownerGrantSets, reservedKeyMessage, reservedKeyOffences, reservedKeysOf } from './reserved-keys.mts';
// #3161: the delegation refusals `buildPermissionRegistry` and so `substrat push` apply, read from source.
import { delegationOffenceLine, delegationOffences, reservedDelegationMessage } from '../packages/contracts/src/delegation-surface.ts';
// #2993: the scope types a vertical declares, checked and resolved by the rule definePermissions applies.
import { scopeTypeOffences, scopeTypesOf, type ScopeTypeDeclaration } from '../packages/contracts/src/scope-types.ts';

// Structural shapes — deliberately not imported from the kernel. The tool needs
// four fields, and depending on the packages it inspects would be a cycle.
interface PermissionDecl {
  key: string;
  description: string;
  /** Reserved to a system principal: no person's role or entity grant shape may carry it. */
  holder?: 'system';
}
interface ScheduleLike {
  operation: string;
  cadence?: { everyMinutes: number };
  permissions?: string[];
  /** #119: a purge horizon's schedule names the entity it purges. */
  purge?: { entityType: string };
  /** #3540: `event` — due when its work says so, not every `cadence`. */
  due?: 'cadence' | 'event';
}
/** #1705: the two halves of a cross-vertical edge, as a manifest declares them. */
interface EventsLike {
  consumes?: { type: string; schemaVersion: number; from?: string }[];
  exports?: { type: string; schemaVersion: number; readPermission: string }[];
}
interface PeerLike {
  vertical: string;
  operations: string[];
  permissions: string[];
}
/** #3161: an app that may act for a person here, with which keys, on which exchange channels. */
interface DelegationLike {
  actor: string;
  permissions: string[];
  channels?: string[];
}
interface ConnectionLike {
  provider: string;
  operation: string;
  permission: string;
  options?: Record<string, unknown>;
}
interface ModuleLike {
  manifest: {
    id: string;
    permissions: PermissionDecl[];
    /** #2316: which operation a provider's connections land through, holding which key. */
    connections?: ConnectionLike[];
    schedules?: ScheduleLike[];
    /** #119: where a purge schedule's horizon is declared. */
    entityStates?: { entityType: string; purgeAfterDays?: number }[];
    peers?: PeerLike[];
    delegations?: DelegationLike[];
    events?: EventsLike;
    /** Upload links: which attachment targets admit a single-use upload URL, and under what policy. */
    attachmentTargets?: {
      entityType: string;
      readPermission: string;
      writePermission?: string;
      uploadLinks?: { maxBytes: number; contentTypes?: string[] };
    }[];
  };
  /** A registration's operations — present on a ModuleRegistration, absent on a bare manifest (#1835). */
  operations?: { handlers: Record<string, unknown>; checks?: Record<string, CheckLike> };
}
/** #2384: what an operation declares it checks, as the binder carries it (`operationChecksOf`). */
type CheckLike =
  | {
      permission:
        | string
        | { key: string; entity?: string; entityFrom?: string; idFrom?: string; resolved?: string; refFrom?: string };
    }
  | { narrows: { reason: string; checks: string[]; unchecked?: true } };
interface RoleLike {
  key: string;
  permissions: string[];
  source?: string; // moduleId | 'vertical' — required by roleDefinition; guarded below
  holder?: 'person' | 'system'; // K-55: absent = a person
}
interface EntityGrantLike {
  entityType: string;
  permissions: string[];
  bootstrap?: true;
  holder?: 'self' | 'grantee' | { table: string; idColumn: string; principalColumn: string };
  retired?: string[];
  bind?: { permission: string };
}
/** The normalised surface render()/collectRegistry() consume — unchanged by the discovery move. */
interface Surface {
  MODULES?: ModuleLike[];
  ROLES?: RoleLike[];
  ENTITY_GRANTS?: EntityGrantLike[];
  /** #2430: package.json `substrat.ownerGrants` — what an install grants its owner, a person. */
  OWNER_GRANTS?: string[];
  /** #2993: the declared scope types, absent when the vertical has the one implicit home type. */
  SCOPE_TYPES?: readonly ScopeTypeDeclaration[];
  /** #2996: the key each scope-store operation is called under, absent when none is declared. */
  STORES?: readonly { binding: string; operations: Readonly<Record<string, string>> }[];
}
/** What a vertical's declared entry (`substrat.permissions`) exports: a definePermissions() result. */
interface PermissionsLike {
  modules?: ModuleLike[];
  roles?: RoleLike[];
  entityGrants?: EntityGrantLike[];
  scopeTypes?: readonly ScopeTypeDeclaration[];
  stores?: readonly { binding: string; operations: Readonly<Record<string, string>> }[];
}
interface VerticalModule {
  permissions?: PermissionsLike;
}

/**
 * #2071: whether a shape is topped up, and whose record each entity is — the provenance the
 * backfill marks holders from, so a reviewer sees who an existing install's top-up reaches.
 */
const bootstrapCell = (g: EntityGrantLike): string => {
  if (!g.bootstrap) return 'no — shared';
  if (!g.holder) return 'yes — holders given it from now on';
  if (g.holder === 'grantee') return 'yes — live holders of current or retired keys here; direct grants cannot give these keys';
  const whose = g.holder === 'self' ? 'the entity id is the principal' : `\`${g.holder.table}.${g.holder.principalColumn}\` names the principal`;
  // #1686: a binding shape's keys are refused to every other grant, as a grantee shape's are.
  return g.bind ? `yes — ${whose}; direct grants cannot give these keys` : `yes — ${whose}`;
};

const root = repoRoot(import.meta.url);
const argv = process.argv.slice(2);
const check = argv.includes('--check');

/** Exit 2: the tool cannot do its job. Always names the remedy. */
function cannot(message: string): never {
  console.error(`permission-diff: ${message}\n`);
  process.exit(2);
}

const rootFlag = argv.indexOf('--root');
const rootArg = rootFlag >= 0 ? argv[rootFlag + 1] : undefined;
if (rootFlag >= 0 && (!rootArg || rootArg.startsWith('--'))) {
  cannot(`--root needs a directory.\n  Usage: permission-diff [--root <dir>] [--check]`);
}
/** Absolute path of the one project to render, or undefined for the demos/+apps/ sweep. */
const projectDir = rootArg === undefined ? undefined : resolve(rootArg);

/**
 * The command that regenerates ONE artifact — a fact about where that project
 * sits, deliberately NOT about how this run was invoked.
 *
 * `pnpm lint:permissions` is the demos/+apps/ sweep and does not reach a project
 * outside it, so printing it in a standalone project's PERMISSIONS.md would name
 * a remedy that regenerates every OTHER vertical and leaves this one drifted. But
 * keying it off the `--root` flag instead would make `--root demos/todo` render a
 * different header than the sweep does for the same vertical — a self-inflicted
 * drift report. Location it is: a repo vertical always says `pnpm
 * lint:permissions`, whichever way the tool was called.
 *
 * For the same reason the path is `relative(root, dir)` and never the raw `--root`
 * argument: `--root .builder/projects/acme` and `--root .` from inside the project
 * name one directory, and a header keyed off the spelling would report drift on the
 * next run although no permission changed. The rendered command is always the one
 * to run from the repo root.
 */
function regenerateFor(dir: string): string {
  const rel = toPosix(relative(root, dir));
  if (/^(demos|apps)\/[^/]+$/.test(rel)) return 'pnpm lint:permissions';
  return `pnpm exec tsx tools/permission-diff.mts --root ${shellArg(rel)}`;
}

/** A path as a single shell word — quoted only when it needs to be, so ordinary paths read plainly. */
function shellArg(value: string): string {
  return /^[A-Za-z0-9._\-/]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The command to rerun THIS invocation, for the diagnostics below. */
const rerun =
  rootArg === undefined
    ? 'pnpm lint:permissions'
    : `pnpm exec tsx tools/permission-diff.mts --root ${rootArg}`;

/**
 * #2384: one row of the Operations section — the declared key and what the check narrows to,
 * in the conformance receipt's grammar. Never guessed: no declaration reads as exactly that.
 */
function operationRow(check: CheckLike | undefined): { key: string; on: string } {
  if (check === undefined) return { key: '— checked in code, not declared —', on: '—' };
  if ('narrows' in check) {
    if (check.narrows.unchecked) return { key: '— none —', on: `nothing: ${prose(check.narrows.reason)}` };
    // The walk's stated reason is part of the check, as a `resolved` one is: reworded, the row changes.
    return { key: sorted(check.narrows.checks).map(code).join(', ') || '—', on: `each row, by a proof walk: ${prose(check.narrows.reason)}` };
  }
  const p = check.permission;
  if (typeof p === 'string') return { key: code(p), on: 'the scope' };
  if (p.refFrom) return { key: code(p.key), on: `one entity, whole ref from ${code(p.refFrom)}` };
  if (!p.entity && !p.entityFrom) return { key: code(p.key), on: 'the scope' };
  const type = p.entity ? `one ${code(p.entity)}` : `one entity, type from ${code(p.entityFrom!)}`;
  if (p.idFrom) return { key: code(p.key), on: `${type}, id from ${code(p.idFrom)}` };
  // The stated resolution is part of the check: a changed one is a changed row, not a silent one.
  return { key: code(p.key), on: `${type}, resolved in the handler${p.resolved ? `: ${prose(p.resolved)}` : ''}` };
}

/** A declared reason as one table cell: one line, its pipes escaped. */
const prose = (s: string): string => s.replace(/\s+/g, ' ').trim().replaceAll('|', '\\|');

const byKey = <T extends { key: string }>(a: T, b: T) => a.key.localeCompare(b.key);
const sorted = (keys: string[]) => [...keys].sort((a, b) => a.localeCompare(b));
const code = (s: string) => `\`${s}\``;

/** A markdown table from `[header, cell]` columns, so a column can be added only when a row needs it. */
const table = <T,>(columns: [string, (row: T) => string][], rows: T[]): string[] => [
  `| ${columns.map(([h]) => h).join(' | ')} |`,
  `| ${columns.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${columns.map(([, cell]) => cell(row)).join(' | ')} |`),
];

/**
 * §4's table. Each extra column appears only when some shape needs it, so every other
 * vertical's artifact reads as it did.
 *
 * - #2071: a bootstrap shape is topped up for every holder when it grows, so a key added to one
 *   reaches existing people — the column says which rows that is.
 * - #2082: a key a shape RETIRES is taken from every existing holder at the next reconcile —
 *   including a direct grant of it to that holder on the same entity, the same row — and a key
 *   put back later reaches only people given the shape from then on.
 */
const grantShapeTable = (grants: EntityGrantLike[]): string[] => {
  const columns: [string, (g: EntityGrantLike) => string][] = [
    ['Entity type', (g) => code(g.entityType)],
    ['Permissions granted per entity', (g) => sorted(g.permissions).map(code).join(', ')],
  ];
  if (grants.some((g) => g.bootstrap)) columns.push(['Given on arrival, topped up when it grows', bootstrapCell]);
  if (grants.some((g) => g.retired?.length)) {
    columns.push([
      'Taken back from existing holders (a direct grant on the same entity included)',
      (g) => (g.retired?.length ? sorted(g.retired).map(code).join(', ') : '—'),
    ]);
  }
  // #1686: who may hand the shape out — a binding invite sets the holder column to its claimant.
  if (grants.some((g) => g.bind)) {
    columns.push([
      'Bound by a link: whoever holds this key on the record may invite its person, or unbind them',
      (g) => (g.bind ? code(g.bind.permission) : '—'),
    ]);
  }
  return table(columns, grants);
};

/**
 * `rel` is how this vertical is NAMED in a diagnostic — `demos/todo`, or the
 * `--root` path. `regenerate` is the command its header tells a reader to run.
 */
function render(rel: string, pkg: string, src: Surface, regenerate: string, entry: string): string {
  const modules = src.MODULES ?? [];
  const roles = [...(src.ROLES ?? [])].sort(byKey);
  const grants = [...(src.ENTITY_GRANTS ?? [])].sort((a, b) =>
    a.entityType.localeCompare(b.entityType),
  );

  // An explicitly EMPTY surface — no modules, no roles, no grant shapes — is a standalone
  // vertical (the auth-server shape): its authorization lives outside Substrat permissions,
  // and `definePermissions({ modules: [], roles: [] })` is its deliberate declaration (D-41:
  // explicit emptiness, never silent absence). It still gets a checked-in artifact, so the
  // first module or role it ever grows lands in a reviewed diff like everyone else's.
  if (modules.length === 0 && roles.length === 0 && grants.length === 0) {
    return [
      `<!-- GENERATED by tools/permission-diff.mts from ${entry} — do not edit by hand.`,
      `     Regenerate: ${regenerate}`,
      `     HUMAN CHECKPOINT (CLAUDE.md): an agent may never self-approve a change to this`,
      `     file. Reviewer: this vertical declares NO permission surface — any key or role`,
      `     appearing here is the risk surface. -->`,
      ``,
      `# Permission snapshot — ${pkg}`,
      ``,
      `0 keys · 0 modules · 0 roles`,
      ``,
      `## No permission surface`,
      ``,
      `This vertical declares an explicitly empty surface`,
      `(\`definePermissions({ modules: [], roles: [] })\`): it registers no kernel modules and`,
      `stamps no role templates, so there are no permission keys to review. Its authorization`,
      `is enforced outside Substrat permissions (a standalone app's own auth).`,
      ``,
    ].join('\n');
  }

  // The registry: every key a registered manifest declares.
  const declaredBy = new Map<string, { description: string; modules: string[] }>();
  for (const m of modules) {
    for (const p of m.manifest.permissions) {
      const seen = declaredBy.get(p.key);
      if (seen) seen.modules.push(m.manifest.id);
      else declaredBy.set(p.key, { description: p.description, modules: [m.manifest.id] });
    }
  }
  if (declaredBy.size === 0) {
    cannot(
      `${rel} registers ${modules.length} module(s) declaring zero permissions.\n` +
        `  A permission snapshot over an empty registry is a green light over nothing.\n` +
        `  Remedy: check that the modules in ${rel}'s permissions entry are the array buildHost registers.`,
    );
  }

  // Orphans: a role or grant citing a key no manifest declares. Today this fails
  // nowhere — the check just silently denies, forever. Here it is exit 2.
  const orphans: string[] = [];
  for (const r of roles) {
    for (const p of r.permissions) {
      if (!declaredBy.has(p)) orphans.push(`role ${code(r.key)} → ${code(p)}`);
    }
  }
  for (const g of grants) {
    for (const p of g.permissions) {
      if (!declaredBy.has(p)) orphans.push(`grant on ${code(g.entityType)} → ${code(p)}`);
    }
  }
  // A schedule's declared permissions become a system-principal grant (#383); an
  // undeclared key there denies the scheduled operation silently, same as a role.
  for (const m of modules) {
    for (const s of m.manifest.schedules ?? []) {
      for (const p of s.permissions ?? []) {
        if (!declaredBy.has(p)) orphans.push(`schedule ${code(s.operation)} → ${code(p)}`);
      }
    }
  }
  // #1705: an export's key is what another vertical's principal must hold here. A key nobody
  // declares can never be granted, so the export would pause every edge forever, silently.
  for (const m of modules) {
    for (const e of m.manifest.events?.exports ?? []) {
      if (!declaredBy.has(e.readPermission)) orphans.push(`export ${code(e.type)} → ${code(e.readPermission)}`);
    }
  }
  // A peer's declared keys become `vertical:<slug>` grants at provisioning (#1706); an
  // undeclared key there denies the peer's call silently, same as a role. Its operations
  // are the door's allowlist: one no module registers admits nothing, forever — checked
  // only when every module here carries its operation map, so a bare manifest cannot
  // make a registered operation look missing.
  const opsKnown = modules.length > 0 && modules.every((m) => m.operations !== undefined);
  const registeredOps = new Set(modules.flatMap((m) => Object.keys(m.operations?.handlers ?? {})));
  for (const m of modules) {
    for (const peer of m.manifest.peers ?? []) {
      for (const p of peer.permissions) {
        if (!declaredBy.has(p)) orphans.push(`peer ${code(peer.vertical)} → ${code(p)}`);
      }
      if (!opsKnown) continue;
      for (const op of peer.operations) {
        if (!registeredOps.has(op)) orphans.push(`peer ${code(peer.vertical)} → operation ${code(op)} (not registered)`);
      }
    }
    // #3161: a delegation's keys are the ceiling an actor's call for a person runs under; one no
    // module declares can never be held by the person, so the ceiling admits nothing, silently.
    for (const o of delegationOffences([m], declaredBy, new Set())) orphans.push(delegationOffenceLine(o));
    // #2316: a connection landing's key is granted to every connection of the provider; its
    // operation is what the connector invokes. Either one missing lands nothing, every pass.
    for (const l of m.manifest.connections ?? []) {
      if (!declaredBy.has(l.permission)) orphans.push(`connection ${code(l.provider)} → ${code(l.permission)}`);
      if (opsKnown && !registeredOps.has(l.operation)) {
        orphans.push(`connection ${code(l.provider)} → operation ${code(l.operation)} (not registered)`);
      }
    }
  }
  if (orphans.length) {
    cannot(
      `${rel} references ${orphans.length} permission key(s) or operation(s) nothing here declares:\n` +
        orphans.map((o) => `    ${o}`).join('\n') +
        `\n\n  A check against an undeclared key denies silently at runtime, forever — it never\n` +
        `  throws, so no test catches it. Fix the typo, or declare the key in the owning\n` +
        `  module's manifest.`,
    );
  }

  // A key a manifest declares `holder: 'system'` sits on the schedules/peers side above, or in a
  // system-held role, never in a role, a per-entity shape or an owner grant a person can be handed.
  const reservedKeys = reservedKeysOf(modules);
  const offences = reservedKeyOffences(
    { roles, grants, personGrants: ownerGrantSets(modules, src.OWNER_GRANTS) },
    reservedKeys,
  );
  if (offences.length) cannot(reservedKeyMessage(rel, entry, offences, reservedKeys));
  // #3161: a delegated call runs as a person, and no person holds a reserved key, so delegating
  // one could only ever be refused. Named here rather than left to read as a working ceiling.
  const reservedDelegated = delegationOffences(modules, declaredBy, reservedKeys).filter((o) => o.reason === 'reserved');
  if (reservedDelegated.length) cannot(reservedDelegationMessage(rel, reservedDelegated));
  // #2993: `definePermissions` refuses these at load; a surface built without it is held here too.
  const typeSurface = { modules, roles, scopeTypes: src.SCOPE_TYPES };
  const typeOffences = scopeTypeOffences(typeSurface);
  if (typeOffences.length) cannot(`${rel}/${entry}: the declared scope types do not hold together:\n${typeOffences.map((o) => `  - ${o}`).join('\n')}`);
  const scopeTypes = scopeTypesOf(typeSurface);

  const holders = new Map<string, string[]>();
  for (const r of roles) for (const p of r.permissions) holders.set(p, [...(holders.get(p) ?? []), r.key]);

  const registry = [...declaredBy.entries()].map(([key, v]) => ({ key, ...v })).sort(byKey);
  const registryColumns: [string, (r: (typeof registry)[number]) => string][] = [
    ['Key', (r) => code(r.key)],
    // One line, its pipes escaped, as an operation's reason is: a newline would split the row and
    // leave the reservation column unreadable to the plan classifier.
    ['Description', (r) => prose(r.description)],
    ['Declared by', (r) => r.modules.map(code).join(', ')],
  ];
  // A key's reservation is a declaration on its manifest, so dropping one must land in this diff.
  // The column appears once any key is reserved, so every other vertical's artifact reads as it did.
  if (reservedKeys.size) registryColumns.push(['Reserved to a system principal', (r) => (reservedKeys.has(r.key) ? 'yes' : '—')]);
  const out: string[] = [];

  out.push(
    `<!-- GENERATED by tools/permission-diff.mts from ${entry} — do not edit by hand.`,
    `     Regenerate: ${regenerate}`,
    `     HUMAN CHECKPOINT (CLAUDE.md): an agent may never self-approve a change to this`,
    `     file. Reviewer: §3 is the risk surface — a key gaining a role. -->`,
    ``,
    `# Permission snapshot — ${pkg}`,
    ``,
    `${registry.length} keys · ${modules.length} modules · ${roles.length} roles`,
    ``,
    `## 1. Registry — every key a registered manifest declares`,
    ``,
    ...table(registryColumns, registry),
    ``,
    `## 2. Roles — as defined by this vertical's provisioning code`,
    ``,
    `Identical in every tenant. Per-tenant customisation is a runtime concern.`,
    ``,
    `| Role | Permissions |`,
    `| --- | --- |`,
    ...roles.filter((r) => r.holder !== 'system').map((r) => `| ${code(r.key)} | ${sorted(r.permissions).map(code).join(', ')} |`),
    ``,
    ...(roles.some((r) => r.holder === 'system')
      ? [
          `### 2a. System-held roles — a platform host's standing principal`,
          ``,
          `Never given to a person: no invitation, member operation or role picker offers these. Each`,
          `holds only keys a module here reserves to a system principal (§1, K-55), so what a host can`,
          `do is exactly the keys shown. Widening one lands here, in the reviewed diff.`,
          ``,
          `| Role | Permissions |`,
          `| --- | --- |`,
          ...roles
            .filter((r) => r.holder === 'system')
            .map((r) => `| ${code(r.key)} | ${sorted(r.permissions).map(code).join(', ')} |`),
          ``,
        ]
      : []),
    `## 3. Coverage — which roles hold each key`,
    ``,
    `| Key | Held by |`,
    `| --- | --- |`,
    ...registry.map((r) => {
      const held = holders.get(r.key);
      return `| ${code(r.key)} | ${held ? sorted(held).map(code).join(', ') : '— no role —'} |`;
    }),
    ``,
  );

  let section = 4;
  // #2993: only a vertical that declares scope types gets this section, so every other artifact
  // reads as it did. A scope runs its type's modules only, so a key and a role exist per type.
  if (!scopeTypes[0]!.implicit) {
    const keysOf = new Map(modules.map((m) => [m.manifest.id, m.manifest.permissions.map((p) => p.key)] as const));
    const typesHolding = new Map<string, string[]>();
    for (const t of scopeTypes) {
      for (const key of new Set(t.modules.flatMap((id) => keysOf.get(id) ?? []))) {
        typesHolding.set(key, [...(typesHolding.get(key) ?? []), t.name]);
      }
    }
    const list = (values: readonly string[]) => values.map(code).join(', ') || '—';
    out.push(
      `## ${section}. Scope types — what a scope of each type runs`,
      ``,
      `A scope's type is fixed when it is provisioned. It runs only its type's modules (their`,
      `tables, operations and keys), and only its type's roles exist on it. A key or role moving`,
      `between types lands here, in the reviewed diff.`,
      ``,
      `| Type | Modules | Roles | Stores | Children | Reached |`,
      `| --- | --- | --- | --- | --- | --- |`,
      ...scopeTypes.map(
        (t) =>
          `| ${code(t.name)} | ${list(t.modules)} | ${list(t.roles)} | ${list(t.stores ?? [])} | ${list(t.children)} | ${t.accepts.map((a) => (a === 'direct' ? 'directly' : 'through its parent')).join(', ')} |`,
      ),
      ``,
      `### ${section}a. Keys by scope type`,
      ``,
      `| Key | Exists on |`,
      `| --- | --- |`,
      ...registry.map((r) => `| ${code(r.key)} | ${list(typesHolding.get(r.key) ?? [])} |`),
      ``,
    );
    section += 1;
  }
  if (grants.length) {
    out.push(
      `## ${section}. Entity-narrowed grant shapes`,
      ``,
      `Reachable WITHOUT a role, narrowed to one entity per principal. A key held by`,
      `no role in §3 but listed here is deliberate, not a gap.`,
      ``,
      ...grantShapeTable(grants),
      ``,
    );
    section += 1;
  }

  // §_. Scheduled work (#383): each declared schedule and the permissions its
  // module's SYSTEM principal holds to run it. Widening a schedule's authority
  // lands here, in the reviewed diff.
  const schedules = modules
    .flatMap((m) =>
      (m.manifest.schedules ?? []).map((s) => ({
        module: m.manifest.id,
        ...s,
        // #119: a purge horizon's schedule names the entity and its horizon, so a reviewer reads
        // what the grant deletes and when, not only that it exists.
        horizon: s.purge
          ? m.manifest.entityStates?.find((e) => e.entityType === s.purge!.entityType)?.purgeAfterDays
          : undefined,
      })),
    )
    .sort((a, b) => a.operation.localeCompare(b.operation));
  const purges = schedules.filter((s) => s.purge);
  if (schedules.length) {
    out.push(
      `## ${section}. Scheduled work — the system principal's grants`,
      ``,
      `Each runs on the platform sweep, under \`system:<module>\`, on the cadence shown.`,
      `The permissions are what that system principal is granted at provisioning — a`,
      `schedule can do exactly this and no more.`,
      ``,
      `| Operation | Cadence | System principal | Permissions |`,
      `| --- | --- | --- | --- |`,
      ...schedules.map(
        (s) =>
          `| ${code(s.operation)}${s.purge ? ` — purges a trashed ${code(s.purge.entityType)} after ${s.horizon} days` : ''} | ${s.cadence ? (s.due === 'event' && !s.purge ? `when its work is due, else every ${s.cadence.everyMinutes} min` : `every ${s.cadence.everyMinutes} min`) : '—'} | ${code(`system:${s.module}`)} | ${sorted(s.permissions ?? []).map(code).join(', ') || '— none —'} |`,
      ),
      ``,
      ...(purges.length
        ? [
            `A purge horizon's grant is scope-wide, and narrower than it reads: a key the system`,
            `principal holds only for a purge is refused to it everywhere except the purge sweep's own`,
            `call of that operation, one entity at a time, on an entity still in the bin past its horizon.`,
            ``,
          ]
        : []),
    );
    section += 1;
  }

  // §_. Peers (#1706): the other verticals of the same tenant this one lets call it, what
  // each may invoke and what it holds while doing so. Widening what another app may do
  // here lands in this section, in the reviewed diff, like any other widening.
  const peers = modules
    .flatMap((m) => (m.manifest.peers ?? []).map((p) => ({ module: m.manifest.id, ...p })))
    .sort((a, b) => a.vertical.localeCompare(b.vertical) || a.module.localeCompare(b.module));
  if (peers.length) {
    out.push(
      `## ${section}. Other verticals — what each may do here`,
      ``,
      `Each is another vertical of the SAME tenant, calling through the platform as`,
      `\`vertical:<slug>\`. It holds the permissions`,
      `shown on every instance of this vertical from provisioning on, and no others: a key`,
      `removed here stops being held on every instance at the first call after the promote`,
      `(#2263). It may invoke only the operations shown (none: it may only receive). A tenant`,
      `switches one off per scope with \`revokeFromPeer\`. A call it makes for a person, with a`,
      `token this vertical verifies itself, runs as that person within the Delegations section`,
      `below, and is admitted only while this vertical is admitted here and switched on (#3161).`,
      ``,
      `| Vertical | Declared by | May invoke | Holds |`,
      `| --- | --- | --- | --- |`,
      ...peers.map(
        (p) =>
          `| ${code(p.vertical)} | ${code(p.module)} | ${sorted(p.operations).map(code).join(', ') || '— none (receive only) —'} | ${sorted(p.permissions).map(code).join(', ')} |`,
      ),
      ``,
    );
    section += 1;
  }

  // §_. Store operations (#2996, K-64): the key an operation checks before it mints the proof a
  // scope-store call needs. A store operation with no row here cannot be called, so widening what a
  // store may be asked to do lands in this section. Rendered only when one is declared.
  const storeRows = (src.STORES ?? [])
    .flatMap((store) => Object.entries(store.operations).map(([operation, key]) => ({ binding: store.binding, operation, key })))
    .sort((a, b) => a.binding.localeCompare(b.binding) || a.operation.localeCompare(b.operation));
  if (storeRows.length) {
    out.push(
      `## ${section}. Store operations — which key a proof for each needs`,
      ``,
      `A module operation does not call its store inside its transaction. It checks the key below with`,
      `\`ctx.storeProof\`, which records a proof good for one call of that operation, by that caller, for a`,
      `minute; host code then makes the call with it. A store operation not listed cannot be called.`,
      ``,
      `| Binding | Store operation | Key |`,
      `| --- | --- | --- |`,
      // An operation name may hold a pipe (the grammar refuses only @, : and whitespace), which would
      // split the row. Escaped for the table only; the declared name is unchanged.
      ...storeRows.map((r) => `| ${code(r.binding)} | ${code(r.operation).replaceAll('|', '\\|')} | ${code(r.key)} |`),
      ``,
    );
    section += 1;
  }

  // §_. Delegations (#3161): the other apps of the tenant that may act for a PERSON here, with
  // which keys and over which exchange channels. Letting another app act for people lands in this
  // section, in the reviewed diff. Rendered only when one is declared, so no other artifact moves.
  const delegations = modules
    .flatMap((m) => (m.manifest.delegations ?? []).map((d) => ({ module: m.manifest.id, ...d })))
    .sort((a, b) => a.actor.localeCompare(b.actor) || a.module.localeCompare(b.module));
  if (delegations.length) {
    out.push(
      `## ${section}. Delegations — which apps may act for a person here`,
      ``,
      `Each is another app of the SAME tenant, calling as a person signed in to it, with a token`,
      `the team's auth-server exchanged for that person. The call runs as the person: the keys`,
      `shown are a ceiling over what the person already holds here, never a grant, so a key the`,
      `person lacks stays refused. \`mcp\` is the two-step exchange this vertical's MCP endpoint`,
      `takes; \`peer\` lets the app act for anyone signed in to it, on a peer call, with no step here.`,
      ``,
      `| Actor | Declared by | May act with | Channels |`,
      `| --- | --- | --- | --- |`,
      ...delegations.map(
        (d) =>
          `| ${code(d.actor)} | ${code(d.module)} | ${sorted(d.permissions).map(code).join(', ')} | ${sorted(d.channels ?? ['mcp']).map(code).join(', ')} |`,
      ),
      ``,
    );
    section += 1;
  }

  // §_. Provider connections (#2316): which key the platform grants every connection of a provider,
  // and the operation its data lands through. A connection acts for whoever holds the provider's
  // token, so the key it is given is reviewed here, like a peer's.
  const landings = modules
    .flatMap((m) => (m.manifest.connections ?? []).map((l) => ({ module: m.manifest.id, ...l })))
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.module.localeCompare(b.module));
  if (landings.length) {
    out.push(
      `## ${section}. Provider connections — what each provider's connections may do here`,
      ``,
      `Every live connection of the provider in a tenant where this vertical is installed is`,
      `granted the key shown on each instance, and bound so its data lands through the operation`,
      `shown — by the platform, from the version the instance runs, on the connector pass after the`,
      `connection appears. A connection acts for whoever holds the provider's token, never as a`,
      `person. Revoking the connection takes back the key and the binding together.`,
      ...(landings.some((l) => l.bind === 'on-request')
        ? [
            ``,
            `A provider marked *on request* is the exception: the platform grants and binds nothing new for`,
            `it by itself. An instance binds a connection of its own, with its own options, when it asks.`,
            `A key and binding an earlier version granted every instance stay until they are removed.`,
          ]
        : []),
      ``,
      `| Provider | Declared by | Lands through | Holds | Options |`,
      `| --- | --- | --- | --- | --- |`,
      ...landings.map(
        (l) =>
          `| ${code(l.provider)}${l.bind === 'on-request' ? ' *(on request)*' : ''} | ${code(l.module)} | ${code(l.operation)} | ${code(l.permission)} | ${
            l.options && Object.keys(l.options).length
              ? Object.entries(l.options)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([k, v]) => code(`${k}: ${JSON.stringify(v)}`))
                  .join(', ')
              : '—'
          } |`,
      ),
      ``,
    );
    section += 1;
  }

  // §_. The cross-vertical edges (#1705), out and in. Both are flows of this tenant's data
  // across a vertical boundary, so they are reviewed where keys are: widening what leaves,
  // or what enters, cannot merge without appearing here.
  const exported = modules
    .flatMap((m) => (m.manifest.events?.exports ?? []).map((e) => ({ module: m.manifest.id, ...e })))
    .sort((a, b) => a.type.localeCompare(b.type));
  if (exported.length) {
    out.push(
      `## ${section}. Exported events — what leaves this vertical`,
      ``,
      `Another vertical of the SAME tenant receives an event of these types only while its`,
      `principal (\`vertical:<slug>\`) holds the key at this app's scope — the check a person's`,
      `read passes. Only instances emitted with piiClass \`none\` ever cross; a classified one is`,
      `withheld and named, never carried.`,
      ``,
      `| Event type | Version | Key the receiver must hold | Declared by |`,
      `| --- | --- | --- | --- |`,
      ...exported.map((e) => `| ${code(e.type)} | ${e.schemaVersion} | ${code(e.readPermission)} | ${code(e.module)} |`),
      ``,
    );
    section += 1;
  }
  const imported = modules
    .flatMap((m) =>
      (m.manifest.events?.consumes ?? [])
        .filter((c) => c.from !== undefined)
        .map((c) => ({ module: m.manifest.id, from: c.from!, type: c.type, schemaVersion: c.schemaVersion })),
    )
    .sort((a, b) => a.from.localeCompare(b.from) || a.type.localeCompare(b.type));
  if (imported.length) {
    out.push(
      `## ${section}. Imported events — what this vertical receives from others`,
      ``,
      `Delivered from the named vertical's one instance in the same tenant, never across`,
      `tenants. Declaring a type here is a request: the producer's own exports decide what`,
      `arrives, and its grant to this vertical decides whether anything does.`,
      ``,
      `| From | Event type | Version | Handled by |`,
      `| --- | --- | --- | --- |`,
      ...imported.map((i) => `| ${code(i.from)} | ${code(i.type)} | ${i.schemaVersion} | ${code(i.module)} |`),
      ``,
    );
    section += 1;
  }

  // §_. Upload links: an attachment target that declares `uploadLinks` lets an operation hand
  // out a URL that admits ONE file with no session at all. The key is the minter's (checked
  // again at redemption); what the bearer of the URL can add is bounded by the size and the
  // types shown. Absent when nothing declares one, so a vertical without it is unchanged.
  const uploadTargets = modules
    .flatMap((m) =>
      (m.manifest.attachmentTargets ?? [])
        .filter((t) => t.uploadLinks !== undefined)
        .map((t) => ({ module: m.manifest.id, ...t })),
    )
    .sort((a, b) => a.entityType.localeCompare(b.entityType) || a.module.localeCompare(b.module));
  if (uploadTargets.length) {
    out.push(
      `## ${section}. Upload links — what a bearer URL may add`,
      ``,
      `An operation may mint a single-use, short-lived URL (ten minutes by default, an hour at`,
      `most) that lets whoever holds it upload ONE file to ONE entity of these types, with no`,
      `session. The file is written as the principal who minted the link, who must hold the key`,
      `shown on that entity when it is minted and again when it is redeemed. The size and the`,
      `types are the most a link can be minted for.`,
      ``,
      `| Entity type | Minter must hold | Max size (bytes) | Media types | Declared by |`,
      `| --- | --- | --- | --- | --- |`,
      ...uploadTargets.map(
        (t) =>
          `| ${code(t.entityType)} | ${code(t.writePermission ?? t.readPermission)} | ${t.uploadLinks!.maxBytes} | ${
            t.uploadLinks!.contentTypes ? sorted(t.uploadLinks!.contentTypes).map(code).join(', ') : 'any'
          } | ${code(t.module)} |`,
      ),
      ``,
    );
    section += 1;
  }

  // §_. Operations (#2384): the key each registered operation declares it checks, read off the
  // declaration the binder carries. Always present beside a registry, so its absence in an older
  // artifact means "not emitted yet", never "no operations".
  const operations = modules
    .flatMap((m) =>
      Object.keys(m.operations?.handlers ?? {}).map((name) => ({
        name,
        module: m.manifest.id,
        row: m.operations!.checks === undefined
          ? { key: '— not readable: bound by a kernel that does not carry declarations —', on: '—' }
          : operationRow(m.operations!.checks[name]),
      })),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.module.localeCompare(b.module));
  // A bare manifest carries no operation map: its operations are UNKNOWN here, not absent — the
  // same reading the peer check takes (`opsKnown`). Named under the table, never folded into "none".
  const unknown = modules.filter((m) => m.operations === undefined).map((m) => m.manifest.id).sort();
  out.push(
    `## ${section}. Operations — which key each checks`,
    ``,
    `The check each registered operation DECLARES it opens with, and what it narrows to. A`,
    `proof walk lists this module's keys only; a composed engine's key it reaches is declared by`,
    `the engine. "Checked in code, not declared" is an operation whose handler makes its own check`,
    `with nothing declared, so no artifact can name its key. Who holds a key is §3 and the grant`,
    `shapes.`,
    ``,
    ...(operations.length
      ? [
          `| Operation | Key | Checked on | Declared by |`,
          `| --- | --- | --- | --- |`,
          ...operations.map((o) => `| ${code(o.name)} | ${o.row.key} | ${o.row.on} | ${code(o.module)} |`),
        ]
      : unknown.length
        ? []
        : [`_No module here registers an operation._`]),
    ...(operations.length && unknown.length ? [``] : []),
    ...(unknown.length
      ? [`Operations not readable for ${unknown.map(code).join(', ')}: registered as a bare manifest, so its operations are not known here.`]
      : []),
    ``,
  );
  section += 1;

  out.push(
    `## ${section}. Not covered by this artifact`,
    ``,
    `- **The grants themselves** — per-principal, per-entity, minted at runtime with`,
    `  random ULIDs. Only their shapes above are representable deterministically.`,
    `- **Operator-defined roles** — roles created against a live deployment. This`,
    `  artifact covers provisioning code only.`,
    ``,
  );
  return out.join('\n');
}

// Verticals live in demos/ (demo verticals) AND apps/ (real platform verticals —
// e.g. apps/dashboard, the platform vertical). A vertical declares WHERE its permission
// surface lives via package.json `substrat.permissions` — a path to the module exporting a
// `definePermissions(...)` result. Discovery keys off that declared pointer, not a magic
// `src/seed.ts` re-export, so the location is a code fact rather than a naming convention.
interface Vertical {
  rel: string;
  dir: string;
  entry: string;
  pkg: string;
  /** package.json `substrat.ownerGrants`, the string members of it (#2430). */
  ownerGrants: string[];
}

/** The declared entry of one project directory, or `undefined` when it declares none. */
function declaredEntry(dir: string, rel: string): Vertical | undefined {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(pkgPath, 'utf8'));
  } catch (e) {
    // Not exit 1: an unreadable package.json is the tool unable to do its job, and
    // exit 1 in this convention means "the artifact is out of date" — a caller told
    // that regenerates and commits, which fixes nothing.
    cannot(`${rel}/package.json is not valid JSON: ${(e as Error).message}`);
  }
  // `null` and `[]` parse fine and are not package objects; reading `.substrat` off
  // `null` would throw a TypeError past `cannot` and exit 1 — the same lie again.
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    cannot(`${rel}/package.json is valid JSON but not an object.`);
  }
  const pkgJson = parsed as { name?: string; substrat?: { permissions?: string; ownerGrants?: unknown } };
  const entry = pkgJson.substrat?.permissions;
  if (entry === undefined || entry === null) return undefined;
  // Declared-but-not-a-path is a broken declaration, not an absent one. `join(dir,
  // {})` would throw a TypeError past `cannot` and exit 1 — "the artifact is out of
  // date" — which sends the caller to regenerate something that cannot be read.
  if (typeof entry !== 'string' || entry.trim() === '') {
    cannot(
      `${rel} declares \`substrat.permissions\` as ${JSON.stringify(entry)}, not a path.\n` +
        `  Remedy: point it at the module that exports \`definePermissions(...)\`, e.g.\n` +
        `  \`"substrat": { "permissions": "src/provision.ts" }\`. See demos/todo.`,
    );
  }
  // #2430: an owner grant is a person's grant, so a list this cannot read is refused, never read as none.
  const ownerGrants = declaredOwnerGrants(pkgJson.substrat?.ownerGrants);
  if ('problem' in ownerGrants) cannot(`${rel}/package.json ${ownerGrants.problem}.`);
  return { rel, dir, entry, pkg: pkgJson.name ?? rel, ownerGrants: ownerGrants.grants };
}

const verticals: Vertical[] = [];
if (projectDir !== undefined) {
  // `--root`: exactly one project, named by the path the caller gave. No sweep, so
  // there is no "skipped silently" hazard to guard — the caller asked for THIS one,
  // and every way it cannot be rendered is an exit 2 below.
  const rel = rootArg!;
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    cannot(`--root ${rel} is not a directory.`);
  }
  const one = declaredEntry(projectDir, rel);
  if (!one) {
    cannot(
      `${rel} declares no \`substrat.permissions\` in package.json.\n` +
        `  Rendering nothing and exiting 0 would be a green light over a permission surface\n` +
        `  nobody reviewed.\n` +
        `  Remedy: add \`"substrat": { "permissions": "src/provision.ts" }\` pointing at the\n` +
        `  module that exports \`definePermissions(...)\`. See demos/todo.`,
    );
  }
  verticals.push(one);
} else {
  // Verticals live in demos/ (demo verticals) AND apps/ (real platform verticals —
  // e.g. apps/dashboard, the platform vertical). A vertical declares WHERE its permission
  // surface lives via package.json `substrat.permissions` — a path to the module exporting a
  // `definePermissions(...)` result. Discovery keys off that declared pointer, not a magic
  // `src/seed.ts` re-export, so the location is a code fact rather than a naming convention.
  for (const group of ['demos', 'apps']) {
    const groupDir = join(root, group);
    let entries: string[];
    try {
      entries = readdirSync(groupDir);
    } catch {
      continue;
    }
    for (const n of entries) {
      const dir = join(groupDir, n);
      if (!statSync(dir).isDirectory()) continue;
      const one = declaredEntry(dir, `${group}/${n}`);
      if (!one) {
        // A package that looks like a vertical (has a seed) but declares no permissions entry
        // would vanish from the checkpoint — worse than no checkpoint. Fail loudly, don't skip.
        if (existsSync(join(dir, 'src/seed.ts'))) {
          cannot(
            `${group}/${n} looks like a vertical (has src/seed.ts) but declares no\n` +
              `  \`substrat.permissions\` in package.json — it would be skipped and CI would go\n` +
              `  green over a permission surface nobody reviewed.\n` +
              `  Remedy: add \`"substrat": { "permissions": "src/provision.ts" }\` pointing at the\n` +
              `  module that exports \`definePermissions(...)\`. See demos/todo.`,
          );
        }
        continue;
      }
      verticals.push(one);
    }
  }
  verticals.sort((a, b) => a.rel.localeCompare(b.rel));

  if (verticals.length === 0) cannot(`no package under demos/ or apps/ declares substrat.permissions.`);
}

const drifted: string[] = [];
for (const { rel, dir, entry, pkg, ownerGrants } of verticals) {
  const mod = (await import(pathToFileURL(join(dir, entry)).href)) as VerticalModule;
  const surface = mod.permissions;
  // The vacuity plug: a declared entry that exports no `permissions` (or an empty one) would
  // render a green light over nothing.
  if (!surface || !surface.modules || !surface.roles) {
    cannot(
      `${rel}/${entry} exports no \`permissions\` (a definePermissions() result).\n` +
        `  Without it this vertical is skipped and CI goes green over a permission surface\n` +
        `  nobody reviewed — worse than having no checkpoint at all.\n` +
        `  Remedy: export \`const permissions = definePermissions({ modules, roles, entityGrants })\`.\n` +
        `  See demos/todo/src/provision.ts.`,
    );
  }
  // Normalise to the shape render()/collectRegistry() already consume, so their output — and
  // therefore both artifacts — is byte-identical to the pre-migration seed.ts discovery.
  const src: Surface = {
    MODULES: surface.modules,
    ROLES: surface.roles,
    ENTITY_GRANTS: surface.entityGrants ?? [],
    OWNER_GRANTS: ownerGrants,
    ...(surface.scopeTypes ? { SCOPE_TYPES: surface.scopeTypes } : {}),
    ...(surface.stores?.length ? { STORES: surface.stores } : {}),
  };

  // D-22 for exported events (#1705 PR 3): an export's payload is a contract with another
  // vertical's deployed code, and `lint:export-schemas` can only compare the payload schemas
  // `model.json` carries. So every exported (type, schemaVersion) must be IN it. Without this, a
  // vertical that exports and never emits the schema would pass the classifier by carrying
  // nothing to classify. Refused in emit mode too: rendering over it would not fix it. The
  // artifact is read as checked in, and `lint:model --check` holds it to the declaration.
  const exported = src.MODULES.flatMap((m) => m.manifest.events?.exports ?? []);
  if (exported.length > 0) {
    const modelPath = join(dir, 'model.json');
    let modelExports: Record<string, { schemaVersion?: number }> = {};
    if (existsSync(modelPath)) {
      try {
        modelExports = (JSON.parse(readFileSync(modelPath, 'utf8')) as { exports?: typeof modelExports }).exports ?? {};
      } catch (e) {
        cannot(`${rel}/model.json is not valid JSON: ${(e as Error).message}`);
      }
    }
    const missing = exported.filter((e) => modelExports[e.type]?.schemaVersion !== e.schemaVersion);
    if (missing.length > 0) {
      cannot(
        `${rel} exports event type(s) whose payload schema its model.json does not carry:\n` +
          missing.map((e) => `  ${e.type} v${e.schemaVersion}`).join('\n') +
          `\n  Another vertical parses these payloads, and the breaking-change rule (lint:export-schemas)\n` +
          `  can only judge a schema the model carries. Remedy: pass the exports to the model,\n` +
          `  \`emitModel(entities, { exports: exportedEventSchemasOf(ops, eventsExportedBy(ops, {...})) })\`,\n` +
          `  then run \`pnpm lint:model\`.`,
      );
    }
  }

  // The human snapshot (PERMISSIONS.md) is the one checked-in artifact — the review surface for
  // the permission checkpoint. The machine-readable registry is no longer committed (D-41):
  // `substrat push` derives it from the same `permissions` entry via `buildPermissionRegistry`,
  // so there is no generated JSON in git to keep in sync.
  const artifacts: { path: string; content: string }[] = [
    { path: join(dir, 'PERMISSIONS.md'), content: render(rel, pkg, src, regenerateFor(dir), entry) },
  ];

  for (const { path, content } of artifacts) {
    // Repo-relative in the sweep; relative to where the caller stands in `--root`
    // mode, where the project is not under this repo's root at all.
    const shown = projectDir === undefined ? toPosix(relative(root, path)) : toPosix(relative(process.cwd(), path));
    if (!check) {
      writeFileSync(path, content);
      continue;
    }
    if (!existsSync(path)) {
      cannot(
        `${shown} does not exist.\n` +
          `  A missing artifact is a broken setup, not drift.\n` +
          `  Remedy: ${rerun} && git add ${shown}`,
      );
    }
    if (readFileSync(path, 'utf8') !== content) drifted.push(shown);
  }
}

if (drifted.length) {
  console.error(`permission-diff: ${drifted.length} artifact(s) out of date\n`);
  for (const path of drifted) console.error(`  ✗ ${path}`);
  console.error(
    `\n  The permission surface changed and the checkpoint was not regenerated.\n` +
      `  Run: ${rerun} — then READ the diff. Someone must approve it.\n`,
  );
  process.exit(1);
}

console.log(
  check
    ? `permission-diff: ${verticals.length} snapshot(s) match`
    : `permission-diff: wrote ${verticals.length} snapshot(s)`,
);
