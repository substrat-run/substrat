/**
 * The studio's sign-in at the issuer a scope of an app signs in at (D-94).
 *
 * A person with only a sign-in at an app signs in to the studio with it, for one scope of it (in the
 * case D-94 decided, their own store). The platform registered the studio as a client at that
 * issuer, keyed by the tenant, and hands the studio the issuer, the client and a secret for a scope
 * (`POST /internal/builder/studio-sign-in`, `studioSignInFor` in control-plane-api). This file is
 * the studio's half of that round:
 *
 * - **The held sign-in** (`HeldSignIns`): every answer from the control plane carries a NEW secret,
 *   which ends the one before it. So the tenant's one `BuilderAgent` keeps the answer, per issuer,
 *   with which issuer each scope signs in at, and asks again when it holds none for the scope, the
 *   issuer refused the one it held, or the scope last asked `HELD_SIGN_IN_TTL_MS` ago. That age is
 *   what recovers a client the issuer no longer knows (any reap of a tenant's scope deletes it): the
 *   issuer stops such a round at its own page, so no refusal ever reaches the studio. It also moves a
 *   scope that signs in somewhere else now. Asks run one at a time, and each first reads again what
 *   the one before it kept, so two sign-ins for one scope share an ask. Scopes at one issuer share
 *   its one secret. Two first sign-ins for two scopes at once still ask twice, and the first of them
 *   then fails once and is asked again.
 * - **The flow** (`mintTenantFlow`/`readTenantFlow`): the issuer sends the browser back to the same
 *   `/api/auth/callback` a platform sign-in uses (the issuer registers that one path for the
 *   studio's hostname). Beside oidc-rp's own flow cookie, a tenant sign-in sets a second one naming
 *   the tenant, the scope and the round's `state`, and the callback takes the round as the scope's
 *   only when the `state` the issuer sent back matches. Signed, so a browser cannot name another, and
 *   bound to the state, so one left over from an abandoned round never takes over a platform
 *   sign-in.
 * - **The person** (`mintTenantPerson`/`verifyTenantPerson`): who signed in, as a cookie of its
 *   own, signed with a key DERIVED from the session secret under a label of its own. A platform
 *   session is any token that secret signs with a `sub`, and its `sub` is a platform login the
 *   studio looks up teams for; a person's `sub` is a login at the tenant's issuer, which must never
 *   be read as one. With a separate key neither token verifies as the other, whatever claims it
 *   carries.
 *
 * Signing in admits nobody. Who may build for the scope is the app's answer to
 * `@substrat/studio.builder@1` (`HeldBuilderAnswers`), and one it lets build gets the scope's own
 * studio (scope-studio.ts). Behind `STUDIO_TENANT_SIGN_IN=on`, unset in every
 * environment, with the control plane's setting of the same name.
 */
import { signEphemeral, verifyEphemeral, type OidcEnv } from '@substrat-run/oidc-rp';
import type { StudioBuilderResponse } from '@substrat-run/control-plane-api';
import { scopeId as scopeIdSchema, tenantId as tenantIdSchema, type ScopeId, type TenantId } from '@substrat-run/contracts';

/** What the control plane answers for a scope: the issuer, the studio's client there and its secret. */
export interface HeldSignIn {
	issuer: string;
	clientId: string;
	clientSecret: string;
}

/** The tenant flow's cookie, beside oidc-rp's own `sb_oidc_flow`. */
export const TENANT_FLOW_COOKIE = 'sb_studio_tenant_flow';
/** The signed-in tenant person's cookie. Never `sb_session`, which names a platform login. */
export const TENANT_PERSON_COOKIE = 'sb_studio_person';
/** oidc-rp's flow lifetime: the round has to finish inside it anyway. */
export const TENANT_FLOW_MAXAGE = 600;
/** How long a person stays signed in. Who may build is asked again at most every 300 s (D-94) once that is built. */
export const TENANT_PERSON_MAXAGE = 12 * 3600;

const PERSON_KEY_LABEL = 'substrat studio: a person signed in at a tenant issuer (D-94) v1';

/**
 * The env a scope's round runs against: the platform's own, with the issuer and the studio's client
 * at it in place of the platform's, and no alternate issuer. The issuer registers the client for
 * `client_secret_post`, oidc-rp's default.
 */
