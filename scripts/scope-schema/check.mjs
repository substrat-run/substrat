/**
 * What `scripts/scope-schema-check.mjs` does with its answers: read one scope's applied migrations
 * and its own tables, indexes, triggers and views over the control plane's existing routes, and compare the two
 * with the kernel's `compareAppliedSchema`. Beside that answer stands a second one, worked out from
 * the admin log and the journal alone (`foretell`), so a difference between them points at another
 * cause. Everything outside (requests, the empty databases, the kernel) is handed in, so the tests
 * drive it against the real routes.
 */

/** `SCOPE_QUERY_ROW_MAX`: a query route answers no more rows than this. */
const PAGE = 200;

/**
 * When a dump began to carry the indexes and triggers of a module's tables (#2820). A load before
 * it put back the tables, their rows and the journal, and nothing else.
 */
export const DUMPS_CARRY_OBJECTS_SINCE = '2026-11-03T09:28:16.000Z';

/** Paged by rowid, which `sqlite_master` can seek: every page reads on, and none starts over. */
const objectsAfter = (rowid) =>
  `SELECT rowid AS at, type, name, tbl_name, sql FROM sqlite_master
   WHERE rowid > ${rowid} AND type IN ('table', 'index', 'trigger', 'view') AND sql IS NOT NULL ORDER BY rowid LIMIT ${PAGE}`;

/** `failed`: a request did not answer as it should, so asking again may. Otherwise the scope's own state says no. */
class CannotCheck extends Error {
  constructor(message, failed = false) {
    super(message);
    this.failed = failed;
  }
}

/** The admin-log actions that load a scope, or may have. A rewind is read because it can undo one. */
const LOAD_ACTIONS = ['restoreScope', 'importScope', 'setScopeServingRef', 'bindScopeVersion', 'rewindScope', 'requestScopeFacetMove'];

/**
 * Whether one admin-log row is a load, and up to when the journal it brought reaches.
 *
 * A restore and an import are rows of their own, with the time their dump was taken: what the
 * journal applied after that ran after the load. Adopting a serving script, rebinding, and undoing
 * either copy the scope to another script first and log only the change of route, so a row whose
 * serving script differs before and after is a load too. A plain bind may have copied the scope
 * between two versions' scripts, and its row does not say, so it is only counted.
 */
export function loadOf(entry) {
  const { action, at } = entry;
  const after = entry.after ?? {};
  if (action === 'restoreScope' || action === 'importScope') {
    return { action, at, until: typeof after.capturedAt === 'string' ? after.capturedAt : at };
  }
  if ((action === 'setScopeServingRef' || action === 'bindScopeVersion') && 'servingRef' in after) {
    return (entry.before?.servingRef ?? null) === (after.servingRef ?? null) ? null : { action, at, until: at };
  }
  return null;
}

/** The scope's newest load whose dump carried no indexes, with what else the log says about it. */
async function lastBareLoad(read, { tenant, scope, before }) {
  const found = { load: null, laterLoads: 0, rewound: false, plainBinds: 0, notRead: false };
  const query = new URLSearchParams([
    ['tenantId', tenant], ['scopeId', scope], ...LOAD_ACTIONS.map((a) => ['action', a]), ['order', 'desc'], ['limit', String(PAGE)],
  ]);
  for (let cursor = null; ; ) {
    if (cursor) query.set('cursor', cursor);
    const page = await read('the admin log', 'GET', `/admin-log?${query}`);
    if (page.notRead) found.notRead = true;
    for (const entry of page.entries) {
      const load = loadOf(entry);
      if (load && (load.at < before || load.until < before)) return { ...found, load };
      if (load || entry.action === 'requestScopeFacetMove') found.laterLoads += 1;
      else if (entry.action === 'rewindScope') found.rewound = true;
      else if (entry.action === 'bindScopeVersion' && entry.at < before) found.plainBinds += 1;
    }
    cursor = page.nextCursor;
    if (!cursor) return found;
  }
}

/**
 * The second answer: what the scope would lack had the last such load been the only cause. The
 * steps applied before it run, every index and trigger goes, as that load left it, and the later
 * steps run on top. So one that a later migration made again is not foretold. A view stays where a
 * restore replaced the tables in place, and goes where the load was into another storage.
 */
