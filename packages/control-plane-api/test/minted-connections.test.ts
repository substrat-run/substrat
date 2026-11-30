import { describe, expect, it } from 'vitest';
import { connectionId, platformActorId, scopeId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import { mintedConnectionBook } from '../src/minted-connections.js';

/**
 * One tenant's minted connections (#3377). The book is bound to the tenant the caller was proven to
 * act for, so a connection id it has neither listed nor minted as that tenant's reaches nothing.
 */
describe('a minted connection book', () => {
  it("admits only the tenant's own connections, as listed or minted, and refuses any other id", async () => {
    const tenant = ulid();
    const listed = connectionId.parse(ulid());
    const elsewhere = connectionId.parse(ulid());
    const writes: string[] = [];
    const h = {
      admin: {
        listConnections: async (_actor: unknown, filter: { tenantId?: string; externalAccountRef?: string }) =>
          filter.tenantId === tenant ? [{ id: filter.externalAccountRef ? 'minted' : listed, revokedAt: null }] : [],
        putConnectorState: async (id: string, key: string) => void writes.push(`put ${id} ${key}`),
        createConnection: async () => undefined,
        grantToConnection: async () => undefined,
        revokeConnection: async (_actor: unknown, id: string) => void writes.push(`revoke ${id}`),
      },
    } as unknown as ScopeHost;
    const book = mintedConnectionBook(h, platformActorId.parse(ulid()), tenant, 'mail-in');

    // Nothing is admitted before the book has listed the tenant's connections.
    expect(() => book.address(listed)).toThrow(/not one of tenant .*'mail-in' connections/);
    await book.connections();
    await book.address(listed).state.put('k', 1);
    const minted = connectionId.parse(ulid());
    await book.mint({ id: minted, vertical: 'docs', label: 'a', externalAccountRef: 'docs-x', secret: {}, createdBy: 'p', permission: 'docs:receive', scopeId: scopeId.parse(ulid()) });
    await book.revoke(minted);
    expect(() => book.address(elsewhere)).toThrow(/not one of tenant/);
    await expect(book.revoke(elsewhere)).rejects.toThrow(/not one of tenant/);
    expect(writes).toEqual([`put ${listed} k`, `revoke ${minted}`]);
  });
});
