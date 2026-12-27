/**
 * A call to a method an older object may not have. A Durable Object or facet of a deployed app is built
 * from the app's own bundle and runs the code it was pushed with, behind a platform that is released
 * on its own: an RPC stub answers any method name, and one the object does not implement rejects the call
 * with "does not implement" (or "is not a function"). That rejection, and only that one, reads as `absent`:
 * what the old object would have answered had it known the question. Any other error is thrown.
 */
export async function orAbsentOnOlderCallee<T>(call: () => Promise<T> | T, absent: T): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof Error && /does not implement|is not a function/i.test(err.message)) return absent;
    throw err;
  }
}
