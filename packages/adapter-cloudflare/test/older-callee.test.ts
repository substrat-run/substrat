import { expect, it } from 'vitest';
import { orAbsentOnOlderCallee } from '../src/older-callee.js';

const M = 'unreadableIndexesHere';
const none: string[] = [];
const rejecting = (message: string) => () => Promise.reject(new Error(message));

it('reads only an older object lacking THIS method as absent; any other failure is thrown', async () => {
  expect(await orAbsentOnOlderCallee(M, async () => ['a'], none)).toEqual(['a']);
  for (const message of [
    `The RPC receiver does not implement the method "${M}".`,
    `stub.${M} is not a function`,
    `scope supervisor: no method '${M}' to serve`,
    `scope: no method '${M}' to serve`,
  ]) {
    expect(await orAbsentOnOlderCallee(M, rejecting(message), none)).toBe(none);
  }
  for (const message of ['no such table: main.t', 'y is not a function', `The RPC receiver does not implement the method "other".`, "scope supervisor: no method 'other' to serve"]) {
    await expect(orAbsentOnOlderCallee(M, rejecting(message), none)).rejects.toThrow(message);
  }
});
