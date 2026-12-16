/**
 * #3472: the lake rules the seal census and the seal proof judge a row by, with no I/O, so they are
 * tested on their own (`seal-rules.test.mjs`). They outlived the broker-to-lake pilot that first
 * held them (`docs/architecture/broker-lake-pilot.md`, history now).
 *
 * - The lake's roll interval (`rollIntervalSeconds`, scripts/lake/lakes.mjs): a row is queryable up
 *   to five minutes after the stream took it. One more minute is allowed for the sink's commit.
 */

export const LAKE_VISIBLE_AFTER_MS = 6 * 60_000;

const parseJson = (v) => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

/** A payload's shape, never its content: `sealed`, `null`, or `clear` (anything else). */
export function payloadShape(raw) {
  const v = parseJson(raw);
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object' || Object.keys(v).length !== 1 || !Object.hasOwn(v, '__sealed')) return 'clear';
  const s = v.__sealed;
  // Match the strict `lakeSealedPayload` contract, including fields beside the ciphertext.
  const sealed = s && typeof s === 'object' && Object.keys(s).length === 2
    && Object.hasOwn(s, 'keyId') && typeof s.keyId === 'string' && s.keyId.length > 0
    && Object.hasOwn(s, 'ciphertext') && typeof s.ciphertext === 'string' && s.ciphertext.length > 0;
  return sealed ? 'sealed' : 'clear';
}

/** The process exit code for an outcome: 0 pass, 1 fail, 2 run again later or decide by hand. */
export const exitCodeOf = (outcome) => (outcome === 'pass' ? 0 : outcome === 'fail' ? 1 : 2);