function foretell({ log, applied, appliedAt, openDatabase, compareAppliedSchema, appliedSchemaObjects, spineDdl }) {
  if (!log.load) return log.notRead ? { told: false, why: 'the oldest part of the admin log could not be read' } : { told: true, missing: [] };
  if (applied.some((m) => !appliedAt(m))) return { told: false, why: 'the journal does not say when every migration was applied' };
  const isLater = (m) => appliedAt(m) > log.load.until;
  const loaded = openDatabase();
  const whole = openDatabase();
  try {
    const before = appliedSchemaObjects(loaded, { steps: applied.filter((m) => !isLater(m)), spineDdl });
    if (!before.checked) return { told: false, why: `${before.key} does not run without the later ones` };
    const goes = log.load.action === 'restoreScope' ? ['index', 'trigger'] : ['index', 'trigger', 'view'];
    for (const { type, name } of before.rows) {
      if (goes.includes(type) && !name.startsWith('_substrat_')) loaded.exec(`DROP ${type} IF EXISTS "${name.replaceAll('"', '""')}"`);
    }
    const later = appliedSchemaObjects(loaded, { steps: applied.filter(isLater) });
    if (!later.checked) return { told: false, why: `${later.key} does not run without what the load removed` };
    const result = compareAppliedSchema(whole, { steps: applied, actual: later.rows, spineDdl });
    return { told: true, missing: result.missing };
  } finally {
    loaded.close();
    whole.close();
  }
}

/**
 * `request(method, path, body?)` answers `{ status, body }`, status null when nothing answered.
 * Returns `{ checked: false, failed, why }`, or the comparison with what it was made from.
 */
export async function checkScopeSchema({
  tenant, scope, request, openDatabase, compareAppliedSchema, appliedSchemaObjects, spineDdl, loadsBefore = DUMPS_CARRY_OBJECTS_SINCE,
}) {
  const read = async (what, method, path, body) => {
    const res = await request(method, path, body);
    if (res.status === 200 && res.body !== null) return res.body;
    throw new CannotCheck(`${what}: ${res.status ?? 'no answer'}${typeof res.body?.detail === 'string' ? ` (${res.body.detail})` : ''}`, true);
  };
  const at = `/tenants/${encodeURIComponent(tenant)}/scopes/${encodeURIComponent(scope)}`;
  try {
    const record = await read('the scope', 'GET', at);
    // The version is named only where the platform knows which one the app that answers runs.
    const status = await read('the scope’s version', 'GET', `${at}/migration-status`);
    if (!status.known) throw new CannotCheck(`the version this scope runs, or its migrations, cannot be told: ${status.reason}`);
    const stored = await read(
      'the version’s migrations', 'GET',
      `/verticals/${encodeURIComponent(record.vertical)}/versions/${encodeURIComponent(status.versionId)}/migrations`,
    );
    const steps = stored.migrations?.added;
    if (!steps) throw new CannotCheck('the version stores no migrations');
    if (stored.migrations.truncated || steps.some((m) => m.sql === null)) {
      throw new CannotCheck(`over the limit: the control plane shows only part of this version’s ${stored.migrations.total} migrations`);
    }
    const key = (m) => JSON.stringify([m.moduleId, m.version]);
    const journal = new Map((await read('the scope’s journal', 'GET', `${at}/migrations`)).map((m) => [key(m), m.appliedAt]));
    const applied = steps.filter((m) => journal.has(key(m)));
    // Nothing to compare with is not health: 0 of 0 would read as it.
    if (applied.length === 0) throw new CannotCheck(`the journal names none of this version’s ${steps.length} migrations`);

    const actual = [];
    for (let after = 0, more = true; more; ) {
      const { rows } = await read('the scope’s schema', 'POST', `${at}/query`, { sql: objectsAfter(after) });
      for (const [rowid, type, name, tbl_name, sql] of rows) {
        actual.push({ type, name, tbl_name, sql });
        after = Number(rowid);
      }
      more = rows.length === PAGE;
    }

    const db = openDatabase();
    let result;
    try {
      result = compareAppliedSchema(db, { steps: applied, actual, spineDdl });
    } finally {
      db.close();
    }
    // Its message is SQLite's, which may quote the statement.
    if (!result.checked) throw new CannotCheck(`${result.key} does not run in an empty database`);
    const log = await lastBareLoad(read, { tenant, scope, before: loadsBefore });
    const foretold = foretell({ log, applied, appliedAt: (m) => journal.get(key(m)), openDatabase, compareAppliedSchema, appliedSchemaObjects, spineDdl });
    const names = (these) => new Set((these ?? []).map((f) => f.name));
    const [held, told] = [names(result.missing), names(foretold.missing)];
    return {
      ...result,
      version: status.version ?? status.versionId,
      readFromBundle: stored.readFromBundle === true,
      applied: applied.length,
      unlisted: journal.size - applied.length,
      log,
      foretold: foretold.told
        ? {
            ...foretold,
            onlyMissing: result.missing.filter((f) => !told.has(f.name)),
            onlyForetold: foretold.missing.filter((f) => !held.has(f.name)),
          }
        : foretold,
    };
  } catch (e) {
    if (e instanceof CannotCheck) return { checked: false, failed: e.failed, why: e.message };
    throw e;
  }
}

