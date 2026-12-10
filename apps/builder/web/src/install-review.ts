/**
 * What a person reads before they install the plugin they built (D-94): the control plane's install
 * review, in sentences, and against the version it replaces. Pure, so a test can hold it.
 *
 * The review is the plane's, shaped by `InstallReview` in control-plane-api and passed through the
 * studio untouched, so every field here is read as possibly absent. One the review could not read is
 * said to be unreadable, and one a version never declared is said to be unstated: neither may look
 * like "none".
 */

export interface ShownReview {
	vertical: string;
	version: { versionId: string; version: string };
	permissions?: {
		permissions?: { key: string; description: string }[];
		roles?: { key: string; permissions: string[] }[];
	} | null;
	ownerGrants?: string[] | null;
	migrations?: { moduleId: string; version: string; moves?: Record<string, string>; discards?: Record<string, string> }[] | null;
	apps?: { declared: boolean; named: { app: string; via: string[] }[] };
	outbound?: string[] | null;
	publicRead?: { maxBytes: number } | null;
	connectors?: { label: string; description: string }[] | null;
	unreadable?: string[];
}

/** The plane's answer to an install. `confirm` is sent back as it came once the person agrees. */
export type InstallAnswer =
	| { outcome: 'review'; review: ShownReview; replaces: ShownReview | null; confirm: { digest: string; promote: { base: string | null; digest: string } }; entitlements: string[] }
	| { outcome: 'installed'; scopeId: string; versionId: string; seated: 'reconciled' | 'pending'; hostname: string | null; signsIn: boolean };

export interface ReviewLine {
	text: string;
	/** Against the version it replaces: `new` is not in that one, `gone` only in that one. Absent on a first install. */
	change?: 'new' | 'gone';
	/** Something is lost or could not be shown: never one line among others. */
	warn?: true;
}

export interface ReviewSection {
	title: string;
	lines: ReviewLine[];
}

const NONE = 'Nothing.';
const UNREADABLE: ReviewLine = { text: 'This could not be read.', warn: true };
/** The fields the plane may name in `unreadable`, as a person reads them. One it adds later is shown by its own name. */
const FIELDS: Record<string, string> = {
	manifest: 'What it declares about itself',
	registry: 'What people can do in it',
	ownerGrants: 'What you can do in it as its owner',
	dependencies: 'Which apps it needs',
	outbound: 'Which web addresses it uses',
	publicRead: 'Whether it reads public web pages',
	connectors: 'Which services it connects to',
};

function linesOf(r: ShownReview): { title: string; lines: ReviewLine[] }[] {
	const keys = r.permissions?.permissions ?? null;
	const describe = (key: string): string => keys?.find((p) => p.key === key)?.description ?? key;
	const migrations = r.migrations ?? null;
	// A field that could not be read arrives as null too, which for these two otherwise means "declares none".
	const lost = (field: string): boolean => (r.unreadable ?? []).some((f) => f === field || f === 'manifest');
	const reaches: ReviewLine[] = r.outbound == null
		? [{ text: 'It was built without saying which web addresses it uses.', warn: true }]
		: r.outbound.map((host) => ({ text: host }));
	if (r.publicRead) reaches.push({ text: 'Any public web page, to read only.' });
	for (const c of r.connectors ?? []) reaches.push({ text: `${c.label}, once somebody connects it.` });
	return [
		{
			title: 'What people can do in it',
			lines: keys === null
				? [UNREADABLE]
				: keys.map((p) => {
					const roles = (r.permissions?.roles ?? []).filter((role) => role.permissions.includes(p.key)).map((role) => role.key);
					return { text: roles.length ? `${p.description} (${roles.join(', ')})` : p.description };
				}),
		},
		{ title: 'What you can do in it as its owner', lines: lost('ownerGrants') ? [UNREADABLE] : (r.ownerGrants ?? []).map((key) => ({ text: describe(key) })) },
		{ title: 'Which apps it uses', lines: lost('manifest') ? [UNREADABLE] : (r.apps?.named ?? []).map((a) => ({ text: a.app })) },
		{ title: 'What it reaches outside', lines: reaches },
		{
			title: 'What it changes in its own stored data',
			lines: migrations === null
				? [UNREADABLE]
				: migrations.flatMap((m): ReviewLine[] => [
					{ text: `${m.moduleId} ${m.version}` },
					...Object.entries(m.discards ?? {}).map(([target, reason]): ReviewLine => ({ text: `Deletes ${target}: ${reason}`, warn: true })),
					...Object.entries(m.moves ?? {}).map(([from, to]): ReviewLine => ({ text: `Moves ${from} to ${to}` })),
				]),
		},
	];
}

/** The review as sections of sentences, each line marked against the version it replaces. */
export function reviewSections(answer: Extract<InstallAnswer, { outcome: 'review' }>): ReviewSection[] {
	const before = answer.replaces ? linesOf(answer.replaces) : null;
	const sections = linesOf(answer.review).map(({ title, lines }, i): ReviewSection => {
		const was = before?.[i]?.lines;
		const marked = was
			? [
				...lines.map((l): ReviewLine => (was.some((w) => w.text === l.text) ? l : { ...l, change: 'new' })),
				// A migration the new version does not list is not undone by it, so it is not shown as gone.
				...(title === 'What it changes in its own stored data' ? [] : was.filter((w) => !lines.some((l) => l.text === w.text)).map((w): ReviewLine => ({ ...w, change: 'gone' }))),
			]
			: lines;
		return { title, lines: marked.length ? marked : [{ text: NONE }] };
	});
	if (answer.entitlements.length) {
		sections.push({ title: 'What it switches on for the whole team', lines: answer.entitlements.map((e) => ({ text: e })) });
	}
	const unreadable = answer.review.unreadable ?? [];
	if (unreadable.length) {
		sections.push({ title: 'What could not be shown', lines: unreadable.map((field) => ({ text: FIELDS[field] ?? field, warn: true })) });
	}
	return sections;
}

/** What an install ended in, as the person reads it. */
export function installedText(answer: Extract<InstallAnswer, { outcome: 'installed' }>): string {
	const where = answer.hostname
		? answer.signsIn
			? `It is at ${answer.hostname}. Sign in there as you did here.`
			: `It is at ${answer.hostname}, but no sign-in was set up for it. Ask whoever runs the app.`
		: 'It has no address of its own yet. Ask whoever runs the app.';
	return answer.seated === 'pending' ? `${where} The app it adds to takes it in within a few minutes.` : where;
}

/** The last version this page built of a project and did not install, so a reload can still offer it. */
export interface BuiltVersion {
	id: string;
	version: string;
}

interface KeyStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

const builtKey = (project: string): string => `substrat.studio.built:${project}`;

export function rememberBuilt(store: KeyStore | null, project: string, built: BuiltVersion | null): void {
	try {
		if (built) store?.setItem(builtKey(project), JSON.stringify(built));
		else store?.removeItem(builtKey(project));
	} catch {
		// A full or refused store remembers nothing: the person builds again after a reload.
	}
}

export function rememberedBuilt(store: KeyStore | null, project: string): BuiltVersion | null {
	try {
		const v = JSON.parse(store?.getItem(builtKey(project)) ?? 'null') as Partial<BuiltVersion> | null;
		return typeof v?.id === 'string' && typeof v.version === 'string' ? { id: v.id, version: v.version } : null;
	} catch {
		return null;
	}
}
