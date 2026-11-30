/**
 * D-81: where this connector's credential may be sent, held against its sign-in paths. Microsoft 365
 * has two hosts, and only one of them may see a secret: the client secret goes to the sign-in host's
 * token endpoint; Graph sees the minted token. A private key goes nowhere: the assertion it signs is
 * what travels.
 */
import { describe, expect, it } from 'vitest';
import { credentialBoundFetch, type FetchLike } from '@substrat-run/kernel';
import { microsoft365CredentialHosts, prepareMicrosoft365Candidate, probeMicrosoft365Secret } from '../src/index.js';

const NOW = new Date('2026-10-07T12:00:00Z');
const base = {
  tenantId: '11111111-2222-3333-4444-555555555555',
  clientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  senders: 'noreply@acme.example',
  siteUrl: 'https://acme.sharepoint.com/sites/Team',
};

/** Entra and Graph, answering a token and a site, recording which host each call went to. */
function microsoft() {
  const hosts: string[] = [];
  const fetch: FetchLike = async (input) => {
    hosts.push(new URL(input).hostname);
    const body = input.includes('/oauth2/v2.0/token')
      ? { access_token: 'minted-access-token', expires_in: 3600 }
      : { id: 'acme.sharepoint.com,1,2', displayName: 'Team', webUrl: base.siteUrl };
    return { ok: true, status: 200, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0) } as never;
  };
  return { hosts, fetch };
}

const held = (fetch: FetchLike, secret: Record<string, string>) =>
  credentialBoundFetch(fetch, { provider: 'microsoft365', secret, bindings: microsoft365CredentialHosts() as never });

describe('Microsoft 365 credential hosts (D-81)', () => {
  it('binds the client secret to the sign-in host, and every private key nowhere', () => {
    expect(microsoft365CredentialHosts()).toEqual({
      clientSecret: { hosts: ['login.microsoftonline.com'], methods: ['POST'] },
      privateKey: { hosts: [] },
      nextPrivateKey: { hosts: [] },
      ownPrivateKey: { hosts: [] },
    });
    expect(microsoft365CredentialHosts({ loginBase: 'https://login.stub.example' }).clientSecret!.hosts).toEqual(['login.stub.example']);
  });

  it('signs in with a client secret and reads Graph, the secret going only to the sign-in host', async () => {
    const ms = microsoft();
    const secret = { ...base, clientSecret: 'client-secret-value-0123' };
    const probe = await probeMicrosoft365Secret(secret, { fetch: held(ms.fetch, secret), now: () => NOW });
    expect(probe).toMatchObject({ ok: true });
    expect(ms.hosts).toEqual(['login.microsoftonline.com', 'graph.microsoft.com']);
  });

  it('signs in with a certificate without sending its private key anywhere', async () => {
    const ms = microsoft();
    const secret = (await prepareMicrosoft365Candidate(base, undefined, { now: NOW, commonName: 'Substrat test' })).secret;
    expect(secret.privateKey!.length).toBeGreaterThan(100);
    const probe = await probeMicrosoft365Secret(secret, { fetch: held(ms.fetch, secret), now: () => NOW });
    expect(probe).toMatchObject({ ok: true });
    expect(ms.hosts).toEqual(['login.microsoftonline.com', 'graph.microsoft.com']);
  });

  it('refuses the client secret on its way to Graph', async () => {
    const ms = microsoft();
    const secret = { ...base, clientSecret: 'client-secret-value-0123' };
    await expect(
      held(ms.fetch, secret)('https://graph.microsoft.com/v1.0/me', { headers: { authorization: `Bearer ${secret.clientSecret}` } }),
    ).rejects.toThrow(/'clientSecret' may be sent only to login\.microsoftonline\.com/);
    expect(ms.hosts).toEqual([]);
  });
});
