/**
 * Track B, scope-facets.md §5: a version may serve every scope from a facet with no object form beside it
 * (`substrat.entry.scopes: "supervised"`). Its `ScopeDO` is then the supervisor, and the class as an object does not
 * serve storage a supervisor has marked (`assertNotSupervised`). So such a script takes another version of that form
 * only, while it holds a scope or a copy of one. The class list says nothing of this form, as `ScopeDO` is in it either
 * way: it is read from what the push recorded, and where nothing was recorded from the version's stored bundle.
 */
import {
  FACET_SCOPES_NEED_CLASS_REASON, PLATFORM_SCOPE_FACET_MODULE, storedDeployManifest, substratError, SUPERVISED_SCOPE_CLASS,
  type PlatformActorId, type SubstratError,
} from '@substrat-run/contracts';
import { isLiveCopyState, SIGN_IN_RECORDS_MOVE_ID, type HostAdmin, type ScriptHolds } from '@substrat-run/kernel';
import { SCOPE_FACET_PUSHES_SINCE } from './facet-usage.js';
import { CLASS_MOVE_MARK_PREFIX, storeCarriedAwayTo } from './scope-copy-cleanup.js';
import type { ClientScope } from './platform-wire.js';
import type { VerticalClient } from './vertical-client.js';

export interface SupervisedFormDeps {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  readonly fetchModules?: (ref: string) => Promise<readonly { readonly name: string }[]>;
  /** The client of one script, its calls made for `on`. */
  readonly clientFor?: (ref: string, on: ClientScope) => Promise<VerticalClient | undefined>;
}

/** The rows of each kind one script's holds are read by; more, and the serve is refused as unread. */
const HELD_ROWS = 5_000;
const ASKED_AT_ONCE = 10;

/** Whether a version serves every scope from a facet and has no object form. `unread`: nothing recorded says, and its bundle cannot be read. */
export async function servesFacetsAlone({ admin, actor, fetchModules }: SupervisedFormDeps, slug: string, versionId: string): Promise<boolean | 'unread'> {
  try {
    const json = await admin.versionManifest(actor, slug, versionId);
    // One that retained no manifest was pushed before manifests were kept (#286), long before the form existed.
    if (!json) return false;
    const manifest = storedDeployManifest.parse(JSON.parse(json));
    if (manifest.doClasses.includes(SUPERVISED_SCOPE_CLASS)) return false;
    if (manifest.platformScopeFacet !== undefined) return manifest.platformScopeFacet;
    const version = await admin.getVersion(actor, versionId, slug);
    if (version && Date.parse(version.createdAt) < Date.parse(SCOPE_FACET_PUSHES_SINCE)) return false;
    if (!version?.deploymentRef || !fetchModules) return 'unread';
    const modules = await fetchModules(version.deploymentRef);
    return modules.length === 0 ? 'unread' : modules.some((m) => m.name === PLATFORM_SCOPE_FACET_MODULE);
  } catch {
    return 'unread';
  }
}

/** What a script holds: the scopes served from it, copies it still has of others, those on their way to it, and those that could not be told. */
interface Held { scopes: number; copies: number; arriving: number; unread: number }

const readHolds = (admin: HostAdmin, actor: PlatformActorId, slug: string, ref: string) =>
  admin.scriptHolds(actor, { refs: [ref], vertical: slug, limit: HELD_ROWS }).catch(() => null);

/** Scopes outside `judged` that a move brings to `ref`, or has brought there since `judged` was read. */
function arrivingOn(held: ScriptHolds, ref: string, judged: ReadonlySet<string>): Set<string> {
  return new Set([
    ...held.scopes.filter((s) => s.servingRef === ref && s.status !== 'reaped').map((s) => s.id),
    ...held.copies.filter((c) => c.state === 'pending' && c.moveId !== SIGN_IN_RECORDS_MOVE_ID).map((c) => c.scopeId),
  ].filter((id) => !judged.has(id)));
}

const moving = (n: number) => `a move of ${counted(n, 'install', 'installs')} to or from this script is under way. Nothing was moved or changed. Try again once it is done`;

/**
 * Why a version that takes the supervisor class off `ref` may not be served yet, though every install `judged` may stay: one
 * is on its way there and may arrive in a facet. Read after `judged`, so one that arrived between the two is found too.
 */
export async function arrivingRefusal({ admin, actor }: SupervisedFormDeps, slug: string, ref: string, judged: readonly { readonly id: string }[]): Promise<SubstratError | null> {
  const held = await readHolds(admin, actor, slug, ref);
  const arriving = held ? arrivingOn(held, ref, new Set(judged.map((s) => s.id))).size : 0;
  if (held && arriving === 0) return null;
  const text = held ? moving(arriving) : 'whether an install is on its way to this script could not be read. Nothing was moved or changed. Try again';
  return substratError('conflict', `A version without the class cannot serve scopes that live in facets (the class is SupervisedScopeDO), and ${text}.`, { reason: FACET_SCOPES_NEED_CLASS_REASON });
}

