/**
 * Who may publish a version of an app that was made in the builder.
 *
 * An owner or admin of the team publishes an app's first version, and every version whose permissions or
 * data differ from what runs. Everything else goes out directly, for anyone who may publish. The admin's
 * own call is the approval: one call, one version, judged at that moment, and nothing is stored that a
 * later call could use.
 *
 * The questions are asked in this order, and each only when the one before it leaves something open:
 *
 * 1. What differs ({@link publishNeeds}). Nothing: no further question.
 * 2. Who is calling. An owner or admin of the team, or a person of the platform's staff, publishes.
 * 3. Whether the app was made in the builder. An app that was not keeps its own rules.
 *
 * A question that gets no answer publishes nothing. The callers in `api.ts` ask this only for the teams
 * {@link teamsNamed} selects, so without one nothing here is asked and nothing is read.
 */
import {
  principalId as principalIdSchema,
  tenantId as tenantIdSchema,
  z,
  type PlatformActorId,
  type ProjectRepositoryStatus,
  type PublishApproval,
  type PublishApprovalKind,
  type TenantId,
} from '@substrat-run/contracts';

export type TeamSelection =
  | { state: 'none' }
  | { state: 'selected'; teams: ReadonlySet<string> }
  | { state: 'refused'; reason: string };

/** Unset or blank selects no team; anything but a list of exact team ids is refused, which also selects none. */
export function teamsNamed(setting: unknown): TeamSelection {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const teams = typeof setting === 'string' ? setting.split(',').map((team) => team.trim()) : [];
  if (teams.length === 0 || teams.some((team) => !tenantIdSchema.safeParse(team).success)) {
    return { state: 'refused', reason: 'expected exact team ids, comma-separated' };
  }
  return { state: 'selected', teams: new Set(teams) };
}

/** One version as the comparison reads it. */
export interface PublishSide {
  id: string;
  permissionDigest: string;
  migrationDigest: string;
  /** The stored deploy manifest, or null for a version that has none. */
  manifestJson: string | null;
}

const bound = z.array(z.object({ binding: z.string() }).passthrough()).nullish();
/** The declarations the two digests do not cover, read loosely: a manifest stored by any release is comparable. */
const declaredSchema = z.object({
  ownerGrants: z.array(z.string()).nullish(),
  modules: z.array(z.object({ id: z.string(), ownerGrants: z.array(z.string()).nullish() }).passthrough()).nullish(),
  tenantStores: bound,
  blobStores: bound,
  scopeStores: bound,
  bindings: z.array(z.object({ type: z.string(), name: z.string(), id: z.string().nullish() }).passthrough()).nullish(),
  schedules: z.array(z.object({ moduleId: z.string(), operation: z.string(), permissions: z.array(z.string()).nullish() }).passthrough()).nullish(),
  build: z.object({ projectId: z.string() }).passthrough().nullish(),
});

/** The bindings that name a store of the app's own. Its Durable Object classes are in the migration digest. */
const STORE_BINDINGS: ReadonlySet<string> = new Set(['d1', 'kv_namespace', 'r2_bucket']);

/** A value as text, with object keys and list members in one order: neither order says anything here. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).sort().join(',')}}`;
  }
  return JSON.stringify(value);
}

interface Declared {
  /** What an install gives its owner, and what each schedule runs with. */
  permissions: string;
  /** Where the app keeps data. */
  data: string;
  /** The builder project a version was built from; null for one built elsewhere. */
  project: string | null;
}

function declaredIn(manifestJson: string | null): Declared | null {
  let raw: unknown;
  try {
    raw = manifestJson === null ? null : JSON.parse(manifestJson);
  } catch {
    return null;
  }
  const parsed = declaredSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  /** What the app's own principal holds for each scheduled operation; one that holds nothing says nothing. */
  const scheduled = new Map<string, Set<string>>();
  for (const s of m.schedules ?? []) {
    const at = `${s.moduleId} ${s.operation}`;
    for (const key of s.permissions ?? []) scheduled.set(at, (scheduled.get(at) ?? new Set()).add(key));
  }
  return {
    permissions: canonical({
      app: m.ownerGrants ?? [],
      modules: (m.modules ?? []).filter((mod) => mod.ownerGrants?.length).map((mod) => ({ id: mod.id, grants: mod.ownerGrants })),
      schedules: [...scheduled].map(([operation, keys]) => ({ operation, keys: [...keys] })),
    }),
    data: canonical({
      tenant: m.tenantStores ?? [], blob: m.blobStores ?? [], scope: m.scopeStores ?? [],
      bound: (m.bindings ?? []).filter((b) => STORE_BINDINGS.has(b.type)).map(({ type, name, id }) => ({ type, name, id: id ?? undefined })),
    }),
    project: m.build?.projectId ?? null,
  };
}

const KINDS: readonly PublishApprovalKind[] = ['first', 'permissions', 'data', 'source', 'unknown'];

/**
 * Why moving from what runs to `incoming` needs an approval; empty when it needs none. `runs` is every
 * version that is published or served now, with null for one that could not be read, and is empty for a
 * first publication. Going back to an older version is the same comparison.
 *
 * A further reason is one more comparison here and one more {@link PublishApprovalKind}.
 */
export function publishNeeds(runs: readonly (PublishSide | null)[], incoming: PublishSide | null): PublishApprovalKind[] {
  if (!incoming) return ['unknown'];
  if (runs.length === 0) return ['first'];
  const found = new Set<PublishApprovalKind>();
  const next = declaredIn(incoming.manifestJson);
  for (const run of runs) {
    if (!run) {
      found.add('unknown');
      continue;
    }
    if (run.id === incoming.id) continue;
    if (run.permissionDigest !== incoming.permissionDigest) found.add('permissions');
    if (run.migrationDigest !== incoming.migrationDigest) found.add('data');
    const now = declaredIn(run.manifestJson);
    if (!now || !next) {
      found.add('unknown');
      continue;
    }
    if (now.permissions !== next.permissions) found.add('permissions');
    if (now.data !== next.data) found.add('data');
    if (now.project && next.project && now.project !== next.project) found.add('source');
  }
  return KINDS.filter((kind) => found.has(kind));
}

