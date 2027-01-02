/**
 * Track B, scope-facets.md §5: a version may serve every scope from a facet with no object form beside it
 * (`substrat.entry.scopes: "supervised"`). Its `ScopeDO` is then the supervisor, and the class as an object does not
 * serve storage a supervisor has marked (`assertNotSupervised`). So such a script takes another version of that form
 * only, while it holds a scope or a copy of one. The other way, objects under a version of facets alone, is
 * `object-scopes-left.ts`; both read a version's form and what a script holds by the same two functions.
 */
import { FACET_SCOPES_NEED_CLASS_REASON, substratError, type SubstratError } from '@substrat-run/contracts';
import { facetsAlone, type ObjectScopesLeftDeps } from './object-scopes-left.js';
import type { ClientScope } from './platform-wire.js';
import { CLASS_MOVE_MARK_PREFIX, storeCarriedAwayTo } from './scope-copy-cleanup.js';
import { standingsOn } from './scope-end-form.js';
import type { VerticalClient } from './vertical-client.js';

export interface SupervisedFormDeps extends ObjectScopesLeftDeps {
  /** The client of one script, its calls made for `on`. */
  readonly clientFor?: (ref: string, on: ClientScope) => Promise<VerticalClient | undefined>;
}

const ASKED_AT_ONCE = 10;

/**
 * What a script holds: the scopes served from it, copies it still has of others, those on their way to it, and those that
 * could not be told, or `all` where the directory gave no whole answer.
 */
interface Held { scopes: number; copies: number; arriving: number; unread: number | 'all' }

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const moving = (n: number) => `a move of ${counted(n, 'install', 'installs')} to or from this script is under way. Nothing was moved or changed. Try again once it is done`;

/**
 * Why a version that takes the supervisor class off `ref` may not be served yet, though every install `judged` may stay: one
 * is on its way there and may arrive in a facet. Read after `judged`, so one that arrived between the two is found too.
 */
export async function arrivingRefusal(deps: SupervisedFormDeps, slug: string, ref: string, judged: readonly { readonly id: string }[]): Promise<SubstratError | null> {
  const known = new Set<string>(judged.map((s) => s.id));
  const held = await standingsOn(deps, slug, ref).catch(() => null);
  const arriving = held?.asked.filter((s) => !known.has(s.scopeId) && (s.open || !s.copy)).length;
  if (arriving === 0) return null;
  const text = arriving ? moving(arriving) : 'whether an install is on its way to this script could not be read. Nothing was moved or changed. Try again';
  return substratError('conflict', `A version without the class cannot serve scopes that live in facets (the class is SupervisedScopeDO), and ${text}.`, { reason: FACET_SCOPES_NEED_CLASS_REASON });
}

async function heldOn(deps: SupervisedFormDeps, slug: string, ref: string, known: boolean): Promise<Held> {
  const on = await standingsOn(deps, slug, ref).catch(() => null);
  if (!on) return { scopes: 0, copies: 0, arriving: 0, unread: 'all' };
  const arriving = on.asked.filter((s) => s.copy && s.open);
  const found = { scopes: 0, copies: 0, arriving: arriving.length, unread: on.unplaced.length };
  const settled = on.asked.filter((s) => !(s.copy && s.open));
  for (let i = 0; i < settled.length; i += ASKED_AT_ONCE) {
    await Promise.all(settled.slice(i, i + ASKED_AT_ONCE).map(async ({ tenantId, scopeId, copy }) => {
      const as = copy ? 'copies' : 'scopes';
      if (known && !copy) { found.scopes += 1; return; }
      const client = await Promise.resolve(deps.clientFor?.(ref, { tenantId, id: scopeId })).catch(() => undefined);
      // Where the version's form is not known each scope is asked, and only one that says it is in no facet is let go.
      if (!known) {
        const state = await Promise.resolve(client?.facetMoveState(scopeId)).catch(() => undefined);
        if (!state || (state.class === 'none' && !copy)) { found.unread += 1; return; }
        if (state.class === 'object' || state.class === 'none') return;
      }
      // An entry may outlast its copy, for the sign-in records the script still has: the store's own mark says whether it was emptied.
      if (copy && client) {
        const to = await storeCarriedAwayTo(client, scopeId).catch(() => null);
        if (to !== null && !to.startsWith(CLASS_MOVE_MARK_PREFIX)) return;
      }
      found[as] += 1;
    }));
  }
  return found;
}

function refusalText({ scopes, copies, arriving, unread }: Held, known: boolean): string | null {
  if (scopes + copies + arriving === 0 && unread === 0) return null;
  const holds = [
    ...(scopes ? [counted(scopes, 'install', 'installs')] : []),
    ...(copies ? [`${counted(copies, 'old copy', 'old copies')} of installs that were moved to another script`] : []),
  ].join(' and ');
  const keep = 'Serve a version whose package.json keeps substrat.entry.scopes (or substrat.handWrittenEntry.scopes): "supervised".';
  const why = 'The version the script runs serves every scope from a facet, and this version does not serve scopes that way alone';
  const where = unread === 'all' ? 'what the script holds could not be read' : `where ${counted(unread, 'install', 'installs')} ${unread === 1 ? 'keeps its' : 'keep their'} data could not be read`;
  if (holds) return `${why}: the script holds ${holds}${unread === 0 ? '' : `, and ${where}`}. Nothing was moved or changed. ${keep}`;
  if (arriving) return `${why}, and ${moving(arriving)}.`;
  return known
    ? `${why}, and ${where}. Nothing was moved or changed. Try again once it can be read. ${keep}`
    : `Whether the version the script runs serves every scope from a facet could not be read, and ${where}, so this version is refused rather than guessed about. ` +
      `Nothing was moved or changed. Try again once it can be read. If it does: ${keep[0]!.toLowerCase()}${keep.slice(1)}`;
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
  const running = await facetsAlone(deps, slug, script.versionId, 'running');
  if (running === false || (alone ?? (await facetsAlone(deps, slug, versionId))) === true) return null;
  const text = refusalText(await heldOn(deps, slug, script.ref, running === true), running === true);
  return text ? substratError('conflict', text, { reason: FACET_SCOPES_NEED_CLASS_REASON }) : null;
}
