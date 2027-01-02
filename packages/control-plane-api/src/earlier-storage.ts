import { type AdminAction, type AdminLogEntry, type EarlierStorage, type PlatformActorId, type Scope, type SubjectShredReceipt } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { sixAtOnce } from './other-scripts.js';
import { listAllScopeScriptCopies } from './scope-copy-cleanup.js';
import { mapError } from './errors.js';
import { isMadeRow, MADE_ACTIONS, rowsOfScope } from './scope-scripts.js';
import { SHARED_KINDS, sharedStoreOf, storedStorageOf } from './unasked-storage.js';
import type { StoresSeen } from './unreached-stores.js';

/**
 * The shared stores an app was bound to in the versions a scope has run. A class stays on its script's record when a
 * version drops it, and a binding does not, so the versions themselves are read: once, when the erasure's receipt is
 * made, and kept on it.
 */

/** How many versions one erasure reads. Asking the same erasure again reads on. */
export const EARLIER_VERSIONS_PER_ERASURE = 200;
const ROWS_PAGE = 200;

/** Versions put to use by one row. Row ids are ULIDs, so their order is the order in which that happened. */
interface PutToUse { readonly id: string; readonly versionIds: readonly string[] }
type Said = { versionId?: unknown; verticalVersionId?: unknown; vertical?: unknown; earlierMajor?: unknown } | null;
const versionsIn = (row: AdminLogEntry): string[] =>
  [row.before, row.after].flatMap((said) => [(said as Said)?.versionId, (said as Said)?.verticalVersionId]).filter((id): id is string => typeof id === 'string');

/** Each time a version the scope may have run was put to use since the scope was made, and whether its own log goes back to that. */
async function putToUse(admin: HostAdmin, actor: PlatformActorId, scope: Scope): Promise<{ uses: PutToUse[]; whole: boolean }> {
  const rows = await rowsOfScope(admin, actor, scope, [...MADE_ACTIONS, 'bindScopeVersion', 'setEnvironmentServing'] satisfies AdminAction[]);
  const uses: PutToUse[] = rows.map((row) => ({ id: row.id, versionIds: versionsIn(row) }));
  const named = new Set([scope.vertical, ...rows.map((row) => (row.after as Said)?.vertical)].filter((slug): slug is string => typeof slug === 'string'));
  const team = [...named].some((slug) => !slug.includes('/')) ? (await admin.getTenant(actor, scope.tenantId))?.slug : undefined;
  const apps = (await admin.listVerticals(actor)).filter((app) => named.has(app.slug) || (team !== undefined && app.slug.startsWith(`${team}/`) && named.has(app.slug.slice(team.length + 1))));
  const ranOn = new Set([scope.servingRef, ...(await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id)).map((copy) => copy.scriptRef)]);
  for (const app of apps) {
    // What is served now is no row of its own here: it sorts before every row, as the first ever put to use.
    const now = [scope.verticalVersionId, app.servingVersionId];
    const moves = (await admin.listStoredChannelHistory(actor, app.slug)).filter((move) => move.channel === 'prod').sort((a, b) => (a.id < b.id ? -1 : 1));
    // From the move that made prod what it was when the scope was made; where the history starts later, from what its first row replaced.
    const first = Math.max(0, moves.findLastIndex((move) => move.at <= scope.createdAt));
    if (moves[first] && moves[first].at > scope.createdAt) now.push(moves[first].fromVersionId);
    for (const move of moves.slice(first)) uses.push({ id: move.id, versionIds: [move.versionId] });
    // A release into an earlier major moves no channel. It matters to a scope that has run on that major's script.
    const majors = (app.earlierMajors ?? []).filter((major) => ranOn.has(major.ref));
    if (majors.length > 0) {
      now.push(...majors.map((major) => major.versionId));
      for (let cursor: string | undefined, read = ROWS_PAGE; read === ROWS_PAGE;) {
        const page = await admin.auditLog(actor, { vertical: app.slug, action: 'promoteVersion', since: scope.createdAt, limit: ROWS_PAGE, ...(cursor ? { cursor } : {}) });
        for (const row of page) {
          if (majors.some((major) => major.major === (row.after as Said)?.earlierMajor)) uses.push({ id: row.id, versionIds: versionsIn(row) });
        }
        read = page.length;
        cursor = page.at(-1)?.id;
      }
    }
    uses.push({ id: `!${app.slug}`, versionIds: now.filter((id): id is string => typeof id === 'string') });
  }
  return { uses: uses.sort((a, b) => (a.id < b.id ? 1 : -1)), whole: rows.some(isMadeRow) };
}