/** The builder projects these versions were built from. */
export function projectsOf(sides: readonly (PublishSide | null)[]): string[] {
  return [...new Set(sides.flatMap((side) => declaredIn(side?.manifestJson ?? null)?.project ?? []))];
}

/**
 * Whether an app was made in the builder, from the builder's own record of its project. `versions` are the
 * projects its published and incoming versions were built from: one that is not the project held now was
 * removed or replaced, and what it was cannot be read any more, so it counts as made there. Undefined when
 * the builder does not say, or when it holds no project and a version could not be read (`unread`): the
 * project it was built from is then not known.
 */
export function madeInBuilder(status: ProjectRepositoryStatus, versions: readonly string[], unread: boolean): boolean | undefined {
  if (status.madeInBuilder) return true;
  if (status.state === 'none') return versions.length > 0 ? true : unread ? undefined : false;
  if (versions.some((project) => project !== status.projectId)) return true;
  return status.state === 'github' ? false : status.madeInBuilder;
}

/** A person as the verified credential names them: by their platform sign-in, or as a principal of the team. */
export type PublishPerson = { subject: string } | { principal: string };

/** The dashboard's answer: whether this person is an owner or admin of the team now, and as which principal. */
export interface MayApprove {
  allowed: boolean;
  principal?: string;
}
const mayApproveAnswer = z.union([
  z.object({ allowed: z.literal(true), principal: principalIdSchema }),
  z.object({ allowed: z.literal(false) }),
]);

/** A publish refused for want of an approval, or because a question about it got no answer. Nothing was changed. */
export class PublishApprovalRefused extends Error {
  constructor(
    readonly code: 'forbidden' | 'unavailable',
    readonly needed: readonly PublishApprovalKind[],
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'PublishApprovalRefused';
  }
}

const WORDS: Record<PublishApprovalKind, string> = {
  first: 'it is the first version of the app to be published',
  permissions: 'it changes the app’s permissions',
  data: 'it changes what data the app stores',
  source: 'it was built from another project than the published version',
  unknown: 'it could not be compared with what runs now',
};

export interface PublishQuestion {
  team: TenantId;
  needed: readonly PublishApprovalKind[];
  /** The team's own apps this publish touches. */
  apps: readonly string[];
  /** The builder projects the versions compared were built from. */
  projects: readonly string[];
}

export interface PublishAnswers {
  /** The person the credential names; null for a key, a token or a build, and for staff acting as a member. */
  person: PublishPerson | null;
  /**
   * The person of the platform's staff who is signed in, or null. They publish without a team admin, and
   * the record names them. This is the only place that says so: without it, staff are asked as anyone is.
   */
  staff: () => Promise<PlatformActorId | null>;
  mayApprove?: ((team: string, person: PublishPerson) => Promise<unknown>) | undefined;
  repository?: ((team: string, app: string) => Promise<ProjectRepositoryStatus>) | undefined;
  /** How long one question may take. */
  timeoutMs: number;
}

/** What `ask` answers within `ms`; a throw when it does not. */
async function answered<T>(ask: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ask(),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Who approved this publish, or undefined when it needs nobody. Throws {@link PublishApprovalRefused} when
 * an owner or admin has to make it, and when a question it depends on got no answer.
 */
export async function approvalFor(q: PublishQuestion, a: PublishAnswers): Promise<PublishApproval | undefined> {
  if (q.needed.length === 0) return undefined;
  const staff = await a.staff();
  if (staff) return { needed: q.needed, by: { staff }, team: q.team };

  /** Set when the question about the person got no answer, which is not the answer no. */
  let noAnswer: { cause: unknown } | undefined;
  const { person } = a;
  if (person) {
    try {
      if (!a.mayApprove) throw new Error('nothing here answers who may approve');
      const ask = a.mayApprove;
      const answer = mayApproveAnswer.parse(await answered(() => ask(q.team, person), a.timeoutMs));
      if (answer.allowed) return { needed: q.needed, by: { principal: answer.principal }, team: q.team };
    } catch (cause) {
      noAnswer = { cause };
    }
  }

  // Not an owner or admin, as far as is known. That matters only for an app made in the builder.
  let made = false;
  try {
    for (const app of q.apps) {
      if (!a.repository) throw new Error('nothing here answers where an app was made');
      const ask = a.repository;
      const answer = madeInBuilder(await answered(() => ask(q.team, app), a.timeoutMs), q.projects, q.needed.includes('unknown'));
      if (answer === undefined) throw new Error(`the builder does not say where '${app}' was made`);
      made ||= answer;
    }
  } catch (cause) {
    throw new PublishApprovalRefused('unavailable', q.needed,
      'nothing was published: the platform could not tell whether this version needs an owner or admin of the team. Try again, or ask an owner or admin to publish it',
      { cause });
  }
  if (!made) return undefined;
  if (noAnswer) {
    throw new PublishApprovalRefused('unavailable', q.needed,
      'nothing was published: the platform could not check whether you are an owner or admin of the team. Try again', noAnswer);
  }
  throw new PublishApprovalRefused('forbidden', q.needed,
    `nothing was published: an owner or admin of the team has to publish this version, because ${q.needed.map((kind) => WORDS[kind]).join(', and ')}`);
}
