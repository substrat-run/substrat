/**
 * `GET /facet-usage` (contracts' `facet-usage.ts`): which form each app's versions in use declare for their
 * scopes and their delivery broker, and how many scopes stand on each. Reads the directory and nothing else.
 *
 * Bounded per page: at most `limit` rows listed (apps, then scopes, each by its primary key), and single-row
 * reads in batches until {@link LOOKUPS_PER_PAGE}, where the page ends early. Never a list of one app's scopes:
 * `scopes` has no index by app, on purpose (kernel `script-holds.ts`), so each such list reads the whole table.
 */
import {
  errorCodeOf, SUPERVISED_SCOPE_CLASS, z,
  type FacetFormFrom, type FacetUsageApp, type FacetUsagePage, type FacetUsageQuery, type FacetUsageVersion,
  type PlatformActorId, type Scope, type ScopeId,
} from '@substrat-run/contracts';
import { runningVersionOf, type HostAdmin, type ServingPointer } from '@substrat-run/kernel';

/**
 * Before these instants no control plane could take the facet, so a version pushed earlier ships none. Each is the
 * start of the UTC day on which the first change that let an upload carry the facet merged: a scope's in 560f4b5db6
 * (#3862, 2026-12-03T20:52:38Z), a broker's in fd59c8db3a (#4734, 2026-12-16T23:30:51Z). A version with no push
 * date that reads is never judged by them.
 */
export const SCOPE_FACET_PUSHES_SINCE = '2026-12-03T00:00:00.000Z';
export const BROKER_FACET_PUSHES_SINCE = '2026-12-16T00:00:00.000Z';

/** Single-row reads (an app's serving pointer, a version, an environment list) after which a page ends. */
export const LOOKUPS_PER_PAGE = 300;
const AT_ONCE = 10;

const facetFacts = z.object({
  doClasses: z.array(z.string()).default([]),
  platformScopeFacet: z.boolean().optional(),
  platformBrokerFacet: z.boolean().optional(),
});

type Forms = Pick<FacetUsageVersion, 'scopes' | 'broker'>;

/** The forms a version declares, from its stored manifest and, where that does not say, when it was pushed. */
export function facetFormsOf(manifestJson: string | null, pushedAt?: string): Forms {
  let facts: z.infer<typeof facetFacts> | null = null;
  try {
    facts = manifestJson === null ? { doClasses: [] } : facetFacts.parse(JSON.parse(manifestJson));
  } catch {
    // Does not read: only the date can still say.
  }
  const silent: FacetFormFrom = facts ? 'not-recorded' : 'unreadable';
  const before = (since: string) => pushedAt !== undefined && Date.parse(pushedAt) < Date.parse(since);
  const bothClasses = facts?.doClasses.includes(SUPERVISED_SCOPE_CLASS) ?? false;

  let scopes: Forms['scopes'];
  if (facts?.platformScopeFacet === false) scopes = { form: 'object', from: 'recorded' };
  else if (bothClasses) scopes = { form: 'new-supervised', from: 'classes' };
  // A broker's facet ships only beside a scope's, and its record is the older of the two.
  else if (facts?.platformScopeFacet || facts?.platformBrokerFacet) scopes = { form: 'supervised', from: 'recorded' };
  else if (before(SCOPE_FACET_PUSHES_SINCE)) scopes = { form: 'object', from: 'pushed-before' };
  else scopes = { form: 'unknown', from: silent };

  let broker: Forms['broker'];
  if (facts?.platformBrokerFacet !== undefined) broker = { form: facts.platformBrokerFacet ? 'facet' : 'no-facet', from: 'recorded' };
  else if (scopes.form === 'object') broker = { form: 'no-facet', from: scopes.from };
  else if (before(BROKER_FACET_PUSHES_SINCE)) broker = { form: 'no-facet', from: 'pushed-before' };
  else broker = { form: 'unknown', from: silent };
  return { scopes, broker };
}

export type FacetUsageAdmin = Pick<HostAdmin, 'listVerticals' | 'listScopes' | 'verticalServing' | 'listEnvironments' | 'versionManifest' | 'getVersion'> & Partial<Pick<HostAdmin, 'scriptScopeForm'>>;

const APP = 'app:';
const SCOPE = 'scope:';

