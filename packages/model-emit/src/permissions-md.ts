/**
 * A vertical's `PERMISSIONS.md`: the permission-diff human checkpoint (CLAUDE.md), rendered from
 * its declared permission surface.
 *
 * Moved here from `tools/permission-diff.mts` (D-76, #3623) so that it has a version an app can
 * pin. The platform's build re-emits `PERMISSIONS.md` from a release's source and refuses the
 * release when a byte differs, and it renders with the `@substrat-run/model-emit` the app's own
 * lockfile resolves, never with whichever copy the platform carries. A change to what this file
 * writes for the same surface would refuse releases that passed before, so it is a change of this
 * package's major (D-76, K-65).
 *
 * The output is a pure function of the surface, the entry's path and the package name: no time, no
 * path on any machine, and a collation locale named at every sort rather than taken from the
 * process (`'en'`), so the studio's container, a laptop and the platform build agree byte for byte.
 * The regenerate command in the header follows the package, not where the vertical sits, for the
 * same reason: it used to be the path from the tool's checkout, which no build reproduces.
 *
 * It renders; it does not discover. Reading `substrat.permissions` and importing the entry is the
 * caller's: `tools/permission-diff.mts` in this repository, `substrat surface` and the platform
 * build everywhere else.
 */
import {
  declaredOwnerGrants,
  delegationOffenceLine,
  delegationOffences,
  ownerGrantSets,
  reservedDelegationMessage,
  reservedKeyMessage,
  reservedKeyOffences,
  reservedKeysOf,
  scopeTypeOffences,
  scopeTypesOf,
  type ScopeTypeDeclaration,
} from '@substrat-run/contracts';

/** The surface cannot be rendered: what to fix, never "re-emit". */
export class PermissionsEmitError extends Error {
  override readonly name = 'PermissionsEmitError';
}

function refuse(message: string): never {
  throw new PermissionsEmitError(message);
}

/** What `renderPermissionsMd` reads. Everything but `permissions` is a fact from package.json. */
export interface PermissionsInput {
  /** package.json `name`. It heads the snapshot and decides the regenerate command. */
  readonly pkg: string | undefined;
  /** package.json `substrat.permissions`: the module the surface was imported from. */
  readonly entry: string;
  /** That module's `permissions` export, a `definePermissions(...)` result. */
  readonly permissions: unknown;
  /** package.json `substrat.ownerGrants`, as declared (#2430). Absent reads as none. */
  readonly ownerGrants?: unknown;
  /** How a refusal names the vertical. Never rendered into the file. */
  readonly name?: string;
}

/**
 * The command the header tells a reader to run. A package of this repository (`@substrat-run/…`)
 * is held by the repository's sweep; any other vertical re-emits with `substrat surface`.
 */
/**
 * How a scope type is reached, in the words `PERMISSIONS.md` writes and the bump classifier reads back
 * (`REACHED` in model-view's `bump.ts`): one phrase per access, no comma inside one.
 */
const REACHED_WORDS: Record<string, string> = {
  direct: 'directly',
  parent: 'through its parent',
  app: 'as the app through its parent',
};
const reachedWords = (access: string): string => REACHED_WORDS[access] ?? access;

export function permissionsRegenerateCommand(pkg: string | undefined): string {
  return pkg?.startsWith('@substrat-run/') ? 'pnpm lint:permissions' : 'substrat surface';
}

/**
 * The `PERMISSIONS.md` of a vertical, from its declared surface. Throws `PermissionsEmitError` for a
 * surface no snapshot can honestly describe: no `permissions` export, a registry declaring no key,
 * a key cited that nothing declares, a reserved key a person could be handed, scope types that do
 * not hold together.
 */
