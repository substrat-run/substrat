/**
 * The person exchange on dev servers (#3360, one-model §5.6): the master trades the person's bearer
 * at its OWN MCP endpoint for a token to the plugin's MCP endpoint, with the same semantics as the
 * team auth-server's exchange C in its MCP form, and off unless `personExchange` is on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignJWT, decodeJwt, importJWK } from 'jose';
import { TOKEN_EXCHANGE_GRANT_TYPE, TOKEN_TYPE } from '@substrat-run/contracts';
import { createDevIssuer, type DevIssuerOptions } from '../src/issuer.js';
import { DEV_ALG, DEV_KID, DEV_PRIVATE_JWK } from '../src/keys.js';

const ISSUER = 'http://localhost:18882';
const MASTER = 'master-client';
const PLUGIN = 'plugin-client';
const MASTER_MCP = 'http://master.test/api/mcp';
const PLUGIN_MCP = 'http://plugin.test/api/mcp';
/** The MCP client the person uses at the master. */
const MCP_CLIENT = 'claude-desktop';

const base: DevIssuerOptions = {
  issuer: ISSUER,
  personas: [{ sub: 'dev|ada', name: 'Ada', email: 'ada@example.test' }],
  mcpResources: [
    { client: MASTER, resource: MASTER_MCP },
    { client: PLUGIN, resource: PLUGIN_MCP },
  ],
  delegations: [{ host: PLUGIN, actor: MASTER, permissions: ['notes:read'], channels: ['mcp', 'peer'] }],
  personExchange: true,
};

/** Ada's bearer at `aud`, as an MCP client holds it. */
async function bearer(claims: Record<string, unknown> = {}, expiresIn: string | number = '1h'): Promise<string> {
  return new SignJWT({ sub: 'dev|ada', aud: MASTER_MCP, azp: MCP_CLIENT, ...claims })
    .setProtectedHeader({ alg: DEV_ALG, kid: DEV_KID, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(await importJWK(DEV_PRIVATE_JWK, DEV_ALG));
}

async function exchange(options: DevIssuerOptions, subject: string, extra: Record<string, string> = {}) {
  const res = await createDevIssuer(options).request(`${ISSUER}/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
      client_id: MASTER,
      subject_token: subject,
      subject_token_type: TOKEN_TYPE.accessToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      resource: PLUGIN_MCP,
      ...extra,
    }),
  });
  return (await res.json()) as Record<string, unknown>;
}

describe('the person exchange (#3360)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mints a token for the plugin's MCP endpoint as the person, carrying the MCP client", async () => {
    const body = await exchange(base, await bearer());
    expect(body).toMatchObject({ issued_token_type: TOKEN_TYPE.accessToken, token_type: 'Bearer', scope: 'notes:read' });
    expect(decodeJwt(body['access_token'] as string)).toMatchObject({
      sub: 'dev|ada',
      aud: PLUGIN_MCP,
      azp: MASTER,
      client_id: MASTER,
      act: { iss: ISSUER, sub: MASTER },
      substrat_delegation: { stage: 'person', host: PLUGIN, actor: MASTER, client: MCP_CLIENT },
    });
  });

  it('is refused while the option is off, as a form the issuer does not take', async () => {
    expect((await exchange({ ...base, personExchange: false }, await bearer()))['error']).toBe('invalid_request');
  });

  it("refuses a bearer at any endpoint but the master's own, and a grant naming only one channel", async () => {
    expect((await exchange(base, await bearer({ aud: PLUGIN_MCP })))['error']).toBe('invalid_grant');
    const mcpOnly: DevIssuerOptions = { ...base, delegations: [{ host: PLUGIN, actor: MASTER, permissions: ['notes:read'], channels: ['mcp'] }] };
    expect((await exchange(mcpOnly, await bearer()))['error']).toBe('invalid_target');
  });

  it("carries the person's own keys as a marker with no scope", async () => {
    const own: DevIssuerOptions = { ...base, delegations: [{ host: PLUGIN, actor: MASTER, permissions: 'own', channels: ['mcp', 'peer'] }] };
    const body = await exchange(own, await bearer());
    expect(body).not.toHaveProperty('scope');
    const claims = decodeJwt(body['access_token'] as string);
    expect(claims).not.toHaveProperty('scope');
    expect(claims['substrat_delegation']).toEqual({ stage: 'person', host: PLUGIN, actor: MASTER, client: MCP_CLIENT, keys: 'own' });
  });

  it("never outlives the bearer it came from, when the clock crosses a second between reads", async () => {
    // A bearer with 100 s left, so it, not the exchange's five minutes, bounds the token.
    const subjectExp = Math.floor(Date.now() / 1000) + 100;
    const subject = await bearer({}, subjectExp);
    // A clock one second on at every read: any expiry computed from two reads lands past the bearer's.
    const RealDate = Date;
    let t = RealDate.now();
    class TickingDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) {
          super(t);
          t += 1000;
        } else super(...(args as [number]));
      }
      static override now(): number {
        const v = t;
        t += 1000;
        return v;
      }
    }
    vi.stubGlobal('Date', TickingDate);
    const body = await exchange(base, subject);
    vi.unstubAllGlobals();
    const claims = decodeJwt(body['access_token'] as string);
    expect(claims.exp).toBe(subjectExp);
    expect(body['expires_in']).toBe((claims.exp as number) - (claims.iat as number));
  });
});
