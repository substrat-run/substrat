/**
 * Track B (scope-facets.md §9): a version on the platform's own host never goes onto a script where a delivery
 * broker is still an object. The host registers the supervised broker alone, and that one refuses an object
 * holding a broker's rows, so what the broker holds would be delivered to nobody.
 *
 * Which form a broker has is on record nowhere but in its own object, and it says so itself: the state staff read
 * before they move one (`/internal/broker/move`). A script from before that read, or whose broker has one form alone,
 * does not answer it. That is not an answer that it is in its facet, so it refuses too.
 */
import { OBJECT_BROKERS_LEFT_REASON, objectBrokersLeftRefusal, PLATFORM_BROKER_CLASS, PLATFORM_HOST_MODULE, substratError, z, type SubstratError, type TenantId } from '@substrat-run/contracts';
import { facetFormsOf } from './facet-usage.js';
import { facetsAlone, type ObjectScopesLeftDeps } from './object-scopes-left.js';
import { standingsOn } from './scope-end-form.js';
import type { ClientScope } from './platform-wire.js';
import type { VerticalClient } from './vertical-client.js';

/** The one broker call read here, of a client that has it. Null: the script runs no broker. */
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

async function formOf({ clientFor }: ObjectBrokersLeftDeps, ref: string, on: ClientScope, environment?: string): Promise<'facet' | 'left' | 'unread'> {
  try {
    const client = (await clientFor(ref, on)) as (VerticalClient & BrokerStateRead) | undefined;
    if (!client?.brokerMove) return 'unread';
    const said = await client.brokerMove(on.tenantId, { do: 'state' }, environment);
    if (said === null) return 'facet';
    const { form, moving } = standing.parse(said.answer);
    return form === 'facet' && moving === null ? 'facet' : 'left';
  } catch {
    return 'unread';
  }
}

/**
 * The refusal of `versionId` onto `script`, or null. A broker is one per team and environment, so each team with a
 * scope on the script, or a copy kept there, is asked for once. Nothing is asked where the version is not on the
 * host, where the script never ran the platform's broker, and where its own version already serves every broker
 * in its facet: one on the host, or one that ships the broker's facet and has no object form.
 */
export async function objectBrokersLeftOn(
  deps: ObjectBrokersLeftDeps,
  slug: string,
  script: { readonly ref: string; readonly versionId: string; readonly doClasses: readonly string[] },
  versionId: string,
  environment?: string,
): Promise<SubstratError | null> {
  const { admin, actor } = deps;
  if (!onHost(await admin.versionManifest(actor, slug, versionId)) || !script.doClasses.includes(PLATFORM_BROKER_CLASS)) return null;
  const now = await admin.versionManifest(actor, slug, script.versionId);
  if (onHost(now) || (facetFormsOf(now).broker.form === 'facet' && (await facetsAlone(deps, slug, script.versionId)) === true)) return null;
  const teams = new Map<TenantId, ClientScope>();
  let unread: number | 'all' = 0;
  try {
    for (const s of (await standingsOn(deps, slug, script.ref)).asked) if (!teams.has(s.tenantId)) teams.set(s.tenantId, { tenantId: s.tenantId, id: s.scopeId });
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
  const text = objectBrokersLeftRefusal({ left, unread });
  return text ? substratError('conflict', text, { reason: OBJECT_BROKERS_LEFT_REASON }) : null;
}