export function renderPermissionsMd(input: PermissionsInput): string {
  const name = input.name ?? input.pkg ?? 'the app';
  const surface = input.permissions as PermissionsLike | undefined;
  // The vacuity plug: a declared entry that exports no `permissions` (or an empty one) would
  // render a green light over nothing.
  if (!surface || typeof surface !== 'object' || !surface.modules || !surface.roles) {
    refuse(
      `${name}/${input.entry} exports no \`permissions\` (a definePermissions() result).\n` +
        `  Without it the app has no permission snapshot, and nothing reviews its surface.\n` +
        `  Remedy: export \`const permissions = definePermissions({ modules, roles, entityGrants })\`.\n` +
        `  See demos/todo/src/provision.ts.`,
    );
  }
  // #2430: an owner grant is a person's grant, so a list this cannot read is refused, never read as none.
  const ownerGrants = declaredOwnerGrants(input.ownerGrants);
  if ('problem' in ownerGrants) refuse(`${name}/package.json ${ownerGrants.problem}.`);
  const src: Surface = {
    MODULES: surface.modules,
    ROLES: surface.roles,
    ENTITY_GRANTS: surface.entityGrants ?? [],
    OWNER_GRANTS: ownerGrants.grants,
    ...(surface.scopeTypes ? { SCOPE_TYPES: surface.scopeTypes } : {}),
    ...(surface.stores?.length ? { STORES: surface.stores } : {}),
  };
  return render(name, input.pkg ?? 'unnamed package', src, permissionsRegenerateCommand(input.pkg), input.entry);
}

// Structural shapes, deliberately not imported from the kernel: the renderer needs a few fields,
// and an app pins this package beside its own kernel, which may be older or newer.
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
  /** D-89 (row 14 step 2): events taken through a use, by contract and member. */
  uses?: { use: string; event: string }[];
}
interface PeerLike {
  vertical: string;
  operations: string[];
  permissions: string[];
}
/** App contracts step 5: a contract this app offers, served by these operations, checking these keys. */
interface OfferLike {
  contract: string;
  operations: string[];
  permissions: string[];
  /** D-89: the exported event types that are the contract's members, released to a bound install without their read key. */
  events?: string[];
  /** D-89 (row 14 step 3-3): per serving operation, the output fields withheld from a use without personal data. */
  personal?: { operation: string; fields: string[] }[];
}
/** #3161: an app that may act for a person here, with which keys, on which exchange channels. */
interface DelegationLike {
  /** An app, or (D-89, row 14) `contract` instead: whichever install a tenant binds here for it. */
  actor?: string;
  contract?: string;
  /** A key list, or `'own'`: the person's own keys (#3360). */
  permissions: string[] | 'own';
  channels?: string[];
}
interface ConnectionLike {
  provider: string;
  operation: string;
  permission: string;
  options?: Record<string, unknown>;
  /** Who binds a connection: every install (absent), or an instance on request. */
  bind?: 'every-install' | 'on-request';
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
    offers?: OfferLike[];
    /** D-89 Q3: the contracts this app uses, as whom and with or without personal data. */
    uses?: { contract: string; as: 'app' | 'person'; personalData: boolean }[];
    delegations?: DelegationLike[];
    events?: EventsLike;
    /** Upload links: which attachment targets admit a single-use upload URL, and under what policy. */
    attachmentTargets?: {
      entityType: string;
      readPermission: string;
      writePermission?: string;
      uploadLinks?: { maxBytes: number; contentTypes?: string[] };
    }[];
    /** #4315: which key reads a file-source provider's items, checked on which of the app's entities. */
    sourceReads?: { provider: string; permission: string; entityType: string }[];
    /** #4315: which key uploads to a file-source provider's storage, on which entity, how large and which types. */
    sourceWrites?: { provider: string; permission: string; entityType: string; maxBytes: number; contentTypes?: string[] }[];
  };
  /** A registration's operations — present on a ModuleRegistration, absent on a bare manifest (#1835). */
  operations?: { handlers: Record<string, unknown>; checks?: Record<string, CheckLike> };
  /**
   * D-85 (#3752): a registration's jobs. A job's `permissions` are seated on `system:<module>` at
   * provisioning, scope-wide, so they are rendered beside the schedules' grants.
   */
  jobs?: Readonly<Record<string, { readonly permissions?: readonly string[] }>>;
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

const byKey = <T extends { key: string }>(a: T, b: T) => a.key.localeCompare(b.key, 'en');
const sorted = (keys: string[]) => [...keys].sort((a, b) => a.localeCompare(b, 'en'));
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
 * `name` is how a refusal names the vertical, and is never rendered. `regenerate` is the command
 * its header tells a reader to run.
 */
