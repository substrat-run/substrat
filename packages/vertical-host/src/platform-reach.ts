/**
 * A call to the platform from a route (#4315): the platform's own refusal, and an error a caller's
 * operation threw, pass as they are; anything else is the platform not being reached (a dropped
 * connection, a body that was not JSON), which is answered `503 unavailable` with fixed wording, never
 * with the raw error. Not exported from the package: the two source routes share it.
 */
import { isSubstratError, substratError } from '@substrat-run/contracts';
import { ConnectionRequestError } from './connections.js';

export async function reaching<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof ConnectionRequestError || isSubstratError(err)) throw err;
    throw substratError('unavailable', 'The platform could not be reached.');
  }
}
