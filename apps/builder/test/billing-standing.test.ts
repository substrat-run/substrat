import { beforeEach, describe, expect, it } from 'vitest';
import { paymentPause, paymentRefusal, resetStandingCache, STANDING_TTL_MS } from '../src/billing-standing.js';

/**
 * D-88's gate as the studio asks it (#3186): the plane's refusal is handed on as it came, and any
 * other answer lets the change through, since a team is never refused on a standing nobody read.
 */
describe('paymentRefusal', () => {
	beforeEach(() => resetStandingCache());

	const refusal = JSON.stringify({ type: 'https://substrat.net/errors/forbidden', status: 403, reason: 'payment_required', detail: 'add a card in Billing' });
	const answering = (status: number, body: string) => {
		const calls: string[] = [];
		const cp = async (path: string) => {
			calls.push(path);
			return new Response(body, { status, headers: { 'content-type': 'application/problem+json' } });
		};
		return { cp, calls };
	};

	it("hands on the plane's refusal, and asks again only once the standing has aged", async () => {
		const { cp, calls } = answering(403, refusal);
		const res = await paymentRefusal(cp, 'team-a', 0);
		expect(res?.status).toBe(403);
		expect(res?.headers.get('content-type')).toBe('application/problem+json');
		expect(await res?.json()).toMatchObject({ reason: 'payment_required', detail: 'add a card in Billing' });
		expect(calls).toEqual(['/tenants/team-a/billing/change-standing']);
		expect(await paymentRefusal(cp, 'team-a', STANDING_TTL_MS - 1)).not.toBeNull();
		expect(calls).toHaveLength(1);
		await paymentRefusal(cp, 'team-a', STANDING_TTL_MS);
		expect(calls).toHaveLength(2);
	});

	it.each([
		['an open team', 200, JSON.stringify({ open: true })],
		['another refusal', 403, JSON.stringify({ status: 403, detail: 'forbidden' })],
		['a plane without the route', 404, ''],
		['a failing plane', 500, 'not json'],
	])('lets the change through for %s', async (_, status, body) => {
		expect(await paymentRefusal(answering(status, body).cp, 'team-a', 0)).toBeNull();
	});

	it("names the plane's own sentence for a pause, and nothing for an open team", async () => {
		expect(await paymentPause(answering(403, refusal).cp, 'team-a', 0)).toBe('add a card in Billing');
		resetStandingCache();
		expect(await paymentPause(answering(200, JSON.stringify({ open: true })).cp, 'team-a', 0)).toBeNull();
	});

	it('lets the change through when the plane cannot be reached', async () => {
		expect(await paymentRefusal(async () => { throw new Error('unreachable'); }, 'team-a', 0)).toBeNull();
	});
});
