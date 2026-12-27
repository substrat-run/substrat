import { describe, expect, it } from 'vitest';
import { guardedProvider, ProviderError, walkPages, type CloudProvider, type Resource } from '../src/region-provision/provider.js';
import { pagingContractSuite, providerClientContractSuite } from './provider-client-contract.js';
import { fakeDouble, FakeCloud, PRICES } from './region-provision-fake.js';

const TOKEN = 'cloud-token-1d4b7f0e9a';

// The walk every client is built on, over pages served as they are scripted.
pagingContractSuite('walkPages', {
  list: (pages) =>
    walkPages(async (mark) => {
      const page = pages[mark ?? ''];
      if (!page || page === 'fails') throw new ProviderError('http-500');
      return page;
    }),
});

// The in-memory fake the run's suites use holds to the contract a real client is held to.
providerClientContractSuite('the fake provider', fakeDouble);

describe('the guard over a client', () => {
  const client = () => new FakeCloud({ prices: PRICES }).as(TOKEN);
  const server: Resource = { kind: 'server', id: 's-1', name: 'node-1', labels: {} };

  it('refuses a list naming one id twice or an item without an id, and a list that outlasts its time limit', async () => {
    const twice = guardedProvider({ ...client(), children: async () => ({ items: [server, server], complete: true }) }, TOKEN);
    await expect(twice.children('disk', 's-0')).rejects.toMatchObject({ code: 'repeated-list-id' });
    // An item without an id is a partial answer, never one the run could record or match.
    const idless = guardedProvider({ ...client(), labelled: async () => ({ items: [{ ...server, id: '' }], complete: true }) }, TOKEN);
    await expect(idless.labelled('server', 'run')).rejects.toMatchObject({ code: 'list-item-without-id' });
    const hanging = guardedProvider(
      { ...client(), labelled: () => new Promise(() => undefined) },
      TOKEN,
      { listTimeoutMs: 5 },
    );
    await expect(hanging.labelled('server', 'run')).rejects.toMatchObject({ code: 'timeout' });
  });

  it('is the only way to make the provider the run is handed', () => {
    const raw = client();
    // @ts-expect-error a client is not a CloudProvider: only guardedProvider makes one
    const unguarded: CloudProvider = { ...raw, labelled: async () => [], children: async () => [] };
    expect(unguarded).toBeDefined();
  });
});
