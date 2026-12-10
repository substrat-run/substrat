import { describe, expect, it } from 'vitest';
import { installedText, rememberBuilt, rememberedBuilt, reviewSections, type InstallAnswer, type ShownReview } from '../src/install-review.js';

/**
 * D-94: what a person reads before they confirm an install. A field the plane could not read, or a
 * loss of data, shown as nothing would be a confirmation of something nobody saw.
 */

const review = (over: Partial<ShownReview> = {}): ShownReview => ({
	vertical: 'acme/board',
	version: { versionId: 'v2', version: '1.1.0' },
	permissions: {
		permissions: [{ key: 'board:read', description: 'See the board' }, { key: 'board:write', description: 'Move an order' }],
		roles: [{ key: 'owner', permissions: ['board:read', 'board:write'] }, { key: 'viewer', permissions: ['board:read'] }],
	},
	ownerGrants: ['board:write'],
	migrations: [{ moduleId: '@acme/board', version: '0001-init' }],
	apps: { declared: true, named: [{ app: 'acme/shop', via: ['calls'] }] },
	outbound: [],
	unreadable: [],
	...over,
});
const asked = (over: Partial<Extract<InstallAnswer, { outcome: 'review' }>> = {}): Extract<InstallAnswer, { outcome: 'review' }> => ({
	outcome: 'review', review: review(), replaces: null, confirm: { digest: 'd', promote: { base: null, digest: 'p' } }, entitlements: [], ...over,
});
const section = (answer: Extract<InstallAnswer, { outcome: 'review' }>, title: RegExp) => reviewSections(answer).find((s) => title.test(s.title))?.lines;

describe('the install review a person confirms (D-94)', () => {
	it('says in the plugin’s own words who can do what, what its owner gets, what it uses and that it reaches nothing', () => {
		expect(section(asked(), /people can do/)).toEqual([{ text: 'See the board (owner, viewer)' }, { text: 'Move an order (owner)' }]);
		expect(section(asked(), /as its owner/)).toEqual([{ text: 'Move an order' }]);
		expect(section(asked(), /Which apps/)).toEqual([{ text: 'acme/shop' }]);
		expect(section(asked(), /reaches outside/)).toEqual([{ text: 'Nothing.' }]);
		expect(section(asked(), /switches on/)).toBeUndefined();
	});

	it('never shows what could not be read, or was never stated, as nothing', () => {
		const answer = asked({ review: review({ permissions: null, migrations: null, outbound: null, unreadable: ['connectors'] }), entitlements: ['model:strong'] });
		for (const title of [/people can do/, /stored data/, /reaches outside/]) {
			expect(section(answer, title)).toEqual([expect.objectContaining({ warn: true })]);
		}
		expect(section(answer, /could not be shown/)).toEqual([{ text: 'Which services it connects to', warn: true }]);
		// An unreadable field arrives as null, as one that declares none does.
		const lost = asked({ review: review({ ownerGrants: null, apps: { declared: false, named: [] }, unreadable: ['manifest'] }) });
		for (const title of [/as its owner/, /Which apps/]) expect(section(lost, title)).toEqual([expect.objectContaining({ warn: true })]);
		expect(section(asked({ review: review({ ownerGrants: null }) }), /as its owner/)).toEqual([{ text: 'Nothing.' }]);
		expect(section(answer, /switches on/)).toEqual([{ text: 'model:strong' }]);
	});

	it('marks what is new and what is gone against the version it replaces, and names each loss of data', () => {
		const answer = asked({
			replaces: review({ outbound: ['old.example'], permissions: { permissions: [{ key: 'board:read', description: 'See the board' }], roles: [{ key: 'owner', permissions: ['board:read'] }, { key: 'viewer', permissions: ['board:read'] }] } }),
			review: review({ outbound: ['new.example'], migrations: [{ moduleId: '@acme/board', version: '0002-drop', discards: { notes: 'no longer used' } }] }),
		});
		expect(section(answer, /reaches outside/)).toEqual([{ text: 'new.example', change: 'new' }, { text: 'old.example', change: 'gone' }]);
		expect(section(answer, /people can do/)).toEqual([{ text: 'See the board (owner, viewer)' }, { text: 'Move an order (owner)', change: 'new' }]);
		// The earlier migration stays applied, so it is not shown as gone.
		expect(section(answer, /stored data/)).toEqual([
			{ text: '@acme/board 0002-drop', change: 'new' },
			{ text: 'Deletes notes: no longer used', warn: true, change: 'new' },
		]);
	});

	it('says where the installed plugin is, and when nobody can sign in there', () => {
		const done = { outcome: 'installed' as const, scopeId: 's', versionId: 'v2', seated: 'reconciled' as const, hostname: 'board.acme.test', signsIn: true };
		expect(installedText(done)).toBe('It is at board.acme.test. Sign in there as you did here.');
		expect(installedText({ ...done, signsIn: false })).toContain('no sign-in');
		expect(installedText({ ...done, hostname: null, signsIn: false })).toContain('no address');
		expect(installedText({ ...done, seated: 'pending' })).toContain('within a few minutes');
	});

	it('remembers a built version per project until it is installed, and reads nothing from a broken entry', () => {
		const kept = new Map<string, string>();
		const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
		rememberBuilt(store, 'p1', { id: 'v2', version: '1.1.0' });
		expect(rememberedBuilt(store, 'p1')).toEqual({ id: 'v2', version: '1.1.0' });
		expect(rememberedBuilt(store, 'p2')).toBeNull();
		rememberBuilt(store, 'p1', null);
		expect(rememberedBuilt(store, 'p1')).toBeNull();
		for (const key of ['{', '{"id":1}']) {
			kept.set('substrat.studio.built:p1', key);
			expect(rememberedBuilt(store, 'p1')).toBeNull();
		}
		expect(rememberedBuilt(null, 'p1')).toBeNull();
	});
});