export async function readFacetUsage(admin: FacetUsageAdmin, actor: PlatformActorId, { cursor, limit }: FacetUsageQuery): Promise<FacetUsagePage> {
  let lookups = 0;
  const once = <T>(held: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> => {
    let found = held.get(key);
    if (!found) held.set(key, (found = read()));
    return found;
  };
  const absent = <T>(read: Promise<T>): Promise<T | null> =>
    read.catch((e: unknown) => {
      if (errorCodeOf(e) === 'not_found') return null;
      throw e;
    });

  const pointers = new Map<string, Promise<ServingPointer | null>>();
  const pointerOf = (app: string) => once(pointers, app, () => {
    lookups += 1;
    return absent(admin.verticalServing(actor, app));
  });
  const environments = new Map<string, ReturnType<HostAdmin['listEnvironments']>>();
  const forms = new Map<string, Promise<Forms>>();
  const formsOf = (app: string, versionId: string) => once(forms, `${app} ${versionId}`, async () => {
    lookups += 1;
    const manifest = await absent(admin.versionManifest(actor, app, versionId));
    const stored = facetFormsOf(manifest);
    if (stored.scopes.form !== 'unknown' && stored.broker.form !== 'unknown') return stored;
    lookups += 1;
    return facetFormsOf(manifest, (await admin.getVersion(actor, versionId, app))?.createdAt);
  });

  /** The version whose code answers for the scope, or null where the directory places it on none. */
  const runs = async (scope: Scope, app: string, pointer: ServingPointer | null): Promise<string | null> => {
    const ref = scope.servingRef;
    if (!ref || pointer?.ref === ref || pointer?.earlier?.some((m) => m.ref === ref)) return runningVersionOf(scope, pointer);
    const named = await once(environments, `${scope.tenantId} ${app}`, () => {
      lookups += 1;
      return admin.listEnvironments(actor, scope.tenantId, app);
    });
    for (const e of named) {
      if (e.serving?.ref === ref) return e.serving.versionId;
      const left = e.earlierMajors?.find((m) => m.ref === ref);
      if (left) return left.versionId;
    }
    return null;
  };

  const apps = new Map<string, Map<string | null, FacetUsageVersion>>();
  const versionsOf = (app: string) => apps.get(app) ?? apps.set(app, new Map()).get(app)!;
  const rowOf = async (app: string, versionId: string | null, pointer: ServingPointer | null): Promise<FacetUsageVersion> => {
    const declared: Forms = versionId === null
      ? { scopes: { form: 'unknown', from: 'no-version' }, broker: { form: 'unknown', from: 'no-version' } }
      : await formsOf(app, versionId);
    const rows = versionsOf(app);
    const held = rows.get(versionId);
    if (held) return held;
    const row: FacetUsageVersion = {
      versionId,
      serves: versionId === null ? null
        : pointer?.versionId === versionId ? 'app'
          : pointer?.earlier?.some((m) => m.versionId === versionId) ? 'earlier-major' : null,
      ...declared,
      active: { running: 0, bound: 0 },
      inactive: { running: 0, bound: 0 },
    };
    rows.set(versionId, row);
    return row;
  };
  /** Mark the version a turned script runs: what it declares is not what the script binds (`scope-end-form.ts`). */
  const turnedBy = async (row: FacetUsageVersion, ref: string): Promise<void> => {
    if (!admin.scriptScopeForm) return;
    lookups += 1;
    if ((await admin.scriptScopeForm(actor, ref))?.state === 'supervised') row.supervisorAlone = true;
  };

  /** Describe `listed` in order, a batch at a time; the last one done when the lookups ran out, else undefined. */
  const describe = async <T>(listed: readonly T[], one: (item: T) => Promise<void>): Promise<T | undefined> => {
    for (let i = 0; i < listed.length; i += AT_ONCE) {
      const batch = listed.slice(i, i + AT_ONCE);
      await Promise.all(batch.map(one));
      if (lookups >= LOOKUPS_PER_PAGE) return batch.at(-1);
    }
    return undefined;
  };
  const answer = (nextCursor: string | null): FacetUsagePage => ({
    apps: [...apps].sort(([a], [b]) => (a < b ? -1 : 1)).map(([vertical, rows]): FacetUsageApp => ({ vertical, versions: [...rows.values()] })),
    nextCursor,
  });

  let left = limit;
  if (!cursor?.startsWith(SCOPE)) {
    const listed = await admin.listVerticals(actor, { limit, ...(cursor ? { cursor: cursor.slice(APP.length) } : {}) });
    const stopped = await describe(listed, async (v) => {
      versionsOf(v.slug);
      const pointer: ServingPointer | null = v.servingRef && v.servingVersionId
        ? { ref: v.servingRef, versionId: v.servingVersionId, earlier: (v.earlierMajors ?? []).map((m) => ({ ref: m.ref, versionId: m.versionId })) }
        : null;
      pointers.set(v.slug, Promise.resolve(pointer));
      for (const at of pointer ? [pointer, ...pointer.earlier!] : []) await turnedBy(await rowOf(v.slug, at.versionId, pointer), at.ref);
    });
    if (stopped) return answer(APP + stopped.slug);
    if (listed.length === limit) return answer(APP + listed.at(-1)!.slug);
    left = limit - listed.length;
  }

  // Every status and every app: a filter would read past the rows it leaves out, and the page would not be bounded.
  const after = cursor?.startsWith(SCOPE) ? cursor.slice(SCOPE.length) : '';
  const listed = await admin.listScopes(actor, { limit: left, ...(after ? { cursor: after as ScopeId } : {}) });
  const stopped = await describe(listed, async (scope) => {
    if (scope.vertical === null || scope.status === 'reaped') return;
    const app = scope.vertical;
    const pointer = await pointerOf(app);
    const count = scope.status === 'active' ? 'active' : 'inactive';
    (await rowOf(app, await runs(scope, app, pointer), pointer))[count].running += 1;
    if (scope.verticalVersionId !== null) (await rowOf(app, scope.verticalVersionId, pointer))[count].bound += 1;
  });
  const last = stopped ?? (listed.length === left ? listed.at(-1) : undefined);
  return answer(last ? SCOPE + last.id : null);
}
