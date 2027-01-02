/**
 * D-84, scope-facets.md §10: a copy of the data of a plugin inside an app, and a copy loaded back. Staff only.
 *
 * A copy is filed under the app's home scope and sealed with that scope's keys, since an erasure of a person is the
 * home scope's. It ends by itself. What a plugin declares no erasure for lies readable in it until then, and an
 * erasure made meanwhile does not reach it: so a load erases everybody again who was erased at the home scope, and the
 * plugin is open only once that is done. The record says so from before the load (`loading`), and only the same kind
 * of call, or deleting the data, leads out of it.
 */
import { mergeDumpPages, scopeId as scopeIdSchema, substratError, type PluginInstalled, type ScopeBackup, type ScopePlugin } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import type { ScopeBackupStore } from './backups.js';
import { addressOf, entryOf, installedOf, refuseWhileLoadRuns, write, type At, type PluginOnOffer } from './plugin-install.js';
import { openDump, sealDump, type SubjectSealer } from './seal.js';
import { answered } from './sign-in-record.js';
import { AUDITED_CALL_DEADLINE_MS, type PluginAt } from './vertical-client.js';

/** How long a copy of a plugin's data is kept: as a promote's safety copy (K-79), since nothing erases from it meanwhile. */
export const PLUGIN_COPY_TTL_MS = 30 * 86_400_000;

/** How long one load may run: no other load and no deletion starts before that. */
export const PLUGIN_LOAD_MS = 5 * 60_000;
/** What is left of it when a load starts its last call: the time that call is given, and as long again for the app to end it. */
const PLUGIN_LAST_CALL_MS = 2 * AUDITED_CALL_DEADLINE_MS;

/** The `reason` of a deletion refused because no copy of the data could be taken. */
export const PLUGIN_NO_COPY_REASON = 'plugin_no_copy';

/** What a copy is made and loaded with. */
export interface PluginCopies {
  readonly store: ScopeBackupStore | undefined;
  readonly sealer: SubjectSealer;
  readonly admin: Pick<HostAdmin, 'scopeErasureEpoch' | 'bumpScopeErasureEpoch' | 'listShreddedSubjects'>;
}

/** Copy the data of a plugin whose object holds some. Read back before it counts, and nothing is kept of one that fails. */
export async function copyPlugin({ actor, scope, app }: At, address: PluginAt, { store, sealer, admin }: PluginCopies): Promise<ScopeBackup> {
  if (!store) throw substratError('precondition_failed', 'this control plane has no place for a copy');
  // K-32, as for an app's own copy: the platform's store is in no one jurisdiction.
  if (scope.jurisdiction !== 'global') throw substratError('precondition_failed', `the app is pinned to '${scope.jurisdiction}', and the store for copies is global`);
  // Before the data is read: an erasure meanwhile moves it, so the copy never passes for one that holds nobody erased.
  const erasureEpoch = await admin.scopeErasureEpoch(actor, scope.tenantId, scope.id);
  const { version, tables } = await app.exportPlugin(address);
  const now = Date.now();
  const writer = store.begin({
    vertical: scope.vertical,
    header: { tenantId: scope.tenantId, scopeId: address.scopeId, capturedAt: new Date(now).toISOString(), stores: [] },
    inside: { home: scope.id, plugin: address.plugin, version },
    expiresAt: new Date(now + PLUGIN_COPY_TTL_MS).toISOString(),
    erasureEpoch,
    readBack: true,
  });
  const stageId = ulid();
  try {
    await writer.put(stageId, 0, { kind: 'page', tables: await sealDump(tables, sealer) });
    return await writer.commit({ stageId, entries: 1, tables: tables.length, storeEntries: [] });
  } catch (e) {
    await writer.discard(stageId);
    throw e;
  }
}

/**
 * {@link copyPlugin} of what a promote is about to open at another version: nothing where its object holds nothing, and
 * nothing of a load that has not finished, whose data is a copy's already.
 */
export async function copyBeforeVersion(at: At, plugin: string, copies: PluginCopies): Promise<ScopeBackup | undefined> {
  const held = await entryOf(at, plugin);
  if (!held || held.state === 'loading') return undefined;
  const address = addressOf(at.scope, held);
  const there = await at.app.pluginState(address);
  return there.plugin !== null && !there.deleted ? copyPlugin(at, address, copies) : undefined;
}

/** Whether a plugin's version `a` may have migrated data that `b` does not know: later, or not to be told apart. */
export function laterPluginVersion(a: string, b: string): boolean {
  if (a === b) return false;
  const parts = (v: string) => v.split(/[-+]/)[0]!.split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return !(x[i]! < y[i]!);
  return true;
}

/** Whether version `a` comes before `b`, in the order of semver. */
export function earlierPluginVersion(a: string, b: string): boolean {
  const parts = (v: string) => {
    const [, core, pre] = /^([^-+]*)(?:-([^+]*))?/.exec(v)!;
    return { core: core!.split('.').map(Number), pre: pre?.split('.') };
  };
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! < y.core[i]!;
  if (!x.pre || !y.pre) return x.pre !== undefined && y.pre === undefined;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    if (p === undefined || q === undefined) return p === undefined;
    const [n, m] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (n && m) return Number(p) < Number(q);
    return n === m ? p < q : n;
  }
  return false;
}

