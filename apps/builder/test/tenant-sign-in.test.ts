import { describe, expect, it } from 'vitest';
import { mintSession, signEphemeral, verifySession, type OidcEnv } from '@substrat-run/oidc-rp';
import { scopeId, tenantId } from '@substrat-run/contracts';
import {
	BUILDER_ANSWERS_MAX,
	HeldBuilderAnswers,
	verifiedEmailOf,
	clientRefused,
	HELD_SIGN_IN_TTL_MS,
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
const store = scopeId.parse('01JZ0000000000000000000S01');
const store2 = scopeId.parse('01JZ0000000000000000000S02');

describe("the studio's sign-in at a tenant's issuer (D-94)", () => {
	it('a person signed in at a tenant issuer is never a platform session, and a platform session is never a person', async () => {
		const signedIn = { tenantId: tenant, scopeId: store, issuer: 'https://login.manager.test', sub: 'platform-login-sub', email: 'a@shop.test', emailVerified: true };
		const person = await mintTenantPerson(env, signedIn);
		expect(await verifyTenantPerson(env, person)).toEqual(signedIn);
		expect(await verifySession(env, person)).toBeNull();
		// Even a token the session secret signs with every claim a person carries is no person.
		const forged = await signEphemeral(env, { tp: tenant, sp: store, iss_: 'https://login.manager.test', ps: 'x', sub: 'x' }, 600);
		expect(await verifyTenantPerson(env, forged)).toBeNull();
		expect(await verifyTenantPerson(env, await mintSession(env, { id: 'platform-login-sub' }))).toBeNull();
		expect(await verifyTenantPerson({ ...env, SESSION_SECRET: 'another-secret-0123456789abcdef' }, person)).toBeNull();
	});

	it("a round is the scope's only when its cookie names the state the issuer sent back", async () => {
		const oidcFlow = await signEphemeral(env, { v: 'verifier', s: 'state-1', n: 'nonce' }, 600);
		const cookie = await mintTenantFlow(env, { tenantId: tenant, scopeId: store }, oidcFlow);
		expect(await readTenantFlow(env, cookie, 'state-1')).toEqual({ tenantId: tenant, scopeId: store });
		// A cookie left from an abandoned round does not take over another round's callback.
		expect(await readTenantFlow(env, cookie, 'state-2')).toBeNull();
		expect(await readTenantFlow(env, undefined, 'state-1')).toBeNull();
		// Nor does one the browser wrote itself.
		const unsigned = await signEphemeral({ ...env, SESSION_SECRET: 'browser-made-0123456789abcdef' }, { tf: other, sc: store, s: 'state-1' }, 600);
		expect(await readTenantFlow(env, unsigned, 'state-1')).toBeNull();
	});

	it('asks again once a held answer is old, so a client the issuer deleted and a scope that moved both recover', async () => {
		const kept = new Map<string, unknown>();
		const storage = {
			get: async <T>(k: string) => kept.get(k) as T | undefined,
			put: async <T>(k: string, v: T) => void kept.set(k, v),
			delete: async (k: string) => kept.delete(k),
		};
		let now = 0;
		const held = new HeldSignIns(storage, () => now);
		// A reap of any scope deletes the tenant's client, and an ensure registers one with a new id.
		let client = 1;
		let issuer = 'https://login.manager.test';
		const ask = async (): Promise<HeldSignIn> => ({ issuer, clientId: `studio-${client}`, clientSecret: `secret-${client}` });
		expect((await held.held(store, ask)).clientId).toBe('studio-1');
		client = 2;
		now = HELD_SIGN_IN_TTL_MS - 1;
		expect((await held.held(store, ask)).clientId).toBe('studio-1');
		now = HELD_SIGN_IN_TTL_MS;
		expect(await held.held(store, ask)).toEqual({ issuer, clientId: 'studio-2', clientSecret: 'secret-2' });

		// The store signs in somewhere else now. Another store that stays keeps the old issuer's answer
		// young, which must not keep this one there.
		now += HELD_SIGN_IN_TTL_MS / 2;
		await held.held(store2, ask);
		issuer = 'https://login.other.test';
		now += HELD_SIGN_IN_TTL_MS / 2;
		expect((await held.held(store, ask)).issuer).toBe('https://login.other.test');
		expect((await held.held(store2, ask)).issuer).toBe('https://login.manager.test');
	});

	it('two sign-ins for a scope with nothing held share one ask, scopes at one issuer share its secret, and a refusal drops only its own', async () => {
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
		const [a, b] = await Promise.all([held.held(store, ask), held.held(store, ask)]);
		expect(asks).toBe(1);
		expect(a).toEqual(b);
		// Another store at the same issuer asks once, and its new secret is the one both now hold.
		expect((await held.held(store2, ask)).clientSecret).toBe('secret-2');
		expect((await held.held(store, ask)).clientSecret).toBe('secret-2');

		await held.refused('https://login.manager.test', 'secret-1');
		expect((await held.held(store, ask)).clientSecret).toBe('secret-2');
		await held.refused('https://login.manager.test', 'secret-2');
		expect((await held.held(store, ask)).clientSecret).toBe('secret-3');
		expect((await held.held(store2, ask)).clientSecret).toBe('secret-3');
	});

	it('only an invalid_client answer from the token endpoint counts as the held client refused', () => {
		expect(clientRefused(new Error('token exchange failed (401): {"error":"invalid_client"}'))).toBe(true);
		expect(clientRefused(new Error('token exchange failed (400): {"error":"invalid_grant"}'))).toBe(false);
		expect(clientRefused(new Error('token exchange failed (503): invalid_client'))).toBe(false);
		expect(clientRefused(new Error('nonce mismatch'))).toBe(false);
	});
});

describe('HeldBuilderAnswers — the app\u2019s answer is kept at most its lifetime, and a failed ask lets nobody in (D-94)', () => {
	const scope = scopeId.parse('01J00000000000000000000001');
	const person = { scopeId: scope, issuer: 'https://login.manager.test', sub: 'owner-1' };

	it('keeps an answer for less than its lifetime, then asks again; a failed ask throws and is not kept', async () => {
		let now = 0;
		const held = new HeldBuilderAnswers(300_000, () => now);
		let asks = 0;
		const ask = async () => ({ allowed: ++asks === 1 });
		expect(await held.answer(person, ask)).toEqual({ allowed: true });
		now = 299_999;
		expect(await held.answer(person, ask)).toEqual({ allowed: true });
		now = 300_000;
		expect(await held.answer(person, ask)).toEqual({ allowed: false });
		expect(asks).toBe(2);
		// Expired, and the app does not answer: the throw reaches the caller, and no stale answer stands in.
		now = 600_000;
		await expect(held.answer(person, async () => { throw new Error('app down'); })).rejects.toThrow('app down');
		expect(await held.answer(person, ask)).toEqual({ allowed: false });
		expect(asks).toBe(3);
		// Another login for the same scope is its own answer.
		expect(await held.answer({ ...person, sub: 'owner-2' }, ask)).toEqual({ allowed: false });
		expect(asks).toBe(4);
	});

	it('keeps at most BUILDER_ANSWERS_MAX answers, the oldest going first', async () => {
		const held = new HeldBuilderAnswers(300_000, () => 0);
		let asks = 0;
		const ask = async () => (asks++, { allowed: true });
		for (let i = 0; i <= BUILDER_ANSWERS_MAX; i++) await held.answer({ ...person, sub: `p${i}` }, ask);
		await held.answer({ ...person, sub: `p${BUILDER_ANSWERS_MAX}` }, ask);
		expect(asks).toBe(BUILDER_ANSWERS_MAX + 1);
		await held.answer({ ...person, sub: 'p0' }, ask);
		expect(asks).toBe(BUILDER_ANSWERS_MAX + 2);
	});

	it('hands the app only an address the issuer verified', () => {
		expect(verifiedEmailOf({ email: 'a@b.test', emailVerified: true })).toBe('a@b.test');
		expect(verifiedEmailOf({ email: 'a@b.test', emailVerified: false })).toBeNull();
		expect(verifiedEmailOf({ email: 'a@b.test' })).toBeNull();
	});
});
