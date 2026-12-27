import { expect, it } from 'vitest';
import { orAbsentOnOlderCallee } from '../src/older-callee.js';

it('reads only an object that does not implement the method as absent; any other failure is thrown', async () => {
  const none: string[] = [];
  expect(await orAbsentOnOlderCallee(async () => ['a'], none)).toEqual(['a']);
  for (const message of ['The RPC receiver does not implement the method "unreadableIndexesHere".', 'stub.unreadableIndexesHere is not a function', "scope supervisor: no method 'unreadableIndexesHere' to serve"]) {
    expect(await orAbsentOnOlderCallee(async () => Promise.reject(new Error(message)), none)).toBe(none);
  }
  await expect(orAbsentOnOlderCallee(async () => Promise.reject(new Error('no such table: main.t')), none)).rejects.toThrow('no such table');
});
