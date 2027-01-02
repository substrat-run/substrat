import { type AdminAction, type AdminLogEntry, type EarlierStorage, type PlatformActorId, type Scope, type SubjectShredReceipt, type VerticalServingState } from '@substrat-run/contracts';
import { VERSIONS_STORAGE_MAX, type HostAdmin, type ScopeScriptCopy } from '@substrat-run/kernel';
import { mapError } from './errors.js';
import { isMadeRow, MADE_ACTIONS, rowsOfScope } from './scope-scripts.js';
import { SHARED_KINDS, sharedStoreOf, storedStorageOf } from './unasked-storage.js';
import type { StoresSeen } from './unreached-stores.js';

/**
 * The shared stores an app was bound to in the versions a scope has run. A class stays on its script's record when a
 * version drops it, and a binding does not, so the versions themselves are read: once, when the erasure's receipt is
 * made, and kept on it.
 */

const ROWS_PAGE = 200;

/** Versions put to use by one row. Row ids are ULIDs, so their order is the order in which that happened. */
interface PutToUse { readonly id: string; readonly versionIds: readonly string[] }
type Said = { versionId?: unknown; verticalVersionId?: unknown; vertical?: unknown; earlierMajor?: unknown } | null;
const versionsIn = (row: AdminLogEntry): string[] =>
  [row.before, row.after].flatMap((said) => [(said as Said)?.versionId, (said as Said)?.verticalVersionId]).filter((id): id is string => typeof id === 'string');

/** Each time a version the scope may have run was put to use since the scope was made, and whether its own log goes back to that. */
async function putToUse(admin: HostAdmin, actor: PlatformActorId, scope: Scope, copies: readonly Pick<ScopeScriptCopy, 'scriptRef'>[]): Promise<{ uses: PutToUse[]; whole: boolean }> {
  const rows = await rowsOfScope(admin, actor, scope, [...MADE_ACTIONS, 'bindScopeVersion', 'setEnvironmentServing'] satisfies AdminAction[]);
  const uses: PutToUse[] = rows.map((row) => ({ id: row.id, versionIds: versionsIn(row) }));
  const named = new Set([scope.vertical, ...rows.map((row) => (row.after as Said)?.vertical)].filter((slug): slug is string => typeof slug === 'string'));
  const team = [...named].some((slug) => !slug.includes('/')) ? (await admin.getTenant(actor, scope.tenantId))?.slug : undefined;
  // Both apps where a listed one has the team's short name: which of them a row meant depends on what was registered when
  // it was written. An erasure may then stay open for a store the scope never used, and never closes over one it did.
  const slugs = new Set([...named].flatMap((slug) => (team === undefined || slug.includes('/') ? [slug] : [slug, `${team}/${slug}`])));
  const ranOn = new Set([scope.servingRef, ...copies.map((copy) => copy.scriptRef)]);
  for (const slug of slugs) {
    let serving: VerticalServingState | null;
    try {
      serving = await admin.verticalServing(actor, slug);
    } catch (err) {
      // No app of that name: of a team's app and a listed one, one is there.
      if (mapError(err).status === 404) continue;
      throw err;
    }
    // What is served now is no row of its own here: it sorts before every row, as the first ever put to use.
    const now = [scope.verticalVersionId, serving?.versionId];
    const moves = (await admin.listStoredChannelHistory(actor, slug)).filter((move) => move.channel === 'prod').sort((a, b) => (a.id < b.id ? -1 : 1));
    // From the move that made prod what it was when the scope was made; where the history starts later, from what its first row replaced.
    const first = Math.max(0, moves.findLastIndex((move) => move.at <= scope.createdAt));
    if (moves[first] && moves[first].at > scope.createdAt) now.push(moves[first].fromVersionId);
    for (const move of moves.slice(first)) uses.push({ id: move.id, versionIds: [move.versionId] });
    // A release into an earlier major moves no channel. It matters to a scope that has run on that major's script.
    if (serving?.earlier?.some((script) => ranOn.has(script.ref))) {
      const majors = ((await admin.listVerticals(actor)).find((app) => app.slug === slug)?.earlierMajors ?? []).filter((major) => ranOn.has(major.ref));
      // The registry says what each runs now, so a release the log does not show yet is in it. `level` is for a tenant's rows alone.
      now.push(...majors.map((major) => major.versionId));
      for (let cursor: string | undefined, read = ROWS_PAGE; read === ROWS_PAGE;) {
        const page = await admin.auditLog(actor, { vertical: slug, action: 'promoteVersion', since: scope.createdAt, limit: ROWS_PAGE, ...(cursor ? { cursor } : {}) });
        for (const row of page) {
          if (majors.some((major) => major.major === (row.after as Said)?.earlierMajor)) uses.push({ id: row.id, versionIds: versionsIn(row) });
        }
        read = page.length;
        cursor = page.at(-1)?.id;
      }
    }
    uses.push({ id: `!${slug}`, versionIds: now.filter((id): id is string => typeof id === 'string') });
  }
  return { uses: uses.sort((a, b) => (a.id < b.id ? 1 : -1)), whole: rows.some(isMadeRow) };
}