const nameOf = (b: { vertical: string; kind: string; binding: string }) => `${b.vertical} ${b.binding} ${b.kind}`;

/**
 * The shared stores of every version `scope` may have run, newest first, at most `most` versions of them. `previous` is
 * the person's last receipt there: where its read stopped, this one reads what came after it and what it left, and keeps
 * what it found. A read that fails is said (`unread`) and never stops an erasure.
 */
export async function earlierStorageOf(
  admin: HostAdmin, actor: PlatformActorId, scope: Scope, previous?: EarlierStorage, most = EARLIER_VERSIONS_PER_ERASURE,
): Promise<EarlierStorage> {
  const before = previous?.readOn;
  const kept = before ? previous!.bindings : [];
  if (!scope.vertical) return { bindings: [] };
  try {
    const { uses, whole } = await putToUse(admin, actor, scope);
    const left = before ? uses.filter((use) => use.id > before.from || use.id < before.to) : uses;
    const ids = new Set<string>();
    let to: string | undefined;
    for (const use of left) {
      if (ids.size >= most) break;
      for (const id of use.versionIds) ids.add(id);
      to = use.id;
    }
    const stopped = to !== undefined && to !== left.at(-1)?.id;
    const read = new Map<string, EarlierStorage['bindings']>();
    const unread = new Set<string>(before && previous?.unread ? [previous.unread] : []);
    if (!whole) unread.add('the log no longer shows every version this scope has run');
    await sixAtOnce(ids, async (id) => {
      const version = await admin.getVersion(actor, id);
      const storage = version ? storedStorageOf(await admin.versionManifest(actor, version.verticalSlug, version.id)) : null;
      if (!version || !storage) {
        unread.add(`what ${version ? `an earlier version of '${version.verticalSlug}'` : 'a version this scope has run'} was bound to is not on record`);
        return;
      }
      read.set(id, storage.bindings.flatMap((b) => {
        const word = storage.holdsNoPeople?.bindings?.[b.name];
        return SHARED_KINDS.has(b.type) ? [{ vertical: version.verticalSlug, kind: b.type as EarlierStorage['bindings'][number]['kind'], binding: b.name, ...(word ? { holdsNoPeople: word } : {}) }] : [];
      }));
    });
    const bindings = new Map<string, EarlierStorage['bindings'][number]>();
    // The newest version that says anything of a store speaks for it.
    for (const b of [...[...ids].flatMap((id) => read.get(id) ?? []), ...kept]) {
      const at = bindings.get(nameOf(b));
      if (!at || (!at.holdsNoPeople && b.holdsNoPeople)) bindings.set(nameOf(b), b);
    }
    return {
      bindings: [...bindings.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, b]) => b),
      ...(stopped ? { readOn: { from: uses[0]!.id, to: to! } } : {}),
      ...(unread.size > 0 ? { unread: [...unread].sort().join('; ') } : {}),
    };
  } catch (err) {
    return { bindings: kept, ...(before ? { readOn: before } : {}), unread: `the versions this scope has run could not be read (${mapError(err).status})` };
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
    if (earlier.readOn) unread.add('not every version this scope has run was read: ask the same erasure again to read on');
  }
  return {
    stores: stores.sort((a, b) => (JSON.stringify([a.vertical, a]) < JSON.stringify([b.vertical, b]) ? -1 : 1)),
    ...(seen.unreachedStoresUnread || unread.size > 0 ? { unreachedStoresUnread: [seen.unreachedStoresUnread, ...(unread.size > 0 ? [`${[...unread].join('; ')}, so whether the person may still be there is not known`] : [])].filter(Boolean).join('; ') } : {}),
    ...(said.length > 0 ? { saidToHoldNoPeople: said } : {}),
  };
}
