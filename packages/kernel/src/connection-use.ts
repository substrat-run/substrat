/**
 * The health line a connection's use settles (`recordConnectionUse`), written on change. A use that
 * changes nothing a person reads is not written again inside {@link CONNECTION_USE_STAMP_MS}: an OK
 * on a line that already says OK and was stamped less than that ago, or the same error again on a
 * line that already says it. A first OK after an error, a new error and a changed status write at
 * once. Every call is still counted where calls are counted (the connector-call data point); the
 * line's `last_ok_at` and `last_error_at` are at most this much older than the newest call.
 */
export const CONNECTION_USE_STAMP_MS = 5 * 60_000;

/** The stamp older than which a use writes the line again, for the `?` the clauses below take. */
export const connectionUseRestampBefore = (at: string): string => new Date(Date.parse(at) - CONNECTION_USE_STAMP_MS).toISOString();

/**
 * `AND`-ed onto the OK update: true unless the line already says OK and was stamped since the `?`
 * ({@link connectionUseRestampBefore}).
 */
export const CONNECTION_OK_CHANGES_SQL =
  `NOT (last_error IS NULL AND last_error_at IS NULL AND status <> 'error' AND last_ok_at IS NOT NULL AND last_ok_at > ?)`;

/**
 * `AND`-ed onto the error update, taking the error and then the `?` stamp: true unless the line
 * already says this error, with the status the update would set, stamped since the `?`.
 */
export const CONNECTION_ERROR_CHANGES_SQL =
  `NOT (last_error IS ? AND status IN ('error', 'revoked') AND last_error_at IS NOT NULL AND last_error_at > ?)`;
