/**
 * Whether `name` is a table in this storage.
 *
 * `pragma_table_list(?)` finds the table by its name and reads one row, none when it is absent. The query
 * it replaces, `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, reads every table, index
 * and trigger the storage holds on every call: about 200 rows in a tenant's directory object, which made
 * four such checks at the end of every write and six more in every alarm.
 */
export const tableExists = (sql: SqlStorage, name: string): boolean =>
  sql.exec(`SELECT 1 FROM pragma_table_list(?) WHERE type = 'table'`, name).toArray().length > 0;
