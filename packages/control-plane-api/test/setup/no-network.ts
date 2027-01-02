import { afterAll, afterEach } from 'vitest';

/**
 * No test in this package reaches the network. The code under test falls back to the runtime's `fetch` where a test
 * hands it none, so a stand-in that was forgotten would send a request to a real provider. Here it is refused before it
 * leaves, and the test fails even where the code caught the refusal. A server the test started on this machine answers.
 *
 * A request that floats out of the test that made it is named on the NEXT test, or on the file after the last one: look
 * at the test before the red one too.
 *
 * A test that stubs the global `fetch` replaces this for as long as its stub stands.
 */
const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]']);
const refused: string[] = [];
const runtimeFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (LOCAL.has(url.hostname)) return runtimeFetch(input, init);
  // Never the query or the path: either may hold a credential.
  const what = `${init?.method ?? (input instanceof Request ? input.method : 'GET')} ${url.origin}`;
  refused.push(what);
  throw new TypeError(`a test may not reach the network: ${what}. Hand the code a fetch, or stub the global one`);
};

/** Hand over what was refused in this test, and clear it: for the test of the refusal itself. */
export function takeRefusedRequests(): string[] {
  return refused.splice(0);
}

const failIfRefused = () => {
  const seen = takeRefusedRequests();
  if (seen.length > 0) throw new Error(`a test reached for the network: ${seen.join(', ')}. Hand the code a fetch, or stub the global one`);
};
afterEach(failIfRefused);
// Registered before a file's own, so it runs after them: what an `afterAll` asked for is seen here.
afterAll(failIfRefused);
