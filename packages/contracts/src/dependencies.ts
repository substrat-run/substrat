import { z } from 'zod';
import { PLATFORM_PROTOCOL_CONTRACTS, canonicalContractName, parseContractName } from './app-contracts.js';
import { channelsOf, type DelegationChannel } from './delegations.js';
import { verticalSlug } from './ids.js';
import { PEOPLE_TTL_SECONDS, peopleDeclaration, type PeopleDeclaration } from './people.js';

/**
 * ONE DEPENDENCY between two apps (target §3, one-model §5.4), first slice: package.json
 * `substrat.dependencies`, one entry per other app this app depends on.
 *
 * The declarations it stands for keep working. A push folds each entry into the declaration that
 * runs today ({@link foldDependencies}), and every reader of a version's dependencies takes the
 * one reader, `appDependenciesOf` (deploy.ts), which folds the same way, so the router, the drain,
 * the erasure fan-out and the install preflight read the same `calls` and `people` whichever
 * spelling the app wrote:
 *
 * - `{ "app": "todo" }` is a peer call to `todo`, as `substrat.calls: ["todo"]` is;
 * - `{ "app": "todo", "people": { "ttlSeconds": 30 } }` also takes this app's people from `todo`,
 *   as `substrat.people: { "master": "todo", "ttlSeconds": 30 }` does (K-63);
 * - `{ "app": "todo", "uses": ["@todo/lists@1"] }` also says which of the contracts this app's model
 *   uses it uses with `todo` (D-89 Q2). The contracts are what name the operations, and the model says
 *   how each is used, so the entry repeats neither. It is a record a reviewer reads, held to the model
 *   at push ({@link dependencyUseProblems}): it folds into no field and admits nothing. What admits a
 *   call is the tenant's binding of the use, as it is for a use no entry names.
 *
 * An entry is per PAIR of apps. Exported events, `provides` and `requires` name no other app, so
 * they have no entry here: they are the offers and uses of `docs/rfc/app-contracts.md`. The serving
 * side's `peers`, consumed events and `delegations` are not part of it yet either.
 */
/** The most apps one version may call (`calls` on the deploy manifest), legacy and folded alike. */
export const PEER_CALLS_MAX = 32;

/** The most contracts one entry names. */
export const DEPENDENCY_USES_MAX = 64;

const appDependency = z
  .object({
    /** The other app of the tenant, by registry slug. This app makes peer calls to it. */
    app: verticalSlug,
    /** This app takes its people from `app` (K-63), keeping the master's answer at most this long. */
    people: z.object({ ttlSeconds: peopleDeclaration.shape.ttlSeconds }).strict().optional(),
    /** The contracts this app uses with `app`, each one its model uses. Absent says nothing about them. */
    uses: z.array(canonicalContractName).min(1).max(DEPENDENCY_USES_MAX).optional(),
  })
  .strict();

export const appDependencies = z
  .array(appDependency)
  .max(PEER_CALLS_MAX)
  .superRefine((deps, ctx) => {
    const seen = new Set<string>();
    deps.forEach((d, i) => {
      if (seen.has(d.app)) ctx.addIssue({ code: 'custom', path: [i], message: `app '${d.app}' is named more than once: one dependency per app` });
      seen.add(d.app);
    });
    if (deps.filter((d) => d.people).length > 1) {
      ctx.addIssue({ code: 'custom', message: "more than one dependency takes this app's people: an app has one master (K-63)" });
    }
    // A use is bound to one install (app-contracts §6), so it belongs to one app.
    const usedWith = new Map<string, string>();
    deps.forEach((d, i) =>
      d.uses?.forEach((contract, j) => {
        const first = usedWith.get(contract);
        if (first === undefined) usedWith.set(contract, d.app);
        else ctx.addIssue({ code: 'custom', path: [i, 'uses', j], message: `contract ${contract} is named twice, for '${first}' and '${d.app}': a use is bound to one app` });
      }),
    );
  });
export type AppDependencies = z.infer<typeof appDependencies>;
export type AppDependency = AppDependencies[number];

/** The declarations a push sends today, as package.json spells them: raw JSON, so unchecked. */
export interface DependencyFoldInput {
  readonly dependencies?: unknown;
  readonly calls?: unknown;
  readonly people?: unknown;
}

export interface DependencyFold {
  /** The entries as parsed, or undefined when none were declared. */
  readonly dependencies: AppDependencies | undefined;
  readonly calls: unknown;
  readonly people: unknown;
  /** Why the declaration cannot be carried, each naming the entry. Empty when it can. */
  readonly problems: readonly string[];
}

const sameTtl = (a: number | undefined, b: number | undefined) => (a ?? PEOPLE_TTL_SECONDS) === (b ?? PEOPLE_TTL_SECONDS);