function render(name: string, pkg: string, src: Surface, regenerate: string, entry: string): string {
  const modules = src.MODULES ?? [];
  const roles = [...(src.ROLES ?? [])].sort(byKey);
  const grants = [...(src.ENTITY_GRANTS ?? [])].sort((a, b) =>
    a.entityType.localeCompare(b.entityType, 'en'),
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
      `     file. Reviewer: this app declares NO permission surface — any key or role`,
      `     appearing here is the risk surface. -->`,
      ``,
      `# Permission snapshot — ${pkg}`,
      ``,
      `0 keys · 0 modules · 0 roles`,
      ``,
      `## No permission surface`,
      ``,
      `This app declares an explicitly empty surface`,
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
    refuse(
      `${name} registers ${modules.length} module(s) declaring zero permissions.\n` +
        `  A permission snapshot over an empty registry is a green light over nothing.\n` +
        `  Remedy: check that the modules in ${name}'s permissions entry are the array buildHost registers.`,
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
  // D-85 (#3752): a job's keys are seated on its module's system principal, as a schedule's are; an
  // undeclared one would fail its pass's first file call, silently from the module's side.
  for (const m of modules) {
    for (const [job, d] of Object.entries(m.jobs ?? {})) {
      for (const p of d.permissions ?? []) {
        if (!declaredBy.has(p)) orphans.push(`job ${code(job)} → ${code(p)}`);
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
    // Step 5: an offer's keys are held by every install bound to it, and its operations are that
    // install's allowlist here, so an undeclared key or an unregistered operation fails the same way.
    for (const offer of m.manifest.offers ?? []) {
      for (const p of offer.permissions) {
        if (!declaredBy.has(p)) orphans.push(`offer ${code(offer.contract)} → ${code(p)}`);
      }
      // D-89: an event member is released to a bound install without the export's read key, so it
      // must be a type this module exports: an offered event nothing exports names a release nobody sees.
      const exported = new Set((m.manifest.events?.exports ?? []).map((e) => e.type));
      for (const type of offer.events ?? []) {
        if (!exported.has(type)) orphans.push(`offer ${code(offer.contract)} → event ${code(type)} (not exported)`);
      }
      if (!opsKnown) continue;
      for (const op of offer.operations) {
        if (!registeredOps.has(op)) orphans.push(`offer ${code(offer.contract)} → operation ${code(op)} (not registered)`);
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
    refuse(
      `${name} references ${orphans.length} permission key(s) or operation(s) nothing here declares:\n` +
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
  if (offences.length) refuse(reservedKeyMessage(name, entry, offences, reservedKeys));
  // #3161: a delegated call runs as a person, and no person holds a reserved key, so delegating
  // one could only ever be refused. Named here rather than left to read as a working ceiling.
  const reservedDelegated = delegationOffences(modules, declaredBy, reservedKeys).filter((o) => o.reason === 'reserved');
  if (reservedDelegated.length) refuse(reservedDelegationMessage(name, reservedDelegated));
  // #2993: `definePermissions` refuses these at load; a surface built without it is held here too.
  const typeSurface = { modules, roles, scopeTypes: src.SCOPE_TYPES };
  const typeOffences = scopeTypeOffences(typeSurface);
  if (typeOffences.length) refuse(`${name}/${entry}: the declared scope types do not hold together:\n${typeOffences.map((o) => `  - ${o}`).join('\n')}`);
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
    `## 2. Roles — as defined by this app's provisioning code`,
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
    // #3962: the role a scope's owner is seated in, per type. The column appears once a type names
    // one, so an artifact with none reads as it did; `—` is the app's one owner role.
    const owners = scopeTypes.some((t) => t.ownerRole !== null);
    out.push(
      `## ${section}. Scope types — what a scope of each type runs`,
      ``,
      `A scope's type is fixed when it is provisioned. It runs only its type's modules (their`,
      `tables, operations and keys), and only its type's roles exist on it. A key or role moving`,
      `between types lands here, in the reviewed diff.`,
      ``,
      `| Type | Modules | Roles | Stores | Children | Reached |${owners ? ' Owner role |' : ''}`,
      `| --- | --- | --- | --- | --- | --- |${owners ? ' --- |' : ''}`,
      ...scopeTypes.map(
        (t) =>
          `| ${code(t.name)} | ${list(t.modules)} | ${list(t.roles)} | ${list(t.stores ?? [])} | ${list(t.children)} | ${t.accepts.map(reachedWords).join(', ')} |` +
          (owners ? ` ${t.ownerRole === null ? '—' : code(t.ownerRole)} |` : ''),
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
    .sort((a, b) => a.operation.localeCompare(b.operation, 'en'));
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

  // §_. Jobs (D-85, #3752): each declared job that holds keys, and the system principal its passes
  // hold them as. A job's keys are seated at provisioning like a schedule's, scope-wide, so widening
  // what a pass may touch lands here, in the reviewed diff.
  const jobs = modules
    .flatMap((m) =>
      Object.entries(m.jobs ?? {}).map(([job, d]) => ({ module: m.manifest.id, job, permissions: d.permissions ?? [] })),
    )
    .filter((j) => j.permissions.length > 0)
    .sort((a, b) => a.job.localeCompare(b.job, 'en') || a.module.localeCompare(b.module, 'en'));
  if (jobs.length) {
    out.push(
      `## ${section}. Jobs — the system principal's grants`,
      ``,
      `Each job's passes run under \`system:<module>\` and hold the permissions shown, on every`,
      `scope the module runs on, from provisioning on. A pass can do exactly this and no more.`,
      ``,
      `| Job | System principal | Permissions |`,
      `| --- | --- | --- |`,
      ...jobs.map((j) => `| ${code(j.job)} | ${code(`system:${j.module}`)} | ${sorted([...j.permissions]).map(code).join(', ')} |`),
      ``,
    );
    section += 1;
  }

  // §_. Peers (#1706): the other verticals of the same tenant this one lets call it, what
  // each may invoke and what it holds while doing so. Widening what another app may do
  // here lands in this section, in the reviewed diff, like any other widening.
  const peers = modules
    .flatMap((m) => (m.manifest.peers ?? []).map((p) => ({ module: m.manifest.id, ...p })))
    .sort((a, b) => a.vertical.localeCompare(b.vertical, 'en') || a.module.localeCompare(b.module, 'en'));
  if (peers.length) {
    out.push(
      `## ${section}. Other apps — what each may do here`,
      ``,
      `Each is another app of the SAME tenant, calling through the platform as`,
      `\`vertical:<slug>\`. It holds the permissions`,
      `shown on every instance of this app from provisioning on, and no others: a key`,
      `removed here stops being held on every instance at the first call after the promote`,
      `(#2263). It may invoke only the operations shown (none: it may only receive). A tenant`,
      `switches one off per scope with \`revokeFromPeer\`. A call it makes for a person, with a`,
      `token this app verifies itself, runs as that person within the Delegations section`,
      `below, and is admitted only while this app is admitted here and switched on (#3161).`,
      ``,
      `| App | Declared by | May invoke | Holds |`,
      `| --- | --- | --- | --- |`,
      ...peers.map(
        (p) =>
          // D-89: a name-only entry invokes nothing and holds nothing; it only keeps the app's name here.
          p.operations.length === 0 && p.permissions.length === 0
            ? `| ${code(p.vertical)} | ${code(p.module)} | — none (name only) — | nothing |`
            : `| ${code(p.vertical)} | ${code(p.module)} | ${sorted(p.operations).map(code).join(', ') || '— none (receive only) —'} | ${sorted(p.permissions).map(code).join(', ')} |`,
      ),
      ``,
    );
    section += 1;
  }

  // §_. Offered contracts (app-contracts §6, step 5): which apps may call here is not named in
  // this artifact — a tenant decides it by binding an install that uses the contract to this one —
  // so what is reviewed is what ANY bound install may invoke and hold. Widening an offer lands
  // here, in the reviewed diff, like widening a peer.
  const offers = modules
    .flatMap((m) => {
      // D-89: each event member with the read key the release skips, from the module's own export.
      const readKey = new Map((m.manifest.events?.exports ?? []).map((e) => [e.type, e.readPermission]));
      return (m.manifest.offers ?? []).map((o) => ({
        module: m.manifest.id,
        ...o,
        receives: sorted(o.events ?? []).map((t) => `${code(t)} (without ${code(readKey.get(t) ?? '?')})`),
      }));
    })
    .sort((a, b) => a.contract.localeCompare(b.contract, 'en') || a.module.localeCompare(b.module, 'en'));
  // The column is shown once any offer names an event member, so adding the first one moves the table.
  const receives = offers.some((o) => o.receives.length > 0);
  // D-89 (row 14 step 3-3): likewise once any offer withholds a person's data, so marking the first
  // field personal moves the table, and unmarking one (a widening) shows in the diff.
  const withheld = offers.some((o) => (o.personal ?? []).length > 0);
  const withheldCell = (o: OfferLike) =>
    [...(o.personal ?? [])]
      .sort((a, b) => a.operation.localeCompare(b.operation, 'en'))
      .map((p) => `${code(p.operation).replaceAll('|', '\\|')}: ${sorted(p.fields).map(code).join(', ')}`)
      .join('; ') || '— none —';
  if (offers.length) {
    out.push(
      `## ${section}. Offered to bound installs — what an app using a contract may do here`,
      ``,
      `Each is a contract this app offers. Which app calls is not decided here: a tenant binds an`,
      `install of an app that USES the contract to an instance of this one, and that install, calling`,
      `as \`vertical:<slug>\`, then holds the permissions shown on that instance alone and may`,
      `invoke only the operations shown. Unbinding or retiring the caller withdraws both. A tenant`,
      `switches a bound app off per scope with \`revokeFromPeer\`, as it does a peer.`,
      // D-89 (row 14 step 3-2): an offer's keys are also what a person-use install may read with for
      // the person signed in to it, so the table is that reach too; said only where an offer holds keys.
      ...(offers.some((o) => o.permissions.length > 0)
        ? [
            // D-89 part C: such an install holds none of them as itself, and is admitted to no operation.
            `An install whose use of a contract acts **as the person** holds none of them as itself and`,
            `invokes nothing as itself: it acts here only for the person signed in to it, with the keys shown`,
            `and within what that person holds here. It writes with them only when one owner holds both apps,`,
            `or when this app takes its people from it. Where the delegations section names the contract, its`,
            `keys stand instead.`,
          ]
        : []),
      ...(receives
        ? [
            `**Receives** lists the exported events that are the contract's members: a bound install`,
            `receives them without holding the read key each export names, so each is a read granted here.`,
          ]
        : []),
      ...(withheld
        ? [
            `**Withheld** lists the output fields that are a person's data: a bound install whose use of the`,
            `contract does not receive personal data is answered without them.`,
          ]
        : []),
      ``,
      `| Contract | Declared by | May invoke | Holds |${receives ? ' Receives |' : ''}${withheld ? ' Withheld |' : ''}`,
      `| --- | --- | --- | --- |${receives ? ' --- |' : ''}${withheld ? ' --- |' : ''}`,
      ...offers.map(
        (o) =>
          `| ${code(o.contract)} | ${code(o.module)} | ${sorted(o.operations).map((op) => code(op).replaceAll('|', '\\|')).join(', ') || '— none —'} | ${sorted(o.permissions).map(code).join(', ') || '— none —'} |${
            receives ? ` ${o.receives.join(', ') || '— none —'} |` : ''
          }${withheld ? ` ${withheldCell(o)} |` : ''}`,
      ),
      ``,
    );
    section += 1;
  }

  // §_. Used contracts (D-89 Q3): whom this app acts as through each, and whether a person's data
  // reaches it. Acting as the person, or receiving personal data, is a widening, so it lands here.
  const uses = modules
    .flatMap((m) => (m.manifest.uses ?? []).map((u) => ({ module: m.manifest.id, ...u })))
    .sort((a, b) => a.contract.localeCompare(b.contract, 'en') || a.module.localeCompare(b.module, 'en'));
  if (uses.length) {
    out.push(
      `## ${section}. Used through a binding — as whom this app calls, and what it receives`,
      ``,
      `Each is a contract this app uses from the app a tenant binds it to, and what the use declares.`,
      `**As the app**: a call is made as \`vertical:<this app>\`, holding what the other app's offer opens.`,
      `**As the person**: a call is made for the person signed in here, within the offer's keys and what`,
      `that person holds there. **Personal data**: whether the fields the offer marks as a person's data`,
      `are to reach this app.`,
      ``,
      `| Contract | Declared by | Acts as | Personal data |`,
      `| --- | --- | --- | --- |`,
      ...uses.map(
        (u) =>
          `| ${code(u.contract)} | ${code(u.module)} | ${u.as === 'person' ? '**the person**' : 'the app'} | ${u.personalData ? '**received**' : 'withheld'} |`,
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
    .sort((a, b) => a.binding.localeCompare(b.binding, 'en') || a.operation.localeCompare(b.operation, 'en'));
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
    .flatMap((m) => (m.manifest.delegations ?? []).map((d) => ({ module: m.manifest.id, ...d, named: d.actor ?? d.contract ?? '' })))
    .sort((a, b) => a.named.localeCompare(b.named, 'en') || a.module.localeCompare(b.module, 'en'));
  if (delegations.length) {
    out.push(
      `## ${section}. Delegations — which apps may act for a person here`,
      ``,
      `Each is another app of the SAME tenant, calling as a person signed in to it, with a token`,
      `the team's auth-server exchanged for that person. The call runs as the person: the keys`,
      `shown are a ceiling over what the person already holds here, never a grant, so a key the`,
      `person lacks stays refused. \`mcp\` is the two-step exchange this app's MCP endpoint`,
      `takes; \`peer\` lets the app act for anyone signed in to it, on a peer call, with no step here.`,
      // #3360: said only where one is declared, so a vertical that lists keys keeps its artifact.
      ...(delegations.some((d) => d.permissions === 'own')
        ? [
            ``,
            `\`own\` is no ceiling at all: the actor may act with every key the person holds here, as the`,
            `person would. It reaches the MCP endpoint only, where a tool with no single leading key stays`,
            `refused to it, and the issuer refuses a \`peer\` exchange for it.`,
          ]
        : []),
      // D-89 (row 14): said only where one is declared, as `own` is.
      ...(delegations.some((d) => d.contract !== undefined)
        ? [
            ``,
            `A row naming a contract names no app: whichever install a tenant binds here for that`,
            `contract may act with its keys, on a peer call, and only while that binding stands.`,
          ]
        : []),
      ``,
      `| Actor | Declared by | May act with | Channels |`,
      `| --- | --- | --- | --- |`,
      ...delegations.map(
        (d) =>
          `| ${d.contract !== undefined ? `an install bound here for ${code(d.contract)}` : code(d.named)} | ${code(d.module)} | ${d.permissions === 'own' ? `the person's own keys (${code('own')})` : sorted(d.permissions).map(code).join(', ')} | ${sorted(d.channels ?? ['mcp']).map(code).join(', ')} |`,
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
    .sort((a, b) => a.provider.localeCompare(b.provider, 'en') || a.module.localeCompare(b.module, 'en'));
  if (landings.length) {
    out.push(
      `## ${section}. Provider connections — what each provider's connections may do here`,
      ``,
      `Every live connection of the provider in a tenant where this app is installed is`,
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
                  .sort(([a], [b]) => a.localeCompare(b, 'en'))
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
    .sort((a, b) => a.type.localeCompare(b.type, 'en'));
  if (exported.length) {
    out.push(
      `## ${section}. Exported events — what leaves this app`,
      ``,
      `Another app of the SAME tenant receives an event of these types only while its`,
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
    .sort((a, b) => a.from.localeCompare(b.from, 'en') || a.type.localeCompare(b.type, 'en'));
  if (imported.length) {
    out.push(
      `## ${section}. Imported events — what this app receives from others`,
      ``,
      `Delivered from the named app's one instance in the same tenant, never across`,
      `tenants. Declaring a type here is a request: the producer's own exports decide what`,
      `arrives, and its grant to this app decides whether anything does.`,
      ``,
      `| From | Event type | Version | Handled by |`,
      `| --- | --- | --- | --- |`,
      ...imported.map((i) => `| ${code(i.from)} | ${code(i.type)} | ${i.schemaVersion} | ${code(i.module)} |`),
      ``,
    );
    section += 1;
  }
  const used = modules
    .flatMap((m) => (m.manifest.events?.uses ?? []).map((u) => ({ module: m.manifest.id, ...u })))
    .sort((a, b) => a.use.localeCompare(b.use, 'en') || a.event.localeCompare(b.event, 'en'));
  if (used.length) {
    out.push(
      `## ${section}. Events through a use — what this app takes from the app a tenant binds`,
      ``,
      `Delivered from the install a tenant's admin bound this app to for the contract, never from`,
      `an app named here. The handler runs as this app, as its own consumers do: the offering app`,
      `holds no key here, and its kill switch still stops the delivery.`,
      ``,
      `| Contract | Event | Handled by |`,
      `| --- | --- | --- |`,
      ...used.map((u) => `| ${code(u.use)} | ${code(u.event)} | ${code(u.module)} |`),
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
    .sort((a, b) => a.entityType.localeCompare(b.entityType, 'en') || a.module.localeCompare(b.module, 'en'));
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

  // §_. Source reads (#4315): a provider whose items stay at the customer's server is read through a
  // link the platform signs for one item, minted by an operation after the key shown is checked on
  // the app's entity, and checked again for the minter when the platform redeems it. Absent when
  // nothing declares one, so a vertical without it is unchanged.
  const sourceReads = modules
    .flatMap((m) => (m.manifest.sourceReads ?? []).map((r) => ({ module: m.manifest.id, ...r })))
    .sort((a, b) => a.provider.localeCompare(b.provider, 'en') || a.module.localeCompare(b.module, 'en'));
  if (sourceReads.length) {
    out.push(
      `## ${section}. Source reads — who may open a file kept at its source`,
      ``,
      `An operation may mint a single-use proof, good for one minute, that the platform turns into a`,
      `link the customer's file server signed for ONE item, readable for at most five minutes. The`,
      `minter must hold the key shown on the app's entity of the type shown when the proof is minted,`,
      `and again when the platform redeems it. An agent, a connection or a background job cannot mint one.`,
      ``,
      `| Provider | Minter must hold | On entity type | Declared by |`,
      `| --- | --- | --- | --- |`,
      ...sourceReads.map((r) => `| ${code(r.provider)} | ${code(r.permission)} | ${code(r.entityType)} | ${code(r.module)} |`),
      ``,
    );
    section += 1;
  }

  // §_. Source uploads (#4315): a provider whose storage a person may upload a file to directly, through
  // links the platform judges for one key in the bound folder. A separate key from reading, so a new or
  // widened upload door is its own line in the reviewed diff. Absent when nothing declares one.
  const sourceWrites = modules
    .flatMap((m) => (m.manifest.sourceWrites ?? []).map((w) => ({ module: m.manifest.id, ...w })))
    .sort((a, b) => a.provider.localeCompare(b.provider, 'en') || a.module.localeCompare(b.module, 'en'));
  if (sourceWrites.length) {
    out.push(
      `## ${section}. Source uploads — who may upload a file straight to its source`,
      ``,
      `An operation may start an upload of one file into the connected folder, and each later step of it`,
      `(part links, resuming, completing) is a fresh single-use proof. The minter must hold the key shown on`,
      `the app's entity of the type shown at every step, and again when the platform redeems each proof;`,
      `only the minter continues an upload, and any holder of the key may abort it. The folder's own setting`,
      `must allow writing, which it does not by default. An agent, a connection or a background job cannot`,
      `start one. A type family never admits an active type; only an exact entry does.`,
      ``,
      `| Provider | Minter must hold | On entity type | Largest file | Types | Declared by |`,
      `| --- | --- | --- | --- | --- | --- |`,
      ...sourceWrites.map(
        (w) =>
          `| ${code(w.provider)} | ${code(w.permission)} | ${code(w.entityType)} | ${w.maxBytes} bytes | ${w.contentTypes ? w.contentTypes.map(code).join(', ') : 'any type that is not active'} | ${code(w.module)} |`,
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
    .sort((a, b) => a.name.localeCompare(b.name, 'en') || a.module.localeCompare(b.module, 'en'));
  // A bare manifest carries no operation map: its operations are UNKNOWN here, not absent — the
  // same reading the peer check takes (`opsKnown`). Named under the table, never folded into "none".
  const unknown = modules.filter((m) => m.operations === undefined).map((m) => m.manifest.id).sort();
  out.push(
    `## ${section}. Operations — which key each checks`,
    ``,
    `The check each registered operation DECLARES it opens with, and what it narrows to. A`,
    `proof walk lists this module's keys only; a composed module's key it reaches is declared by`,
    `the module. "Checked in code, not declared" is an operation whose handler makes its own check`,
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
