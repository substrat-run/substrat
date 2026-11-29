/**
 * The tables a Durable Object runtime keeps for itself inside every object's database: workerd's
 * `_cf_*` (KV and alarms) and celld's `_litestream_*` (replication, #3499 — Litestream creates the
 * same two in a self-hosted SQLite file). `sqlite_master` lists them, and a Durable Object runtime
 * refuses the object's own code any read or drop of them, so every table walk leaves them out:
 * they are never listed, counted, dumped, loaded, dropped or judged. A module may not create one,
 * since nothing would carry it. The next runtime's tables are one entry here.
 */
export const RUNTIME_TABLE_PREFIXES: readonly string[] = ['_cf_', '_litestream_'];

/** Is `name` a runtime's own table? Compared without case, as SQLite resolves a table name. */
export function isRuntimeTable(name: string): boolean {
  const lower = name.toLowerCase();
  return RUNTIME_TABLE_PREFIXES.some((prefix) => lower.startsWith(prefix));
}