async function heldOn({ admin, actor, clientFor }: SupervisedFormDeps, slug: string, ref: string, known: boolean): Promise<Held> {
  const held = await readHolds(admin, actor, slug, ref);
  if (!held) return { scopes: 0, copies: 0, arriving: 0, unread: 1 };
  const served = held.scopes.filter((s) => s.servingRef === ref && s.status !== 'reaped');
  const here = new Set<string>(served.map((s) => s.id));
  const arriving = arrivingOn(held, ref, here);
  const left = new Map(held.copies
    .filter((c) => isLiveCopyState(c.state) && c.moveId !== SIGN_IN_RECORDS_MOVE_ID && !here.has(c.scopeId) && !arriving.has(c.scopeId))
    .map((c) => [c.scopeId, { tenantId: c.tenantId, id: c.scopeId }]));
  const found: Held = { scopes: known ? served.length : 0, copies: 0, arriving: arriving.size, unread: 0 };
  // Where the version's form is not known each scope is asked too, and only one that says it is in no facet is let go.
  const asked = [
    ...(known ? [] : served.map((s) => ({ on: { tenantId: s.tenantId, id: s.id }, as: 'scopes' as const }))),
    ...[...left.values()].map((on) => ({ on, as: 'copies' as const })),
  ];
  for (let i = 0; i < asked.length; i += ASKED_AT_ONCE) {
    await Promise.all(asked.slice(i, i + ASKED_AT_ONCE).map(async ({ on, as }) => {
      const client = await Promise.resolve(clientFor?.(ref, on)).catch(() => undefined);
      if (!known) {
        const state = await Promise.resolve(client?.facetMoveState(on.id)).catch(() => undefined);
        if (!state || (state.class === 'none' && as === 'scopes')) { found.unread += 1; return; }
        if (state.class === 'object' || state.class === 'none') return;
      }
      // An entry may outlast its copy, for the sign-in records the script still has: the store's own mark says whether it was emptied.
      if (as === 'copies' && client) {
        const to = await storeCarriedAwayTo(client, on.id).catch(() => null);
        if (to !== null && !to.startsWith(CLASS_MOVE_MARK_PREFIX)) return;
      }
      found[as] += 1;
    }));
  }
  return found;
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function refusalText({ scopes, copies, arriving, unread }: Held): string | null {
  if (scopes + copies + arriving + unread === 0) return null;
  const holds = [
    ...(scopes ? [counted(scopes, 'install', 'installs')] : []),
    ...(copies ? [`${counted(copies, 'old copy', 'old copies')} of installs that were moved to another script`] : []),
  ].join(' and ');
  const keep = 'Serve a version whose package.json keeps substrat.entry.scopes (or substrat.handWrittenEntry.scopes): "supervised".';
  const why = 'The version the script runs serves every scope from a facet, and this version does not serve scopes that way alone';
  if (!holds && arriving) return `${why}, and ${moving(arriving)}.`;
  return holds
    ? `${why}: the script holds ${holds}${unread ? `, and ${unread} more could not be read` : ''}. Nothing was moved or changed. ${keep}`
    : `Whether the version the script runs serves every scope from a facet could not be read, nor where ${counted(unread, 'install', 'installs')} on it ${unread === 1 ? 'stands' : 'stand'}, ` +
      `so this version is refused rather than guessed about. Nothing was moved or changed. Try again once it can be read. If it does: ${keep[0]!.toLowerCase()}${keep.slice(1)}`;
}

/**
 * Why `versionId` may not be uploaded in place over what `script` runs now, or null. Judged from the two versions'
 * forms and what the directory says the script holds. A scope is asked only where the running version's form cannot be read,
 * and a copy only whether it was emptied.
 */
export async function supervisedFormRefusal(
  deps: SupervisedFormDeps, slug: string, script: { readonly ref: string; readonly versionId: string } | null | undefined, versionId: string,
  /** Whether `versionId` is of that form, where the caller holds its bundle; else it is read. */
  alone?: boolean,
): Promise<SubstratError | null> {
  if (!script || script.versionId === versionId) return null;
  const running = await servesFacetsAlone(deps, slug, script.versionId);
  if (running === false || (alone ?? (await servesFacetsAlone(deps, slug, versionId))) === true) return null;
  const text = refusalText(await heldOn(deps, slug, script.ref, running === true));
  return text ? substratError('conflict', text, { reason: FACET_SCOPES_NEED_CLASS_REASON }) : null;
}
