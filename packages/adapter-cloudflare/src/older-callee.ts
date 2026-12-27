/**
 * A call to a method an older object may not have. A Durable Object or facet of a deployed app is built
 * from the app's own bundle and runs the code it was pushed with, behind a platform that is released
 * on its own: an RPC stub answers any method name, and one the object does not implement rejects the call
 * with "does not implement" (or "is not a function"). A scope in a facet is reached through its supervisor, and an
 * older supervisor whose method list lacks the name answers "scope supervisor: no method '<name>' to serve": the same
 * answer in another sentence. Those rejections, and only those, read as `absent`:
 * what the old object would have answered had it known the question. Any other error is thrown.
 */
export async function orAbsentOnOlderCallee<T>(call: () => Promise<T> | T, absent: T): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof Error && /does not implement|is not a function|scope supervisor: no method '[^']*' to serve/i.test(err.message)) return absent;
    throw err;
  }
}