export function tenantOidcEnv(env: OidcEnv, held: HeldSignIn): OidcEnv {
	return {
		SESSION_SECRET: env.SESSION_SECRET,
		...(env.BASE_URL ? { BASE_URL: env.BASE_URL } : {}),
		OIDC_ISSUER: held.issuer,
		OIDC_CLIENT_ID: held.clientId,
		OIDC_CLIENT_SECRET: held.clientSecret,
	};
}

/** The scope a sign-in is for: a scope of an app of the tenant. */
export interface SignInScope {
	tenantId: TenantId;
	scopeId: ScopeId;
}

export async function mintTenantFlow(env: OidcEnv, scope: SignInScope, oidcFlow: string): Promise<string> {
	const state = (await verifyEphemeral(env, oidcFlow))?.s;
	if (typeof state !== 'string') throw new Error('the login flow carries no state');
	return signEphemeral(env, { tf: scope.tenantId, sc: scope.scopeId, s: state }, TENANT_FLOW_MAXAGE);
}

/** The scope a callback's round is for, or null when it is not such a round: no cookie, a bad one, or another round's. */
export async function readTenantFlow(env: OidcEnv, cookie: string | undefined, state: string | null): Promise<SignInScope | null> {
	if (!cookie || !state) return null;
	const claims = await verifyEphemeral(env, cookie);
	if (!claims || claims.s !== state) return null;
	const tenant = tenantIdSchema.safeParse(claims.tf);
	const scope = scopeIdSchema.safeParse(claims.sc);
	return tenant.success && scope.success ? { tenantId: tenant.data, scopeId: scope.data } : null;
}

/** Who signed in at a scope's issuer: the tenant, the scope, the issuer and the login there. Not a platform login. */
export interface TenantPerson {
	tenantId: TenantId;
	scopeId: ScopeId;
	issuer: string;
	sub: string;
	email?: string;
	emailVerified?: boolean;
}

async function personKeyEnv(env: OidcEnv): Promise<OidcEnv> {
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const derived = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(PERSON_KEY_LABEL)));
	return { ...env, SESSION_SECRET: [...derived].map((b) => b.toString(16).padStart(2, '0')).join('') };
}

export async function mintTenantPerson(env: OidcEnv, person: TenantPerson): Promise<string> {
	return signEphemeral(
		await personKeyEnv(env),
		{
			tp: person.tenantId,
			sp: person.scopeId,
			iss_: person.issuer,
			ps: person.sub,
			...(person.email ? { email: person.email } : {}),
			...(person.emailVerified !== undefined ? { email_verified: person.emailVerified } : {}),
		},
		TENANT_PERSON_MAXAGE,
	);
}

export async function verifyTenantPerson(env: OidcEnv, token: string | undefined): Promise<TenantPerson | null> {
	if (!token) return null;
	const claims = await verifyEphemeral(await personKeyEnv(env), token);
	if (!claims || typeof claims.exp !== 'number') return null;
	const tenant = tenantIdSchema.safeParse(claims.tp);
	const scope = scopeIdSchema.safeParse(claims.sp);
	if (!tenant.success || !scope.success || typeof claims.iss_ !== 'string' || typeof claims.ps !== 'string' || claims.ps === '') return null;
	return {
		tenantId: tenant.data,
		scopeId: scope.data,
		issuer: claims.iss_,
		sub: claims.ps,
		...(typeof claims.email === 'string' ? { email: claims.email } : {}),
		...(typeof claims.email_verified === 'boolean' ? { emailVerified: claims.email_verified } : {}),
	};
}

/** Where a tenant's held sign-in is kept: its `BuilderAgent`'s storage. */
export interface HeldSignInStorage {
	get<T>(key: string): Promise<T | undefined>;
	put<T>(key: string, value: T): Promise<void>;
	delete(key: string): Promise<boolean>;
}

/** How long a held answer is used before the control plane is asked again. */
export const HELD_SIGN_IN_TTL_MS = 10 * 60_000;

/** Where a scope signs in, and when it asked. The issuer's own answer is never older: every ask writes both. */
type ScopeIssuer = { issuer: string; askedAt: number };

const scopeKey = (scope: ScopeId) => `studio-sign-in:scope:${scope}`;
const issuerKey = (issuer: string) => `studio-sign-in:issuer:${issuer}`;

