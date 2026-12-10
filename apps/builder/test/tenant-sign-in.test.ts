import { describe, expect, it } from 'vitest';
import { mintSession, signEphemeral, verifySession, type OidcEnv } from '@substrat-run/oidc-rp';
import { tenantId } from '@substrat-run/contracts';
import {
	clientRefused,
	HeldSignIns,
	mintTenantFlow,
	mintTenantPerson,
	readTenantFlow,
	verifyTenantPerson,
	type HeldSignIn,
} from '../src/tenant-sign-in.js';

/**
 * D-94: the studio's half of a sign-in at a tenant's issuer. What a mistake here would cost is a
 * login at a tenant's issuer read as a platform login (whose `sub` the studio looks teams up for),
 * a round taken for the wrong tenant, or a held secret ended by the studio's own second ask.
 */

const env = { SESSION_SECRET: 'test-session-secret-0123456789abcdef', OIDC_ISSUER: 'https://auth.test', OIDC_CLIENT_ID: 'studio', OIDC_CLIENT_SECRET: 's' } as OidcEnv;
const tenant = tenantId.parse('01JZ0000000000000000000T01');
const other = tenantId.parse('01JZ0000000000000000000T02');

describe("the studio's sign-in at a tenant's issuer (D-94)", () => {
	it('a person signed in at a tenant issuer is never a platform session, and a platform session is never a person', async () => {
		const person = await mintTenantPerson(env, { tenantId: tenant, issuer: 'https://login.manager.test', sub: 'platform-login-sub', email: 'a@shop.test', emailVerified: true });
		expect(await verifyTenantPerson(env, person)).toEqual({ tenantId: tenant, issuer: 'https://login.manager.test', sub: 'platform-login-sub', email: 'a@shop.test', emailVerified: true });
		expect(await verifySession(env, person)).toBeNull();
		// Even a token the session secret signs with every claim a person carries is no person.
		const forged = await signEphemeral(env, { tp: tenant, iss_: 'https://login.manager.test', ps: 'x', sub: 'x' }, 600);
		expect(await verifyTenantPerson(env, forged)).toBeNull();
		expect(await verifyTenantPerson(env, await mintSession(env, { id: 'platform-login-sub' }))).toBeNull();
		expect(await verifyTenantPerson({ ...env, SESSION_SECRET: 'another-secret-0123456789abcdef' }, person)).toBeNull();
	});

	it("a round is the tenant's only when its cookie names the state the issuer sent back", async () => {
		const oidcFlow = await signEphemeral(env, { v: 'verifier', s: 'state-1', n: 'nonce' }, 600);
		const cookie = await mintTenantFlow(env, tenant, oidcFlow);
		expect(await readTenantFlow(env, cookie, 'state-1')).toBe(tenant);
		// A cookie left from an abandoned round does not take over another round's callback.
		expect(await readTenantFlow(env, cookie, 'state-2')).toBeNull();
		expect(await readTenantFlow(env, undefined, 'state-1')).toBeNull();
		// Nor does one the browser wrote itself.
		const unsigned = await signEphemeral({ ...env, SESSION_SECRET: 'browser-made-0123456789abcdef' }, { tf: other, s: 'state-1' }, 600);
		expect(await readTenantFlow(env, unsigned, 'state-1')).toBeNull();
	});

	it('two sign-ins with nothing held share one ask, and a refusal drops only the secret it was for', async () => {
		const kept = new Map<string, unknown>();
		const storage = {
			get: async <T>(k: string) => kept.get(k) as T | undefined,
			put: async <T>(k: string, v: T) => void kept.set(k, v),
			delete: async (k: string) => kept.delete(k),
		};
		const held = new HeldSignIns(storage);
		let asks = 0;
		const ask = async (): Promise<HeldSignIn> => {
			asks += 1;
			await Promise.resolve();
			return { issuer: 'https://login.manager.test', clientId: 'studio', clientSecret: `secret-${asks}` };
		};
		const [a, b] = await Promise.all([held.held(ask), held.held(ask)]);
		expect(asks).toBe(1);
		expect(a).toEqual(b);
		expect((await held.held(ask)).clientSecret).toBe('secret-1');

		await held.refused('secret-0');
		expect((await held.held(ask)).clientSecret).toBe('secret-1');
		await held.refused('secret-1');
		expect((await held.held(ask)).clientSecret).toBe('secret-2');
	});

	it('only an invalid_client answer from the token endpoint counts as the held client refused', () => {
		expect(clientRefused(new Error('token exchange failed (401): {"error":"invalid_client"}'))).toBe(true);
		expect(clientRefused(new Error('token exchange failed (400): {"error":"invalid_grant"}'))).toBe(false);
		expect(clientRefused(new Error('token exchange failed (503): invalid_client'))).toBe(false);
		expect(clientRefused(new Error('nonce mismatch'))).toBe(false);
	});
});
