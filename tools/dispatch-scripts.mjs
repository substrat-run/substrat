/**
 * Which WfP dispatch scripts the directory references, and so which listed ones are orphans
 * (tools/cleanup-orphans.mjs, phase 3). Pure: the tool reads, this decides.
 *
 * A script is referenced, and never an orphan, when any of these names it (#4206):
 *
 * - a recorded version's own archive script (`deploymentRef`, `<team>-<app>-<version id>`);
 * - an app's serving script (`servingRef`, `<team>-<app>`), which every install is served from,
 *   and the scripts its earlier majors are still served from (`earlierMajors[].ref`);
 * - a scope's `servingRef`, in any status (an archived scope's data still lives there);
 * - a named environment's own serving script (`serving.ref`) and the scripts it left for a newer
 *   major (`earlierMajors[].ref`), which hold its rollback point until they expire.
 *
 * Phase 3 used to read versions alone, so every serving script was listed as an orphan and
 * `--apply` would have deleted the scripts every install is served from.
 *
 * The platform's own scripts share the namespace and no directory row names them: every scope
 * store (`substrat-store-<driver>-<app>`, and each driver's `substrat-store-<driver>--canary`) and
 * every first-party connector (`substrat-connector-<provider>`). They are KEPT, never orphans:
 * deleting one cuts every app's scope store, or every call to that connector, off at once. The
 * names come from `packages/contracts/src/script-names.ts`, the one place they are formed, with
 * the platform workers' names besides (a top-level worker, but never a vertical's script).
 *
 * A reading that may have missed a reference refuses: with the environments unread, an
 * environment's script would look unreferenced, so nothing is called orphaned. A partial SCRIPT
 * list refuses nothing: every listed script is still judged against the whole directory, so a
 * partial list only leaves orphans unseen, and the report says so.
 */
import { CONNECTOR_SCRIPT_PREFIX, PLATFORM_SCRIPT_NAMES, SCOPE_STORE_SCRIPT_PREFIX } from '@substrat-run/contracts';

/** Why `name` is a script the platform owns, or null when it is not one. */
export function platformOwnedScript(name) {
  if (name.startsWith(SCOPE_STORE_SCRIPT_PREFIX)) return 'a scope-store driver script';
  if (name.startsWith(CONNECTOR_SCRIPT_PREFIX)) return 'a first-party connector script';
  if (PLATFORM_SCRIPT_NAMES.has(name)) return 'a platform worker';
  return null;
}

/**
 * @param {object} input
 * @param {Array<{ servingRef?: string | null, earlierMajors?: Array<{ ref?: string | null }> | null }>} input.verticals
 * @param {Array<{ deploymentRef?: string | null }>} input.versions
 * @param {Array<{ servingRef?: string | null }>} input.scopes
 * @param {Array<{ serving?: { ref?: string | null } | null, earlierMajors?: Array<{ ref?: string | null }> | null }>} input.environments
 * @returns {Set<string>}
 */
export function referencedScripts({ verticals, versions, scopes, environments }) {
  const refs = new Set();
  const add = (ref) => {
    if (typeof ref === 'string' && ref) refs.add(ref);
  };
  for (const v of versions) add(v.deploymentRef);
  for (const v of verticals) {
    add(v.servingRef);
    for (const m of v.earlierMajors ?? []) add(m?.ref);
  }
  for (const s of scopes) add(s.servingRef);
  for (const e of environments) {
    add(e.serving?.ref);
    for (const m of e.earlierMajors ?? []) add(m?.ref);
  }
  return refs;
}

/**
 * The listed scripts nothing references. `refused` names why none may be called orphaned; set, the
 * `orphaned` list is empty and `unreferenced` still says what the reading would have called one.
 *
 * @param {object} input
 * @param {{ scripts: string[], complete: boolean }} input.listing the namespace's script list
 * @param {Parameters<typeof referencedScripts>[0]['verticals']} input.verticals
 * @param {Parameters<typeof referencedScripts>[0]['versions']} input.versions
 * @param {Parameters<typeof referencedScripts>[0]['scopes']} input.scopes
 * @param {Parameters<typeof referencedScripts>[0]['environments']} input.environments
 * @param {string[]} [input.environmentGaps] each app whose environments could not be read, and why
 */
export function orphanDispatchScripts({ listing, verticals, versions, scopes, environments, environmentGaps = [] }) {
  const referenced = referencedScripts({ verticals, versions, scopes, environments });
  const platform = [];
  const unreferenced = [];
  for (const name of listing.scripts) {
    if (referenced.has(name)) continue;
    const owned = platformOwnedScript(name);
    if (owned) platform.push({ name, reason: owned });
    else unreferenced.push(name);
  }
  const refused = environmentGaps.length > 0
    ? `the environments of ${environmentGaps.length} app(s) were not read, so a script one serves from may look unreferenced: ${environmentGaps.join('; ')}`
    : null;
  return {
    orphaned: refused ? [] : unreferenced,
    unreferenced,
    platform,
    refused,
    referenced: referenced.size,
    partial: !listing.complete,
  };
}
