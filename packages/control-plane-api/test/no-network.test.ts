import { expect, it } from 'vitest';
import { takeRefusedRequests } from './setup/no-network.js';

it('a request to another machine is refused before it is sent, and named without its path', async () => {
  await expect(fetch('https://provider.invalid/accounts/a?token=t', { method: 'PUT' })).rejects.toThrow('may not reach the network');
  expect(takeRefusedRequests()).toEqual(['PUT https://provider.invalid']);
});
