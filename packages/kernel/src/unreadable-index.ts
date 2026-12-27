/**
 * A text index whose rows live in another table, found unreadable, and kept from stopping the
 * reads of everything else (a listing, an export, a backup, a copy, a move).
 *
 * An FTS table declared with `content='<table>'` keeps only its index; every read of its rows
 * reads them from that table. When the table is dropped or renamed and the index is not, any
 * `SELECT` or `COUNT(*)` of the index fails with `no such table: main.<table>`, and a read that
 * walks every table of a scope stopped there: the listing, the export and every page of a copy
 * failed as a whole, so the scope had no new backup and could not be copied or moved.
 *
 * Such an index holds nothing a reader needs: its text is the content table's, so leaving it out
 * loses no row. So each walk asks `unreadableIndexes` first, leaves the index and its shadow
 * tables out of what it reads, and names it in its answer. Nothing else is forgiven: an ordinary
 * table, and an FTS table that keeps its own text, are read as before and fail the walk loudly
 * when they cannot be read, because a copy that silently leaves out data is worse than none.
 */

/**
 * The tables a virtual-table module keeps behind each virtual table, by suffix. Only these exact
 * names belong to one; a real table that merely starts with a virtual table's name is not.
 */
export const VIRTUAL_TABLE_SHADOW_SUFFIXES: Readonly<Record<string, readonly string[]>> = {
  fts5: ['data', 'idx', 'content', 'docsize', 'config'],
  fts4: ['content', 'segments', 'segdir', 'docsize', 'stat'],
  fts3: ['content', 'segments', 'segdir', 'docsize', 'stat'],
  rtree: ['node', 'parent', 'rowid'],
};

const VIRTUAL_TABLE = /^\s*create\s+virtual\s+table\s+.*?\busing\s+(\w+)\s*\(([\s\S]*)\)\s*$/i;
// `content=` as its own option: `content_rowid=` has `_rowid` before its `=`, so it is not read.
const CONTENT_OPTION = /(?:^|,)\s*content\s*=\s*(?:'((?:[^']|'')*)'|"((?:[^"]|"")*)"|\[([^\]]*)\]|`([^`]*)`|([A-Za-z_][A-Za-z0-9_]*))\s*(?=,|$)/i;

/**
 * The table an FTS table reads its rows from, from its `CREATE VIRTUAL TABLE` statement as
 * `sqlite_master` holds it; null for anything else — an ordinary table, an FTS table that keeps
 * its own text, a contentless one (`content=''`, which reads no other table), another module.
 */
export function externalContentOf(sql: string | null): string | null {
  const m = VIRTUAL_TABLE.exec(sql ?? '');
  if (!m || !/^fts[345]$/i.test(m[1]!)) return null;
  const option = CONTENT_OPTION.exec(m[2]!);
  if (!option) return null;
  const [, single, double, bracket, backtick, bare] = option;
  const name = single?.replaceAll("''", "'") ?? double?.replaceAll('""', '"') ?? bracket ?? backtick ?? bare ?? '';
  return name === '' ? null : name;
}

/** An index left out of a walk: its name, the table it reads, and what SQLite answered. */
export interface UnreadableIndex {
  readonly name: string;
  readonly contentTable: string;
  readonly error: string;
}

/**
 * The text indexes among `tables` (`sqlite_master` rows) that `read` cannot read, and every name
 * a walk leaves out with them — each index and its shadow tables, lowercased. `read` is called
 * for an index with external content whose table is not among `tables`, so an ordinary table is never judged here; it should
 * read rows (`SELECT *`), since a count may succeed where a row read fails.
 */
export function unreadableIndexes(
  tables: readonly { name: string; sql: string | null }[],
  read: (name: string) => void,
): { unreadable: UnreadableIndex[]; leaveOut: Set<string> } {
  const unreadable: UnreadableIndex[] = [];
  const leaveOut = new Set<string>();
  for (const t of tables) {
    const contentTable = externalContentOf(t.sql);
    if (contentTable === null) continue;
    // Only an index whose content table is gone: one whose table is still there and still fails to read is a
    // fault in data that is held, and it fails the walk where it is.
    if (tables.some((other) => other.name.toLowerCase() === contentTable.toLowerCase())) continue;
    try {
      read(t.name);
    } catch (e) {
      unreadable.push({ name: t.name, contentTable, error: e instanceof Error ? e.message : String(e) });
      const module = VIRTUAL_TABLE.exec(t.sql!)![1]!.toLowerCase();
      const name = t.name.toLowerCase();
      leaveOut.add(name);
      // An index with external content keeps no `_content` of its own, so that name is a real table's if it is held.
      for (const suffix of VIRTUAL_TABLE_SHADOW_SUFFIXES[module] ?? []) if (suffix !== 'content') leaveOut.add(`${name}_${suffix}`);
    }
  }
  return { unreadable, leaveOut };
}

/**
 * The line a host writes once per index it leaves out (per instance), so a scope listed or copied
 * again and again says it once rather than on every read.
 */
export function unreadableIndexLogLine(index: UnreadableIndex): string {
  return (
    `substrat: left the text index '${index.name}' out of this read — it reads its rows from ` +
    `'${index.contentTable}', which it cannot read (${index.error}); every other table is read in full`
  );
}
