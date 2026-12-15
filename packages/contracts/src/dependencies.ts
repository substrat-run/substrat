import { z } from 'zod';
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
 *   as `substrat.people: { "master": "todo", "ttlSeconds": 30 }` does (K-63).
 *
 * An entry is per PAIR of apps. Exported events, `provides` and `requires` name no other app, so
 * they have no entry here: they are the offers and uses of `docs/rfc/app-contracts.md`. The serving
 * side's `peers`, consumed events and `delegations` are not part of it yet either.
 */
/** The most apps one version may call (`calls` on the deploy manifest), legacy and folded alike. */
export const PEER_CALLS_MAX = 32;

const appDependency = z
  .object({
    /** The other app of the tenant, by registry slug. This app makes peer calls to it. */
    app: verticalSlug,
    /** This app takes its people from `app` (K-63), keeping the master's answer at most this long. */
    people: z.object({ ttlSeconds: peopleDeclaration.shape.ttlSeconds }).strict().optional(),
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

/**
 * A pushed manifest's `dependencies` against the fields a push folds them into, so a stored
 * dependency never names an app or a master the enforced declarations do not: what runs is
 * `calls` and `people`, and the dependency is a record of the same thing. Both push routes call it
 * beside the parse, as they call `pushedConnectorProblems`.
 */
export function pushedDependencyProblems(manifest: {
  dependencies?: AppDependencies | undefined;
  calls?: readonly string[] | undefined;
  people?: PeopleDeclaration | undefined;
}): string[] {
  const problems: string[] = [];
  for (const d of manifest.dependencies ?? []) {
    if (!(manifest.calls ?? []).includes(d.app)) problems.push(`app '${d.app}' is not in calls`);
    if (d.people && (manifest.people?.master !== d.app || !sameTtl(manifest.people.ttlSeconds, d.people.ttlSeconds))) {
      problems.push(`app '${d.app}' takes this app's people, and people says otherwise`);
    }
  }
  return problems;
}