/**
 * One tenant's held sign-ins, in that tenant's one object: per issuer, with the issuer each scope
 * signs in at and when it asked. `held` answers the kept one for a scope until that is too old, or
 * asks the control plane; asks run one at a time, and each reads again first. `refused` drops an
 * issuer's kept secret only if it is still the one the issuer refused, so a newer one is never
 * dropped.
 */
export class HeldSignIns {
	#queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly storage: HeldSignInStorage,
		private readonly now: () => number = Date.now,
	) {}

	async held(scope: ScopeId, ask: () => Promise<HeldSignIn>): Promise<HeldSignIn> {
		const kept = await this.#kept(scope);
		if (kept) return kept;
		const run = this.#queue.then(async () => {
			const again = await this.#kept(scope);
			if (again) return again;
			const fresh = await ask();
			await this.storage.put(issuerKey(fresh.issuer), fresh);
			await this.storage.put<ScopeIssuer>(scopeKey(scope), { issuer: fresh.issuer, askedAt: this.now() });
			return fresh;
		});
		this.#queue = run.catch(() => undefined);
		return run;
	}

	async refused(issuer: string, clientSecret: string): Promise<void> {
		const kept = await this.storage.get<HeldSignIn>(issuerKey(issuer));
		if (kept?.clientSecret === clientSecret) await this.storage.delete(issuerKey(issuer));
	}

	async #kept(scope: ScopeId): Promise<HeldSignIn | undefined> {
		const at = await this.storage.get<ScopeIssuer>(scopeKey(scope));
		if (!at || this.now() - at.askedAt >= HELD_SIGN_IN_TTL_MS) return undefined;
		return this.storage.get<HeldSignIn>(issuerKey(at.issuer));
	}
}

/** The app's answer to whether a login may build for a scope (D-94), as the studio keeps it. */
export interface BuilderAnswer {
	allowed: boolean;
	reason?: 'not_offered';
	/** D-94: the studio's credential for this login's pushes to the scope. Never sent to the browser. */
	pushToken?: string;
	/** What an allowed login builds for, absent from a plane of before it was told. */
	place?: StudioBuilderResponse['place'];
}

/** The most answers one tenant's object keeps; the oldest goes first. Losing one costs one ask. */
export const BUILDER_ANSWERS_MAX = 512;

/**
 * One tenant's kept answers to `@substrat/studio.builder@1`, per scope and login, in memory: each
 * kept at most `ttlMs` (the contract's 300 seconds), then asked again. An ask that fails is thrown,
 * never turned into a kept answer, so a caller lets nobody in on it, and an expired answer is
 * never used in its place: when the app does not answer, nobody is let in. Held in memory rather
 * than storage, so nothing accumulates; an evicted object only asks again.
 */
export class HeldBuilderAnswers {
	readonly #kept = new Map<string, { answer: BuilderAnswer; at: number }>();

	constructor(
		private readonly ttlMs: number,
		private readonly now: () => number = Date.now,
	) {}

	async answer(person: Pick<TenantPerson, 'scopeId' | 'issuer' | 'sub'>, ask: () => Promise<BuilderAnswer>): Promise<BuilderAnswer> {
		const key = JSON.stringify([person.scopeId, person.issuer, person.sub]);
		const kept = this.#kept.get(key);
		if (kept && this.now() - kept.at < this.ttlMs) return kept.answer;
		this.#kept.delete(key);
		const answer = await ask();
		this.#kept.set(key, { answer, at: this.now() });
		if (this.#kept.size > BUILDER_ANSWERS_MAX) this.#kept.delete(this.#kept.keys().next().value!);
		return answer;
	}
}

/** The address a person's issuer verified for them, or null: what the app may match on. */
export function verifiedEmailOf(person: Pick<TenantPerson, 'email' | 'emailVerified'>): string | null {
	return person.emailVerified === true && person.email ? person.email : null;
}

/** Whether a failed round failed because the issuer refused the held client or its secret (a 400 or 401 `invalid_client`). */
export function clientRefused(error: unknown): boolean {
	return error instanceof Error && /^token exchange failed \((400|401)\)/.test(error.message) && error.message.includes('invalid_client');
}

/** A failed round's reason, for the studio's log line only: never shown to the person. */
export function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
