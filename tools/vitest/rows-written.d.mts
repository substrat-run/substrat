export type RowsWritten = {
  /** Per `object:table`, rows written since `countRowsWritten` was called; a key-value write is `kv:<kind>`. */
  total(): Record<string, number>;
  /** The statements that wrote, most rows first, for finding what a number is made of. */
  statements(limit?: number): { table: string; rows: number; sql: string }[];
  stop(): void;
};

/** Count rows written per table in workerd, index entries included; see `rows-written.mjs`. */
export function countRowsWritten(storageOf: () => { sql: SqlStorage; put: unknown }): RowsWritten;
