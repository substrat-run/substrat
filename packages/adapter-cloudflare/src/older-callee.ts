/**
 * A call to a method an older object may not have. A Durable Object or facet of a deployed app is built
 * from the app's own bundle and runs the code it was pushed with, behind a platform that is released
 * on its own: an RPC stub answers any method name, and one the object does not implement rejects the call
 * with "does not implement the method", or "<name> is not a function". An object form or a supervisor
 * built before the name was listed answers "scope: no method '<name>' to serve" (the supervisor's reads
 * "scope supervisor: no method …"): the same answer in another sentence, since a scope in a facet is reached
 * through its supervisor. Those rejections naming THIS method, and only those, read as `absent`: what the
 * old object would have answered had it known the question. Any other error is thrown, and so is a
 * "y is not a function" from inside a method the object does have.
 */
export async function orAbsentOnOlderCallee<T>(method: string, call: () => Promise<T> | T, absent: T): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof Error && missingMethodAnswer(method).test(err.message)) return absent;
    throw err;
  }
}

function missingMethodAnswer(method: string): RegExp {
  const name = method.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `does not implement[^"']*["']${name}["']|(?:^|[\\s.])${name} is not a function|scope(?: supervisor)?: no method '${name}' to serve`,
    'i',
  );
}
