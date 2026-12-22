/**
 * The key terms and the WHERE of a `CREATE UNIQUE INDEX`, as SQLite keeps its text in
 * `sqlite_master` (#2450). A capture's triggers match the incoming row on these to log a row a
 * `REPLACE` is about to delete, and no pragma answers an index's expressions or its WHERE.
 *
 * Null for anything this does not read as such a statement. A term is the text between two commas,
 * its sort order dropped; whoever runs one checks it with SQLite first.
 */
export function uniqueIndexParts(sql: string): { terms: string[]; where: string | null } | null {
  /** Where the quoted name, string or comment at `i` ends, or `i` when none starts there. */
  const skip = (i: number): number => {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      return end < 0 ? sql.length : end + 1;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      return end < 0 ? sql.length : end + 2;
    }
    if (c === '[') {
      const end = sql.indexOf(']', i);
      return end < 0 ? sql.length : end + 1;
    }
    if (c !== "'" && c !== '"' && c !== '`') return i;
    for (let j = i + 1; j < sql.length; j++) {
      if (sql[j] !== c) continue;
      if (sql[j + 1] !== c) return j + 1;
      j++;
    }
    return sql.length;
  };
  const terms: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < sql.length; ) {
    const past = skip(i);
    if (past > i) {
      i = past;
      continue;
    }
    const c = sql[i]!;
    if (c === '(' && depth++ === 0) from = i + 1;
    const closes = c === ')' && --depth === 0;
    if (closes || (c === ',' && depth === 1)) {
      terms.push(sql.slice(from, i).trim().replace(/\s(?:ASC|DESC)$/i, '').trim());
      from = i + 1;
    }
    i++;
    if (!closes) continue;
    const rest = sql.slice(i).trim();
    if (rest === '') return { terms, where: null };
    const where = /^WHERE\b/i.exec(rest);
    return where ? { terms, where: rest.slice(where[0].length).trim() } : null;
  }
  return null;
}
