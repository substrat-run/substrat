import { describe, expect, it } from 'vitest';
import { installedText, missingText, rememberBuilt, rememberedBuilt } from '../src/install.js';

describe('the studio’s install of a plugin (D-94)', () => {
	it('says where the installed plugin is, and when nobody can sign in there', () => {
		const done = { outcome: 'installed' as const, scopeId: 's', versionId: 'v2', seated: 'reconciled' as const, hostname: 'board.acme.test', signsIn: true };
		expect(installedText(done)).toBe('It is at board.acme.test. Sign in there as you did here.');
		expect(installedText({ ...done, signsIn: false })).toContain('no sign-in');
		expect(installedText({ ...done, hostname: null, signsIn: false })).toContain('no address');
		expect(installedText({ ...done, seated: 'pending' })).toContain('within a few minutes');
	});

	it('says what the team lacks and who adds it, and nothing when it has it all', () => {
		expect(missingText([])).toBeNull();
		expect(missingText(['invoicing', 'stickers'])).toMatch(/does not have invoicing, stickers yet.*Ask whoever runs the workspace/);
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