const nameOf = (b: { vertical: string; kind: string; binding: string }) => `${b.vertical} ${b.binding} ${b.kind}`;

/**
 * The shared stores of every version `scope` may have run. `copies` is its copy ledger, as the erasure read it. What
 * cannot be read is said (`unread`) and never stops an erasure.
 */
export async function earlierStorageOf(
  admin: HostAdmin, actor: PlatformActorId, scope: Scope, copies: readonly Pick<ScopeScriptCopy, 'scriptRef'>[],
): Promise<EarlierStorage> {
  if (!scope.vertical) return { bindings: [] };
  try {
    const { uses, whole } = await putToUse(admin, actor, scope, copies);
    const ids = [...new Set(uses.flatMap((use) => use.versionIds))];
    const unread = new Set<string>();
    if (!whole) unread.add('the log no longer shows every version this scope has run');
    const bindings = new Map<string, EarlierStorage['bindings'][number]>();
    for (let i = 0; i < ids.length; i += VERSIONS_STORAGE_MAX) {
      for (const { verticalSlug: vertical, storage } of await admin.versionsStorage(actor, ids.slice(i, i + VERSIONS_STORAGE_MAX))) {
        if (!vertical || !storage) {
          unread.add(`what ${vertical ? `an earlier version of '${vertical}'` : 'a version this scope has run'} was bound to is not on record`);
          continue;
        }
        for (const { type, name } of storage.bindings) {
          if (!SHARED_KINDS.has(type)) continue;
          const word = storage.holdsNoPeople?.bindings?.[name];
          const b = { vertical, kind: type as EarlierStorage['bindings'][number]['kind'], binding: name, ...(word ? { holdsNoPeople: word } : {}) };
          // Newest first: the newest version that says anything of a store speaks for it.
          const at = bindings.get(nameOf(b));
          if (!at || (!at.holdsNoPeople && word)) bindings.set(nameOf(b), b);
        }
      }
    }
    return {
      bindings: [...bindings.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, b]) => b),
      ...(unread.size > 0 ? { unread: [...unread].sort().join('; ') } : {}),
    };
  } catch (err) {
    return { bindings: [], unread: `the versions this scope has run could not be read (${mapError(err).status})` };
  }
}

/**
 * `seen`, with the shared stores the receipts name from earlier versions. The version an app serves now speaks for a store
 * it no longer has, and where it says nothing the version that had it does. A receipt from before they were kept adds none.
 */
export async function withEarlierStorage(
  admin: HostAdmin, actor: PlatformActorId, seen: StoresSeen, receipts: readonly Pick<SubjectShredReceipt, 'earlierStorage'>[],
): Promise<StoresSeen> {
  const stores = [...seen.stores];
  const said = [...(seen.saidToHoldNoPeople ?? [])];
  const unread = new Set<string>();
  const known = new Set([...stores.flatMap((s) => (s.kind === 'class' ? [] : [nameOf(s)]))]);
  const spoken = new Set(said.map((s) => `${s.vertical} ${s.name}`));
  const words = new Map<string, Promise<Record<string, string>>>();
  const wordsOf = (slug: string) => words.get(slug) ?? words.set(slug, (async () => {
    const id = (await admin.verticalServing(actor, slug))?.versionId;
    return (id ? storedStorageOf(await admin.versionManifest(actor, slug, id)) : null)?.holdsNoPeople?.bindings ?? {};
  })()).get(slug)!;
  for (const { earlierStorage: earlier } of receipts) {
    if (!earlier) continue;
    for (const b of earlier.bindings) {
      if (known.has(nameOf(b)) || spoken.has(`${b.vertical} ${b.binding}`)) continue;
      let word: string | undefined;
      try {
        word = (await wordsOf(b.vertical))[b.binding];
      } catch (err) {
        unread.add(`what '${b.vertical}' says of its storage could not be read (${mapError(err).status})`);
      }
      word ??= b.holdsNoPeople;
      if (word) {
        spoken.add(`${b.vertical} ${b.binding}`);
        said.push({ vertical: b.vertical, name: b.binding, reason: word });
      } else {
        known.add(nameOf(b));
        stores.push(sharedStoreOf(b));
      }
    }
    if (earlier.unread) unread.add(earlier.unread);
  }
  return {
    stores: stores.sort((a, b) => (JSON.stringify([a.vertical, a]) < JSON.stringify([b.vertical, b]) ? -1 : 1)),
    ...(seen.unreachedStoresUnread || unread.size > 0 ? { unreachedStoresUnread: [seen.unreachedStoresUnread, ...(unread.size > 0 ? [`${[...unread].join('; ')}, so whether the person may still be there is not known`] : [])].filter(Boolean).join('; ') } : {}),
    ...(said.length > 0 ? { saidToHoldNoPeople: said } : {}),
  };
}
