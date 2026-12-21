/**
 * D-88's gate (#3186), asked by the studio before a change it makes for a team: an agent turn, a
 * preview run, a production-data preview, a release and a new project. The control plane refuses a
 * team's own credential on its change routes; the studio reaches those routes as the platform, so it
 * asks `GET /tenants/:tenantId/billing/change-standing` instead and hands the person the plane's own
 * refusal (`forbidden`, reason `payment_required`). The agent asks it too, before it starts a build
 * it accepted (accepted-builds.ts), and holds the build while the team is refused.
 *
 * Fails open, as the plane's gate does: an answer that is not that refusal (the plane unreachable,
 * an older plane without the route, any other status) lets the change through. A team is never
 * refused because its standing could not be read.
 *
 * Held per isolate for `STANDING_TTL_MS`, as the membership read in teams.ts is: a turn is many
 * requests apart from the next, and a card added in Billing reaches the studio within that time.
 */
import type { ControlPlaneCall } from './studio-preview.js';

export const STANDING_TTL_MS = 60_000;

/** The reason the plane's refusal carries; a 403 without it is some other refusal, not this gate's. */
export const PAYMENT_REQUIRED_REASON = 'payment_required';

const standingCache = new Map<string, { refusal: { status: number; body: string } | null; until: number }>();

/** The plane's refusal of a change for `tenantId`, as a response to hand back, or null to go ahead. */
export async function paymentRefusal(cp: ControlPlaneCall, tenantId: string, now = Date.now()): Promise<Response | null> {
	const hit = standingCache.get(tenantId);
	const refusal = hit && hit.until > now ? hit.refusal : await readRefusal(cp, tenantId);
	if (!hit || hit.until <= now) standingCache.set(tenantId, { refusal, until: now + STANDING_TTL_MS });
	return refusal ? new Response(refusal.body, { status: refusal.status, headers: { 'content-type': 'application/problem+json' } }) : null;
}

/**
 * Why `tenantId`'s changes are paused, in the plane's own sentence, or null to go ahead: the same
 * read, cache and failing open as `paymentRefusal`. What an accepted build's start is held on
 * (accepted-builds.ts), and what its record says when it waits out its window.
 */
export async function paymentPause(cp: ControlPlaneCall, tenantId: string, now = Date.now()): Promise<string | null> {
	const refusal = await paymentRefusal(cp, tenantId, now);
	if (!refusal) return null;
	const { detail } = (await refusal.json()) as { detail?: unknown };
	return typeof detail === 'string' && detail ? detail : 'this team\u2019s changes are paused.';
}

async function readRefusal(cp: ControlPlaneCall, tenantId: string): Promise<{ status: number; body: string } | null> {
	try {
		const res = await cp(`/tenants/${encodeURIComponent(tenantId)}/billing/change-standing`);
		if (res.status !== 403) return null;
		const body = await res.text();
		const parsed = JSON.parse(body) as { reason?: unknown };
		return parsed.reason === PAYMENT_REQUIRED_REASON ? { status: res.status, body } : null;
	} catch {
		return null;
	}
}

/** Test seam: drop the isolate's cache. Never called by the worker. */
export function resetStandingCache(): void {
	standingCache.clear();
}
