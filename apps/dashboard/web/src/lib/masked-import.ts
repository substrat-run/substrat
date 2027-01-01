import { isMaskedDump, MASKED_RESTORE_REFUSAL } from '@substrat-run/contracts';

export { MASKED_RESTORE_REFUSAL };

/** Whether a picked file is a masked export, which Import refuses. `masked` is the file's own word. */
export function isMaskedImport(
  masked: unknown,
  tables: readonly { name?: unknown; columns?: unknown; rows?: unknown }[],
): boolean {
  // A file that is not the shape of a dump is left to the server, which names what is wrong.
  return isMaskedDump(tables.filter(
    (t): t is { name: string; columns: string[]; rows: unknown[][] } =>
      typeof t?.name === 'string' && Array.isArray(t.columns) && Array.isArray(t.rows) && t.rows.every(Array.isArray),
  ), masked);
}
