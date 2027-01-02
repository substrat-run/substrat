/**
 * Track B (scope-facets.md §9): a version that serves delivery brokers in their facet alone never goes onto a script
 * where one is still an object. The platform's own host is such a version, and so is an app's own that ships the
 * broker's facet and no object form. The supervised broker refuses an object holding a broker's rows, so what
 * that broker holds would be delivered to nobody.
 *
 * Which form a broker has is on record nowhere but in its own object, and it says so itself: the state staff read
 * before they move one (`/internal/broker/move`). A script from before that read, or whose broker has one form alone,
 * does not answer it. That is not an answer that it is in its facet, so it refuses too: only a script that runs the
 * platform's broker is asked, so one that knows no such address says nothing about its broker either.
 */
import { OBJECT_BROKERS_LEFT_REASON, objectBrokersLeftRefusal, PLATFORM_BROKER_CLASS, PLATFORM_HOST_MODULE, substratError, z, type SubstratError, type TenantId } from '@substrat-run/contracts';
import { facetFormsOf } from './facet-usage.js';
import { facetsAlone, type ObjectScopesLeftDeps } from './object-scopes-left.js';
import { standingsOn } from './scope-end-form.js';
import type { ClientScope } from './platform-wire.js';
import type { VerticalClient } from './vertical-client.js';

/** The one broker call read here, of a client that has it. Null: the script knows no such address. */
interface BrokerStateRead {
  brokerMove?(tenantId: TenantId, call: { do: 'state' }, environment?: string): Promise<{ answer: unknown } | null>;
}
/** Read loosely: a broker may say more. */
const standing = z.object({ form: z.enum(['object', 'facet']), moving: z.unknown() });

export interface ObjectBrokersLeftDeps extends ObjectScopesLeftDeps {
  /** The client of one script, its calls made for `on`. */
  readonly clientFor: (ref: string, on: ClientScope) => Promise<VerticalClient | undefined>;
}

const ASKED_AT_ONCE = 10;

const onHost = (json: string | null): boolean => {
  try {
    return json !== null && (JSON.parse(json) as { entry?: unknown }).entry === PLATFORM_HOST_MODULE;
  } catch {
    return false;
  }
};

/** Whether a version serves delivery brokers in their facet alone, and why: it is on the host, or ships that facet with no object form. */
async function brokersInFacetsAlone(deps: ObjectBrokersLeftDeps, slug: string, versionId: string): Promise<'host' | 'facets' | 'unread' | false> {
  const { admin, actor } = deps;
  const json = await admin.versionManifest(actor, slug, versionId);
  if (onHost(json)) return 'host';
  const alone = await facetsAlone(deps, slug, versionId);
  if (alone === false) return false;
  let { form } = facetFormsOf(json).broker;
  if (form === 'unknown') form = facetFormsOf(json, (await admin.getVersion(actor, versionId, slug))?.createdAt).broker.form;
  if (form === 'no-facet') return false;
  return alone === true && form === 'facet' ? 'facets' : 'unread';
}

async function formOf({ clientFor }: ObjectBrokersLeftDeps, ref: string, on: ClientScope, environment?: string): Promise<'facet' | 'left' | 'unread'> {
  try {
    const client = (await clientFor(ref, on)) as (VerticalClient & BrokerStateRead) | undefined;
    if (!client?.brokerMove) return 'unread';
    const said = await client.brokerMove(on.tenantId, { do: 'state' }, environment);
    if (said === null) return 'unread';
    const { form, moving } = standing.parse(said.answer);
    return form === 'facet' && moving === null ? 'facet' : 'left';
  } catch {
    return 'unread';
  }
}

/**
 * The refusal of `versionId` onto `script`, or null. A broker is one per team and environment, so each team with a
 * scope on the script, or a copy kept there, is asked for once. A scope the directory places on no script may be
 * there, and its team's broker with it, so it counts as unread. Nothing is asked where the version can serve a broker
 * as an object or ships none of its facet, where the script never ran the platform's broker, and where its own
 * version already serves every broker in its facet.
 */
export async function objectBrokersLeftOn(
  deps: ObjectBrokersLeftDeps,
  slug: string,
  script: { readonly ref: string; readonly versionId: string; readonly doClasses: readonly string[] },
  versionId: string,
  environment?: string,
): Promise<SubstratError | null> {
  const { admin, actor } = deps;
  if (script.versionId === versionId || !script.doClasses.includes(PLATFORM_BROKER_CLASS)) return null;
  const incoming = await brokersInFacetsAlone(deps, slug, versionId);
  if (incoming === false) return null;
  const now = await admin.versionManifest(actor, slug, script.versionId);
  if (onHost(now) || (facetFormsOf(now).broker.form === 'facet' && (await facetsAlone(deps, slug, script.versionId)) === true)) return null;
  const teams = new Map<TenantId, ClientScope>();
  let unread: number | 'all' = 0;
  let unplaced = 0;
  try {
    const found = await standingsOn(deps, slug, script.ref);
    unplaced = found.unplaced.length;
    for (const s of found.asked) if (!teams.has(s.tenantId)) teams.set(s.tenantId, { tenantId: s.tenantId, id: s.scopeId });
  } catch {
    unread = 'all';
  }
  let left = 0;
  const all = [...teams.values()];
  for (let i = 0; i < all.length; i += ASKED_AT_ONCE) {
    for (const form of await Promise.all(all.slice(i, i + ASKED_AT_ONCE).map((on) => formOf(deps, script.ref, on, environment)))) {
      if (form === 'left') left += 1;
      else if (form === 'unread' && unread !== 'all') unread += 1;
    }
  }
  const text = objectBrokersLeftRefusal({ version: incoming, left, unread, unplaced });
  return text ? substratError('conflict', text, { reason: OBJECT_BROKERS_LEFT_REASON }) : null;
}