/**
 * `dependencies` folded into the declarations that run today: each app named joins `calls`, after
 * whatever the app declares there already, and the one that takes the app's people becomes
 * `people`. An explicit `people` naming another master, or the same master with another time, is a
 * problem rather than a choice between them. With no dependencies the input comes back as it was,
 * so an app that writes none pushes what it did.
 *
 * The `calls` it folds into is checked first, since package.json is raw JSON: a string spread
 * into a list is its characters, each a valid slug, which would allow apps the app never named.
 * The combined list is held to {@link PEER_CALLS_MAX} here, so a push refuses before upload what
 * the manifest's parse would refuse only in the hosted build.
 */
export function foldDependencies(input: DependencyFoldInput): DependencyFold {
  if (input.dependencies === undefined) return { dependencies: undefined, calls: input.calls, people: input.people, problems: [] };
  const parsed = appDependencies.safeParse(input.dependencies);
  if (!parsed.success) {
    return {
      dependencies: undefined,
      calls: input.calls,
      people: input.people,
      problems: parsed.error.issues.map((i) => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`),
    };
  }
  const declaredCalls = z.array(verticalSlug).optional().safeParse(input.calls);
  if (!declaredCalls.success) {
    return {
      dependencies: undefined,
      calls: input.calls,
      people: input.people,
      problems: declaredCalls.error.issues.map((i) => `substrat.calls${i.path.length ? `.${i.path.join('.')}` : ''}: ${i.message}`),
    };
  }
  const calls = [...(declaredCalls.data ?? [])];
  let people = input.people;
  const problems: string[] = [];
  for (const d of parsed.data) {
    if (!calls.includes(d.app)) calls.push(d.app);
    if (!d.people) continue;
    if (people === undefined) {
      people = { master: d.app, ...(d.people.ttlSeconds !== undefined ? { ttlSeconds: d.people.ttlSeconds } : {}) } satisfies PeopleDeclaration;
      continue;
    }
    const explicit = peopleDeclaration.safeParse(people);
    if (!explicit.success || explicit.data.master !== d.app || !sameTtl(explicit.data.ttlSeconds, d.people.ttlSeconds)) {
      problems.push(
        `the dependency on '${d.app}' takes this app's people from it, and \`substrat.people\` says otherwise: ` +
          `declare it in one place, or make the two agree`,
      );
    }
  }
  if (calls.length > PEER_CALLS_MAX) {
    problems.push(`\`substrat.calls\` and the dependencies name ${calls.length} apps together, more than the ${PEER_CALLS_MAX} a version may call`);
  }
  return {
    dependencies: parsed.data,
    calls: parsed.data.length > 0 || input.calls !== undefined ? calls : undefined,
    people,
    problems,
  };
}

