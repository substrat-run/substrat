/**
 * D-81: Scrive's two secrets ride in every call's OAuth1 PLAINTEXT header, to the deployment's Scrive
 * base and nowhere else. A document's whole round is driven through a `fetch` held to that binding.
 */
import { describe, expect, it } from 'vitest';
import { credentialBoundFetch } from '@substrat-run/kernel';
import { SCRIVE_PRODUCTION, ScriveApi, ScriveMock, scriveCredentialHosts } from '../src/index.js';

const BASE = 'https://api-testbed.scrive.test';
const secret = { clientId: 'client-id', clientSecret: 'client-secret-0123456789', tokenId: 'token-id', tokenSecret: 'token-secret-9876543210' };

describe('Scrive credential hosts (D-81)', () => {
  it('binds both secrets to the configured base host', () => {
    expect(scriveCredentialHosts(SCRIVE_PRODUCTION)).toEqual({ clientSecret: { hosts: ['scrive.com'] }, tokenSecret: { hosts: ['scrive.com'] } });
    expect(scriveCredentialHosts(BASE).tokenSecret).toEqual({ hosts: ['api-testbed.scrive.test'] });
  });

  it('runs a document round through the bound host, and refuses the secrets anywhere else', async () => {
    const mock = new ScriveMock();
    const fetch = credentialBoundFetch(mock.fetch, { provider: 'scrive', secret, bindings: scriveCredentialHosts(BASE) as never });
    const api = new ScriveApi({ id: 'c' as never, tenantId: 't', vertical: 'v', provider: 'scrive', secret, expiresAt: null, fetch } as never, BASE);

    await api.getProfile();
    const doc = await api.createDocument();
    await api.setFile(doc.id, 'doc.pdf', new Uint8Array([1, 2, 3, 4]));
    expect((await api.get(doc.id)).id).toBe(doc.id);
    await api.listDocuments();

    const elsewhere = new ScriveApi({ id: 'c' as never, tenantId: 't', vertical: 'v', provider: 'scrive', secret, expiresAt: null, fetch } as never, 'https://scrive.example');
    await expect(elsewhere.getProfile()).rejects.toThrow(/'clientSecret' may be sent only to api-testbed\.scrive\.test; a GET request to scrive\.example/);
  });
});
