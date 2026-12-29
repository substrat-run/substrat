/**
 * The health line a connection's use settles (`recordConnectionUse`), written on change, one rule for
 * both hosts. A use that changes nothing a person reads is not written again inside `ms`: an OK on a
 * line that already says OK and was stamped less than that ago, or the same error again on a line that
 * already says it. A first OK after an error, a new error and a changed status write at once. Every
 * call is still counted where calls are counted (the connector-call data point, read off the row apart
 * from the update); the line's `last_ok_at` and `last_error_at` are at most `ms` older than the newest
 * call, so "last used" may read a few minutes for a call seconds old.
 */
export const CONNECTION_USE_WINDOW = {
  ms: 5 * 60_000,
  /** The stamp older than which a use writes the line again: the `?` both clauses end with. */
  restampBefore: (at: string): string => new Date(Date.parse(at) - 5 * 60_000).toISOString(),
  /** `AND`-ed onto the OK update, taking the `restampBefore` stamp: true unless the line already says OK, stamped since. */
  okChanges: `NOT (last_error IS NULL AND last_error_at IS NULL AND status <> 'error' AND last_ok_at IS NOT NULL AND last_ok_at > ?)`,
  /**
   * `AND`-ed onto the error update, taking the error and then the `restampBefore` stamp: true unless the
   * line already says this error, with the status the update would set, stamped since.
   */
  errorChanges: `NOT (last_error IS ? AND status IN ('error', 'revoked') AND last_error_at IS NOT NULL AND last_error_at > ?)`,
} as const;
