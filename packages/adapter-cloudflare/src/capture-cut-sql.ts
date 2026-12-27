/**
 * The statement that sets table `from`'s changed rows aside in the cut table `kept`
 * (`ScopeDO.cutCapture`). Both names arrive quoted. `where` holds the copy's own row filter. A rowid
 * table keeps its rowids and takes the logged rows alone, bound after the filter's own bindings as
 * (log id, table name); any other table is kept whole.
 */
export function cutRowsInsert(o: { kept: string; from: string; cells: string; select: string; where: string; byRowid: boolean }): string {
  return o.byRowid
    ? `INSERT INTO ${o.kept} (rowid, ${o.cells}) SELECT rowid, ${o.select} FROM ${o.from}
        WHERE (${o.where}) AND rowid IN (SELECT rid FROM _substrat_capture_changes WHERE copy_id = ? AND tbl = ?)`
    : `INSERT INTO ${o.kept} (${o.cells}) SELECT ${o.select} FROM ${o.from} WHERE ${o.where}`;
}