/**
 * Load a copy of the plugin's data back, and open the plugin with it. What it holds now is copied first. A call that
 * stopped half-way left it shut, and this call again, with this copy or another, finishes it.
 *
 * One load at a time: the record names the run and until when, and another is refused before that. A run starts no call
 * it could not see end in its own time. One whose last call got an answer gives the time back. And the app's own store takes the
 * copy only as the removal right before it left it, so a copy that lands late, after another load's, is refused there.
 */
export async function loadPlugin(at: At, offer: PluginOnOffer, capturedAt: string, copies: PluginCopies): Promise<{ loaded: ScopePlugin; before?: ScopeBackup }> {
  const { actor, scope, app } = at;
  const refuse = (why: string) => substratError('conflict', `no copy of '${offer.plugin}' was loaded: ${why}`);
  if (offer.problems.length > 0) throw refuse(offer.problems.join('; '));
  const now = at.now ?? Date.now;
  const was = await entryOf(at, offer.plugin);
  refuseWhileLoadRuns(was, now);
  if (was && was.state !== 'removed' && was.state !== 'loading') throw refuse(`it is ${was.state} here, so remove it first`);
  const held = await copies.store?.get({ tenantId: scope.tenantId, scopeId: scope.id, inside: offer.plugin, capturedAt });
  if (!held) throw substratError('not_found', `this scope has no copy of '${offer.plugin}' from ${capturedAt}`);
  // A store that files copies another way is held to what the copy itself says.
  if (held.inside?.plugin !== offer.plugin || held.inside.home !== scope.id) throw refuse('the copy is of something else');
  if (laterPluginVersion(held.inside.version, offer.version)) throw refuse(`it was taken at ${held.inside.version}, and the app carries ${offer.version}, which may not know its data`);
  const page = held.entries === 1 ? await held.entry(0) : undefined;
  if (page?.kind !== 'page') throw refuse('it is not one whole copy');
  const tables = mergeDumpPages([await openDump(page.tables, copies.sealer)]);

  const erased = async (done: ReadonlySet<string>): Promise<string[]> => {
    const subjects: string[] = [];
    for (let cursor: string | undefined; ; ) {
      const read = await copies.admin.listShreddedSubjects(actor, scope.tenantId, scope.id, cursor, { owed: true });
      subjects.push(...read.subjects.filter((s) => !done.has(s)));
      if (read.nextCursor === null) return subjects;
      cursor = read.nextCursor;
    }
  };
  // Asked once before anything changes: who was erased must be readable, or nobody is brought back.
  await erased(new Set());

  const installed: PluginInstalled = installedOf(at.scope, offer, was?.scopeId ?? scopeIdSchema.parse(ulid()));
  const address = addressOf(scope, installed);
  const there = await app.pluginState(address);
  if (there.deleted) throw refuse('its data is being deleted here: finish that first');
  const before = was?.state === 'removed' && there.plugin !== null ? await copyPlugin(at, address, copies) : undefined;
  if (before && before.inside!.version !== offer.version) throw refuse(`the app's script carries it at ${before.inside!.version}, not ${offer.version}`);

  const until = now() + PLUGIN_LOAD_MS;
  const stopped: ScopePlugin = { ...installed, state: 'loading', copy: capturedAt };
  const loading: ScopePlugin = { ...stopped, run: { id: ulid(), until: new Date(until).toISOString() } };
  await write(at, offer.plugin, was, loading);
  /** One call of this run's, in its time. */
  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    if (now() > until - PLUGIN_LAST_CALL_MS) throw refuse('it took too long, and the plugin stays shut: load it again');
    return run();
  };
  let opened = false;
  try {
    // The plugin's object is made by a provision, and holds nothing of anybody until the load; then it is shut.
    if (there.plugin === null) await call(() => app.provisionPlugin(address, installed, { version: offer.version }));
    const { marker } = await call(() => app.removePlugin(address));
    if (!marker) throw refuse('the release of the app that runs does not say what its store holds: release it again with current @substrat-run packages');
    await call(() => app.restorePlugin(address, tables, held.header.scopeId, marker));
    // After the data landed: an erasure that had asked the plugin before it did is refused its end, and asks again.
    await copies.admin.bumpScopeErasureEpoch(actor, scope.tenantId, scope.id);
    const done = new Set<string>();
    const erase = async () => {
      for (const subject of await erased(done)) {
        await call(() => app.redactSubject(address.scopeId, subject, { inside: address, deadlineMs: AUDITED_CALL_DEADLINE_MS }));
        done.add(subject);
      }
    };
    await erase();
    await call(() => ((opened = true), app.provisionPlugin(address, installed, { version: offer.version, existing: true })));
    // Whose erasure ended between that read and the opening.
    await erase();
  } catch (e) {
    if (opened) await call(() => app.removePlugin(address)).catch(() => undefined);
    // Nothing of it is under way in the app, so the next load or a deletion need not wait.
    if (answered(e)) await write(at, offer.plugin, loading, stopped).catch(() => undefined);
    throw e;
  }
  const loaded: ScopePlugin = { ...installed, state: 'installed', version: offer.version };
  await write(at, offer.plugin, loading, loaded);
  return { loaded, ...(before ? { before } : {}) };
}
