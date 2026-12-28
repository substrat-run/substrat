/**
 * What `scripts/scope-schema-check.mjs` does with its answers: read one scope's applied migrations
 * and its own indexes and triggers over the control plane's existing routes, and compare the two
 * with the kernel's `compareAppliedSchema`. Everything outside (requests, the empty database, the
 * kernel) is handed in, so the test drives it against the real routes.
 */

/** `SCOPE_QUERY_ROW_MAX`: a query route answers no more rows than this. */
const PAGE = 200;

/** Paged by rowid, which `sqlite_master` can seek: every page reads on, and none starts over. */
const objectsAfter = (rowid) =>
  `SELECT rowid AS at, type, name, tbl_name, sql FROM sqlite_master
   WHERE rowid > ${rowid} AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY rowid LIMIT ${PAGE}`;

class CannotCheck extends Error {}

/**
 * `request(method, path, body?)` answers `{ status, body }`, status null when nothing answered.
 * Returns `{ checked: false, why }`, or the comparison with what it was made from.
 */
export async function checkScopeSchema({ tenant, scope, request, openDatabase, compareAppliedSchema, spineDdl }) {
  const read = async (what, method, path, body) => {
    const res = await request(method, path, body);
    if (res.status === 200) return res.body;
    throw new CannotCheck(`${what}: ${res.status ?? 'no answer'}${typeof res.body?.detail === 'string' ? ` (${res.body.detail})` : ''}`);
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
      throw new CannotCheck(`the control plane shows only part of this version’s ${stored.migrations.total} migrations`);
    }
    const key = (m) => JSON.stringify([m.moduleId, m.version]);
    const journal = new Set((await read('the scope’s journal', 'GET', `${at}/migrations`)).map(key));
    const applied = steps.filter((m) => journal.has(key(m)));

    const actual = [];
    for (let after = 0, more = true; more; ) {
      const { rows } = await read('the scope’s indexes and triggers', 'POST', `${at}/query`, { sql: objectsAfter(after) });
      for (const [rowid, type, name, tbl_name, sql] of rows) {
        actual.push({ type, name, tbl_name, sql });
        after = Number(rowid);
      }
      more = rows.length === PAGE;
    }

    const db = openDatabase();
    try {
      const result = compareAppliedSchema(db, { steps: applied, actual, spineDdl });
      if (!result.checked) throw new CannotCheck(`${result.key} does not run in an empty database: ${result.message}`);
      return { ...result, version: status.version ?? status.versionId, readFromBundle: stored.readFromBundle === true, applied: applied.length, unlisted: journal.size - applied.length };
    } finally {
      db.close();
    }
  } catch (e) {
    if (e instanceof CannotCheck) return { checked: false, why: e.message };
    throw e;
  }
}

const list = (title, found) => [`${title}: ${found.length}`, ...found.map((f) => `  ${f.kind}  ${f.name}  on ${f.table}`)];

/** Names and counts. No SQL, and nothing of any row. */
export function schemaReport(result) {
  if (!result.checked) return `Not checked. ${result.why}`;
  return [
    `Version ${result.version}. Its migrations were ${result.readFromBundle ? 'read from the pushed bundle' : 'declared by the push, not read from the bundle'}.`,
    `${result.applied} applied migrations make ${result.expected} indexes and triggers.`,
    ...(result.unlisted > 0
      ? [`The journal names ${result.unlisted} more that this version does not hold; what they made may be listed as extra.`]
      : []),
    ...list('Missing', result.missing),
    ...list('Different', result.different),
    ...list('Extra', result.extra),
  ].join('\n');
}
