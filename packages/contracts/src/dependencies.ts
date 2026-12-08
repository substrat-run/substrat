import { z } from 'zod';
import { verticalSlug } from './ids.js';
import { capability } from './manifest.js';
import { PEOPLE_TTL_SECONDS, peopleDeclaration, type PeopleDeclaration } from './people.js';

/**
 * ONE DEPENDENCY between two apps (target §3, one-model §5.4), first slice: package.json
 * `substrat.dependencies`, one entry per app (or capability) this app depends on.
 *
 * The declarations it stands for keep working, and nothing reads the dependency in their place
 * yet. A push folds each entry into the declaration that runs today ({@link foldDependencies}), so
 * the router, the drain, the erasure fan-out and the install preflight read the same `calls`,
 * `people` and `requires` whichever spelling the app wrote:
 *
 * - `{ "app": "todo" }` is a peer call to `todo`, as `substrat.calls: ["todo"]` is;
 * - `{ "app": "todo", "people": { "ttlSeconds": 30 } }` also takes this app's people from `todo`,
 *   as `substrat.people: { "master": "todo", "ttlSeconds": 30 }` does (K-63);
 * - `{ "capability": "oidc-issuer" }` is `substrat.requires: ["oidc-issuer"]`.
 *
 * The deploy manifest carries the entries as written beside the fields they were folded into, so
 * the version records the one declaration. Contracts used per dependency (`docs/rfc/app-contracts.md`),
 * the serving side's `peers`, consumed events and `delegations` are not part of it yet: they are
 * declared where they are today.
 */
/**
 * One entry: exactly one of `app` and `capability`, and `people` only beside `app`. One strict
 * object rather than a union of two, so a refusal names the key that is wrong instead of saying
 * that neither branch matched.
 */
const dependencyEntry = z
  .object({
    /** The other app of the tenant, by registry slug. This app makes peer calls to it. */
    app: verticalSlug.optional(),
    /** This app takes its people from `app` (K-63), keeping the master's answer at most this long. */
    people: z.object({ ttlSeconds: peopleDeclaration.shape.ttlSeconds }).strict().optional(),
    /** A capability some installed app provides (`substrat.provides`), such as `oidc-issuer`. */
    capability: capability.optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if ((d.app === undefined) === (d.capability === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'a dependency names exactly one of `app` and `capability`' });
    } else if (d.people && d.app === undefined) {
      ctx.addIssue({ code: 'custom', path: ['people'], message: 'people come from an app: `people` goes beside `app`' });
    }
  })
  .transform((d): { app: string; people?: { ttlSeconds?: number } } | { capability: string } =>
    d.app !== undefined ? { app: d.app, ...(d.people ? { people: d.people } : {}) } : { capability: d.capability! },
  );

export const appDependencies = z
  .array(dependencyEntry)
  .max(32)
  .superRefine((deps, ctx) => {
    const seen = new Set<string>();
    let masters = 0;
    deps.forEach((d, i) => {
      const key = 'app' in d ? `app '${d.app}'` : `capability '${d.capability}'`;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [i], message: `${key} is named more than once: one dependency per app` });
      seen.add(key);
      if ('app' in d && d.people) masters++;
    });
    if (masters > 1) ctx.addIssue({ code: 'custom', message: 'more than one dependency takes this app\'s people: an app has one master (K-63)' });
  });
export type AppDependencies = z.infer<typeof appDependencies>;
export type AppDependency = AppDependencies[number];

/** The declarations a push sends today, as package.json spells them. */
export interface DependencyFoldInput {
  readonly dependencies?: unknown;
  readonly calls?: readonly unknown[];
  readonly people?: unknown;
  readonly requires?: readonly unknown[];
}

export interface DependencyFold {
  /** The entries as parsed, or undefined when none were declared. */
  readonly dependencies: AppDependencies | undefined;
  readonly calls: readonly unknown[] | undefined;
  readonly people: unknown;
  readonly requires: readonly unknown[] | undefined;
  /** Why the declaration cannot be carried, each naming the entry. Empty when it can. */
  readonly problems: readonly string[];
}

const sameTtl = (a: number | undefined, b: number | undefined) => (a ?? PEOPLE_TTL_SECONDS) === (b ?? PEOPLE_TTL_SECONDS);

/**
 * `dependencies` folded into the declarations that run today: each app named joins `calls`, the
 * one that takes the app's people becomes `people`, and each capability joins `requires`, after
 * whatever the app declares there already. An explicit `people` naming another master, or the
 * same master with another time, is a problem rather than a choice between them. With no
 * dependencies the input comes back as it was, so an app that writes none pushes what it did.
 */
export function foldDependencies(input: DependencyFoldInput): DependencyFold {
  const unchanged = { calls: input.calls, people: input.people, requires: input.requires };
  if (input.dependencies === undefined) return { dependencies: undefined, ...unchanged, problems: [] };
  const parsed = appDependencies.safeParse(input.dependencies);
  if (!parsed.success) {
    return {
      dependencies: undefined,
      ...unchanged,
      problems: parsed.error.issues.map((i) => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`),
    };
  }
  const calls = [...(input.calls ?? [])];
  const requires = [...(input.requires ?? [])];
  let people = input.people;
  const problems: string[] = [];
  for (const d of parsed.data) {
    if ('capability' in d) {
      if (!requires.includes(d.capability)) requires.push(d.capability);
      continue;
    }
    if (!calls.includes(d.app)) calls.push(d.app);
    if (!d.people) continue;
    const folded: PeopleDeclaration = { master: d.app, ...(d.people.ttlSeconds !== undefined ? { ttlSeconds: d.people.ttlSeconds } : {}) };
    if (people === undefined) {
      people = folded;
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
  const hasApp = parsed.data.some((d) => 'app' in d);
  const hasCapability = parsed.data.some((d) => 'capability' in d);
  return {
    dependencies: parsed.data,
    calls: hasApp || input.calls !== undefined ? calls : undefined,
    people,
    requires: hasCapability || input.requires !== undefined ? requires : undefined,
    problems,
  };
}

/**
 * A pushed manifest's `dependencies` against the fields a push folds them into, so a stored
 * dependency never names an app, a master or a capability the enforced declarations do not: what
 * runs is `calls`, `people` and `requires`, and the dependency is a record of the same thing.
 * Both push routes call it beside the parse, as they call {@link pushedConnectorProblems}.
 */
export function pushedDependencyProblems(manifest: {
  dependencies?: AppDependencies | undefined;
  calls?: readonly string[] | undefined;
  people?: PeopleDeclaration | undefined;
  requires?: readonly string[] | undefined;
}): string[] {
  const problems: string[] = [];
  for (const d of manifest.dependencies ?? []) {
    if ('capability' in d) {
      if (!(manifest.requires ?? []).includes(d.capability)) problems.push(`capability '${d.capability}' is not in requires`);
      continue;
    }
    if (!(manifest.calls ?? []).includes(d.app)) problems.push(`app '${d.app}' is not in calls`);
    if (d.people && (manifest.people?.master !== d.app || !sameTtl(manifest.people.ttlSeconds, d.people.ttlSeconds))) {
      problems.push(`app '${d.app}' takes this app's people, and people says otherwise`);
    }
  }
  return problems;
}