/** The contracts an app's model uses, as far as a dependency entry is judged by them. */
export interface ModelUses {
  readonly uses?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Each contract a dependency entry names that the app's model does not use. The model is where a use
 * is declared, with its operations and how they are called, so an entry naming another contract would
 * show a reviewer a use the app does not have. The CLI asks before upload, and both push routes do
 * through {@link pushedDependencyProblems}.
 */
export function dependencyUseProblems(dependencies: AppDependencies | undefined, model: ModelUses | undefined): string[] {
  return (dependencies ?? []).flatMap((d) =>
    (d.uses ?? [])
      .filter((contract) => !Object.hasOwn(model?.uses ?? {}, contract))
      .map((contract) => `app '${d.app}' names ${contract}, which this app's model does not use: declare it in \`uses\` in spec/model.ts, or drop it here`),
  );
}

/**
 * A pushed manifest's `dependencies` against the fields a push folds them into, so a stored
 * dependency never names an app or a master the enforced declarations do not: what runs is
 * `calls` and `people`, and the dependency is a record of the same thing. The contracts an entry
 * names are held to the model pushed with it. Both push routes call it
 * beside the parse, as they call `pushedConnectorProblems`.
 */
export function pushedDependencyProblems(manifest: {
  dependencies?: AppDependencies | undefined;
  calls?: readonly string[] | undefined;
  people?: PeopleDeclaration | undefined;
  model?: ModelUses | undefined;
}): string[] {
  const problems = dependencyUseProblems(manifest.dependencies, manifest.model);
  for (const d of manifest.dependencies ?? []) {
    if (!(manifest.calls ?? []).includes(d.app)) problems.push(`app '${d.app}' is not in calls`);
    if (d.people && (manifest.people?.master !== d.app || !sameTtl(manifest.people.ttlSeconds, d.people.ttlSeconds))) {
      problems.push(`app '${d.app}' takes this app's people, and people says otherwise`);
    }
  }
  return problems;
}

/** What a stored manifest says of the spellings the one dependency replaces (D-89, Q5). */
export interface OldSpellingInput {
  readonly dependencies?: AppDependencies | undefined;
  readonly calls?: readonly string[] | undefined;
  readonly people?: PeopleDeclaration | undefined;
  readonly registry?:
    | {
        readonly imports?: readonly { readonly from: string; readonly type: string }[] | undefined;
        readonly delegations?:
          | readonly { readonly actor?: string | undefined; readonly contract?: string | undefined; readonly channels?: readonly DelegationChannel[] | undefined }[]
          | undefined;
      }
    | undefined;
  /** Each module's `peers`, by app (`deployModuleDeclaration.peerApps`); a module without the field is from an older CLI. */
  readonly modules?: readonly { readonly peerApps?: readonly string[] | undefined }[] | undefined;
  /** The capabilities that run, with the platform protocol contracts folded in. */
  readonly provides?: readonly string[] | undefined;
  readonly requires?: readonly string[] | undefined;
  /** `substrat.offers`/`substrat.uses` as written; absent beside a protocol capability: an older CLI. */
  readonly platformContracts?: { readonly offers?: readonly string[] | undefined; readonly uses?: readonly string[] | undefined } | undefined;
}

/** One spelling a version still writes. `detail` names what it carries, so a reader can find it. */
export interface OldSpelling {
  readonly spelling: 'calls' | 'people' | 'imports' | 'delegations' | 'peers' | 'capabilities';
  readonly detail: string;
}

/**
 * The spellings a push is refused for while `refuseOldSpellings` is on (D-89, Q5). `peers` and the protocol
 * `capabilities` are read and named, never refused here: the serving side's `peers` stay a module's until
 * its offers stand for them, and when either is refused is not this reading's to decide.
 */
export const OLD_SPELLINGS_REFUSED: readonly OldSpelling['spelling'][] = ['calls', 'people', 'imports', 'delegations'];

/**
 * What {@link oldSpellingsOf} does not read, so an empty answer is never taken for all of D-89. Nothing,
 * since the push records each module's `peers` and the platform contracts as written: a version a CLI
 * pushed before that is named per version instead ({@link oldSpellingsUnreadOf}).
 */
export const OLD_SPELLINGS_NOT_COVERED: readonly string[] = [];

/** The protocol capability each platform contract folds into: `oidc-issuer` for `@substrat/oidc-issuer@1`. */
function protocolCapabilityOf(contract: string): string | undefined {
  const name = parseContractName(contract)?.canonical;
  return name ? PLATFORM_PROTOCOL_CONTRACTS[name]?.capability : undefined;
}

const PROTOCOL_CAPABILITIES: ReadonlySet<string> = new Set(Object.values(PLATFORM_PROTOCOL_CONTRACTS).map((p) => p.capability));

/** The protocol capabilities `capabilities` holds that `contracts`, as written, do not stand for. */
function protocolCapabilitiesWrittenOld(capabilities: readonly string[] | undefined, contracts: readonly string[] | undefined): string[] {
  const covered = new Set((contracts ?? []).flatMap((c) => protocolCapabilityOf(c) ?? []));
  return [...new Set((capabilities ?? []).filter((c) => PROTOCOL_CAPABILITIES.has(c) && !covered.has(c)))];
}

/**
 * Which of the spellings {@link oldSpellingsOf} reads a stored manifest cannot answer for, because the CLI
 * that pushed it did not record them: `peers` when a module carries no `peerApps` field (or no module list was
 * sent), `capabilities` when a protocol capability runs and the contracts as written were not sent. Empty
 * for a version a current CLI pushed.
 */
export function oldSpellingsUnreadOf(manifest: OldSpellingInput): ('peers' | 'capabilities')[] {
  const unread: ('peers' | 'capabilities')[] = [];
  if (!manifest.modules || manifest.modules.some((m) => m.peerApps === undefined)) unread.push('peers');
  const protocol = [...(manifest.provides ?? []), ...(manifest.requires ?? [])].some((c) => PROTOCOL_CAPABILITIES.has(c));
  if (protocol && !manifest.platformContracts) unread.push('capabilities');
  return unread;
}

/** How many imports a detail names before it counts the rest. */
const OLD_SPELLING_NAMED = 5;

/**
 * Which of `substrat.calls`, `substrat.people`, an import that names its sender (`consumes[].from`) and a
 * delegation that names an app (`delegations[].actor`) a stored manifest still writes: a call no dependency
 * entry names, a people declaration none carries, each import and each such delegation on the `peer` channel.
 * One on `mcp` alone (what absent channels mean) is no old spelling: a contract is refused on that channel, so
 * the app's name is the only way to write it. It reads what a push
 * records, never package.json, so a version pushed before the dependency existed, or by a client that folds
 * nothing, answers the same way. {@link OLD_SPELLINGS_NOT_COVERED} says what it cannot read. The old
 * spellings keep working: this names them and refuses nothing (D-89, Q5).
 */
export function oldSpellingsOf(manifest: OldSpellingInput): OldSpelling[] {
  const entries = manifest.dependencies ?? [];
  const found: OldSpelling[] = [];
  const bare = (manifest.calls ?? []).filter((app) => !entries.some((d) => d.app === app));
  if (bare.length > 0) found.push({ spelling: 'calls', detail: bare.map((a) => `'${a}'`).join(', ') });
  const people = manifest.people;
  if (people && !entries.some((d) => d.app === people.master && d.people)) found.push({ spelling: 'people', detail: `'${people.master}'` });
  const imports = manifest.registry?.imports ?? [];
  if (imports.length > 0) {
    const named = imports.slice(0, OLD_SPELLING_NAMED).map((i) => `'${i.type}' from '${i.from}'`).join(', ');
    found.push({ spelling: 'imports', detail: imports.length > OLD_SPELLING_NAMED ? `${named} and ${imports.length - OLD_SPELLING_NAMED} more` : named });
  }
  const actors = [...new Set((manifest.registry?.delegations ?? []).flatMap((d) => (d.actor && channelsOf(d).includes('peer') ? [d.actor] : [])))];
  if (actors.length > 0) found.push({ spelling: 'delegations', detail: actors.map((a) => `'${a}'`).join(', ') });
  const peers = [...new Set((manifest.modules ?? []).flatMap((m) => m.peerApps ?? []))];
  if (peers.length > 0) found.push({ spelling: 'peers', detail: peers.map((a) => `'${a}'`).join(', ') });
  if (manifest.platformContracts) {
    const old = [
      ...protocolCapabilitiesWrittenOld(manifest.provides, manifest.platformContracts.offers).map((c) => `'${c}' in provides`),
      ...protocolCapabilitiesWrittenOld(manifest.requires, manifest.platformContracts.uses).map((c) => `'${c}' in requires`),
    ];
    if (old.length > 0) found.push({ spelling: 'capabilities', detail: old.join(', ') });
  }
  return found;
}

/**
 * A people master `calls` does not name. A dependency entry on it would also make this app call it, which
 * `substrat.people` alone does not, so no `dependencies` stands for the pair without adding a call. The CLI
 * refuses the pair at push (`substrat.people` takes its people from a master `substrat.calls` does not name:
 * asking it is a peer call); a manifest stored before that refusal can still hold one.
 */
export function peopleOutsideCalls(manifest: Pick<OldSpellingInput, 'dependencies' | 'calls' | 'people'>): string | undefined {
  const master = manifest.people?.master;
  if (!master) return undefined;
  const named = (manifest.calls ?? []).includes(master) || (manifest.dependencies ?? []).some((d) => d.app === master);
  return named ? undefined : master;
}

/**
 * The words for a people master `calls` does not name, shared by the control plane's warning and the CLI's, so the two say
 * one thing: no dependency means the same, since an entry on the master would also call it.
 */
export function peopleOutsideCallsText(master: string): string {
  return (
    `\`substrat.people\` takes this app's people from '${master}', which \`substrat.calls\` does not name, so the CLI refuses this pair at push. ` +
    `A replacement leaves '${master}' out, since an entry on it would also call it, which \`substrat.people\` alone does not: ` +
    `to push again, add {"app":"${master}","people":{}} to \`substrat.dependencies\`, with the \`ttlSeconds\` \`substrat.people\` sets, if any, and drop \`substrat.people\`.`
  );
}

/**
 * The `substrat.dependencies` that stands for a manifest's `calls` and `people`, meaning exactly what they
 * do: the entries it wrote, and one for each call, taking the people where the master is one. A people
 * master no call names ({@link peopleOutsideCalls}) gets no entry, since an entry would add a call. Pasting
 * it and dropping the two fields pushes the same thing, which {@link foldDependencies} folds back.
 */
export function replacementDependenciesOf(manifest: Pick<OldSpellingInput, 'dependencies' | 'calls' | 'people'>): AppDependencies {
  // In `calls` order, as the fold gives it, each entry as the app wrote it; an entry no call names comes last.
  const written = new Map((manifest.dependencies ?? []).map((d) => [d.app, { ...d }] as const));
  const entries: AppDependency[] = [];
  for (const app of manifest.calls ?? []) entries.push(written.get(app) ?? { app });
  for (const [app, d] of written) if (!entries.some((e) => e.app === app)) entries.push(d);
  const people = manifest.people;
  if (people && peopleOutsideCalls(manifest) === undefined) {
    const entry = entries.find((d) => d.app === people.master)!;
    if (!entry.people) entry.people = people.ttlSeconds !== undefined ? { ttlSeconds: people.ttlSeconds } : {};
  }
  return entries;
}