/** `healthy`, `lacking` (missing or different), `not checked`, or `failed` (a request did; ask again). */
export function outcomeOf(result) {
  if (!result.checked) return result.failed ? 'failed' : 'not checked';
  return result.missing.length + result.different.length > 0 ? 'lacking' : 'healthy';
}

/** Whether the two answers name the same ones; null when the second could not be told. */
export function answersAgree(result) {
  if (!result.checked || !result.foretold.told) return null;
  return result.foretold.onlyMissing.length + result.foretold.onlyForetold.length === 0;
}

const list = (title, found) => [`${title}: ${found.length}`, ...found.map((f) => `  ${f.kind}  ${f.name}  on ${f.table}`)];

function foretoldReport({ log, foretold }) {
  const last = log.load
    ? `Last load without indexes: ${log.load.action} at ${log.load.at}${log.load.until === log.load.at ? '' : `, of a dump taken at ${log.load.until}`}.`
    : 'The admin log holds no load from before dumps carried indexes.';
  if (!foretold.told) return [last, `From the log and the journal: not told, because ${foretold.why}.`];
  const lines = [last, `From the log and the journal, missing should be: ${foretold.missing.length}`];
  if (foretold.onlyMissing.length + foretold.onlyForetold.length === 0) return [...lines, 'The two answers AGREE.'];
  return [
    ...lines,
    'The two answers DIFFER, so that load is not the only cause.',
    ...list('Missing, and not explained by it', foretold.onlyMissing),
    ...list('Explained by it, and not missing', foretold.onlyForetold),
    ...(log.plainBinds > 0 ? [`${log.plainBinds} version binds after it, or without one, may have copied the scope too; the log does not say.`] : []),
    ...(log.laterLoads > 0 ? [`${log.laterLoads} later loads or moves, not counted: what they carried depends on the app’s version.`] : []),
    ...(log.rewound ? ['The scope was rewound since, which may have undone or repeated a load.'] : []),
    ...(log.notRead ? ['The oldest part of the admin log could not be read.'] : []),
  ];
}

/** Names and counts. No SQL, and nothing of any row. */
export function schemaReport(result) {
  if (!result.checked) return `NOT CHECKED: ${result.why}`;
  return [
    `Version ${result.version}. Its migrations were ${result.readFromBundle ? 'read from the pushed bundle' : 'declared by the push, not read from the bundle'}.`,
    `${result.applied} applied migrations make ${result.expected} tables, indexes, triggers and views.`,
    ...(result.unlisted > 0
      ? [`The journal names ${result.unlisted} more that this version does not hold; what they made may be listed as extra.`]
      : []),
    ...list('Missing', result.missing),
    ...list('Different', result.different),
    ...list('Extra', result.extra),
    ...foretoldReport(result),
  ].join('\n');
}

/** The lines of a list file: a tenant id and a scope id, blank lines and `#` comments aside. */
export function scopesOf(text) {
  return text.split('\n').flatMap((line, i) => {
    const words = line.replace(/#.*/, '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    if (words.length !== 2) throw new Error(`line ${i + 1} is not a tenant id and a scope id`);
    return [{ tenant: words[0], scope: words[1] }];
  });
}

/** The bearer session `substrat login` stored for one control plane, or null. Never its service token. */
export function staffSessionOf(config, origin) {
  for (const login of [...Object.values(config?.environments ?? {}), config ?? {}]) {
    let stored;
    try {
      stored = new URL(login?.controlPlaneUrl).origin;
    } catch {
      continue;
    }
    if (stored === origin && typeof login.bearerToken === 'string' && login.bearerToken !== '') return login.bearerToken;
  }
  return null;
}
