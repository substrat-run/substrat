/**
 * The studio's sign-in at the issuer a tenant's people sign in at (D-94).
 *
 * A person with only a sign-in at a tenant's app signs in to the studio with it. The platform
 * registered the studio as a client at that issuer, keyed by the tenant, and hands the studio the
 * issuer, the client and a secret (`POST /internal/builder/studio-sign-in`, `studioSignInFor` in
 * control-plane-api). This file is the studio's half of that round:
 *
 * - **The held sign-in** (`HeldSignIns`): every answer from the control plane carries a NEW secret,
 *   which ends the one before it. So the tenant's one `BuilderAgent` keeps the answer and asks
 *   again only when it holds none or the issuer refused the one it held, and two sign-ins that
 *   start together share one ask. Otherwise the second would end the secret the first is about to
 *   use.
 * - **The flow** (`mintTenantFlow`/`readTenantFlow`): the issuer sends the browser back to the same
 *   `/api/auth/callback` a platform sign-in uses (the issuer registers that one path for the
 *   studio's hostname). Beside oidc-rp's own flow cookie, a tenant sign-in sets a second one naming
 *   the tenant and the round's `state`, and the callback takes the round as the tenant's only when
 *   the `state` the issuer sent back matches. Signed, so a browser cannot name another tenant, and
 *   bound to the state, so one left over from an abandoned round never takes over a platform
 *   sign-in.
 * - **The person** (`mintTenantPerson`/`verifyTenantPerson`): who signed in, as a cookie of its
 *   own, signed with a key DERIVED from the session secret under a label of its own. A platform
 *   session is any token that secret signs with a `sub`, and its `sub` is a platform login the
 *   studio looks up teams for; a person's `sub` is a login at the tenant's issuer, which must never
 *   be read as one. With a separate key neither token verifies as the other, whatever claims it
 *   carries.
 *
 * Signing in admits nobody yet. Who may build is the tenant's people app's answer (K-63's person
 * contract) and its authors' role, which come next; until then the studio tells such a person
 * that building with this sign-in is not open. Behind `STUDIO_TENANT_SIGN_IN=on`, unset in every
 * environment, with the control plane's setting of the same name.
 */
import { signEphemeral, verifyEphemeral, type OidcEnv } from '@substrat-run/oidc-rp';
import { tenantId as tenantIdSchema, type TenantId } from '@substrat-run/contracts';

/** What the control plane answers for a tenant: the issuer, the studio's client there and its secret. */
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
 * The env a tenant round runs against: the platform's own, with the issuer and the studio's client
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

export async function mintTenantFlow(env: OidcEnv, tenant: TenantId, oidcFlow: string): Promise<string> {
	const state = (await verifyEphemeral(env, oidcFlow))?.s;
	if (typeof state !== 'string') throw new Error('the login flow carries no state');
	return signEphemeral(env, { tf: tenant, s: state }, TENANT_FLOW_MAXAGE);
}

/** The tenant a callback's round belongs to, or null when it is not a tenant round: no cookie, a bad one, or another round's. */
export async function readTenantFlow(env: OidcEnv, cookie: string | undefined, state: string | null): Promise<TenantId | null> {
	if (!cookie || !state) return null;
	const claims = await verifyEphemeral(env, cookie);
	if (!claims || claims.s !== state) return null;
	const parsed = tenantIdSchema.safeParse(claims.tf);
	return parsed.success ? parsed.data : null;
}

/** Who signed in at a tenant's issuer: the tenant, the issuer and the login there. Not a platform login. */
export interface TenantPerson {
	tenantId: TenantId;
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
	if (!tenant.success || typeof claims.iss_ !== 'string' || typeof claims.ps !== 'string' || claims.ps === '') return null;
	return {
		tenantId: tenant.data,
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

const HELD_KEY = 'studio-sign-in';

/**
 * One tenant's held sign-in, in that tenant's one object. `held` answers the kept one, or asks the
 * control plane when there is none; two callers that find none share the one ask. `refused` drops
 * the kept one only if it is still the secret the issuer refused, so a newer one is never dropped.
 */
export class HeldSignIns {
	#asking: Promise<HeldSignIn> | null = null;

	constructor(private readonly storage: HeldSignInStorage) {}

	async held(ask: () => Promise<HeldSignIn>): Promise<HeldSignIn> {
		const kept = await this.storage.get<HeldSignIn>(HELD_KEY);
		if (kept) return kept;
		this.#asking ??= (async () => {
			try {
				const fresh = await ask();
				await this.storage.put(HELD_KEY, fresh);
				return fresh;
			} finally {
				this.#asking = null;
			}
		})();
		return this.#asking;
	}

	async refused(clientSecret: string): Promise<void> {
		const kept = await this.storage.get<HeldSignIn>(HELD_KEY);
		if (kept?.clientSecret === clientSecret) await this.storage.delete(HELD_KEY);
	}
}

/** Whether a failed round failed because the issuer refused the held client or its secret (a 400 or 401 `invalid_client`). */
export function clientRefused(error: unknown): boolean {
	return error instanceof Error && /^token exchange failed \((400|401)\)/.test(error.message) && error.message.includes('invalid_client');
}

/** A failed round's reason, for the studio's log line only: never shown to the person. */
export function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
