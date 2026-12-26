/**
 * Client for the studio API. Types come from the real packages (type-only, so
 * nothing server-side lands in the bundle) — the UI renders the same
 * `BuildEvent` union the terminal does (§5.2: the union is the boundary).
 */
import type { BuildEvent, PlanAssumption } from '@substrat-run/builder-generator';
import type { InstallAnswer } from './install.js';
import type { GateRun } from '@substrat-run/builder-workspace';
import type { ReleaseProgress } from './release-follow.js';

export type { BuildEvent, GateRun, PlanAssumption };

/** What **Build release** was answered: the version built, or the build the plane accepted to follow. */
export type ReleaseStarted =
	| { release: { id: string; admission: string } }
	| { accepted: { buildId: string; slug: string } };

/** Derived from the event union so the UI cannot drift from the server's ladder. */
export type BuildPhase = Extract<BuildEvent, { type: 'phase' }>['phase'];

export interface ProjectInfo {
	id: string;
	name: string;
	slug?: string;
	repository?: { kind: 'github' | 'artifacts' };
	nameSource: 'auto' | 'ai' | 'user';
	dir: string;
	createdAt: string;
	updatedAt: string;
}

/**
 * A chat of the current project — a conversation on a branch of its own (src/chats.ts).
 * `status` is `empty` before its first commit, `merged` while the base has its last one.
 */
export interface ChatInfo {
	id: string;
	title: string;
	branch: string;
	status: 'empty' | 'unmerged' | 'merged';
	updatedAt: string;
	/** A GitHub project's: where a pull request into the base is opened. */
	compareUrl?: string;
}

export interface ChatsInfo {
	current: string;
	/** The branch a chat merges into, and a release builds. */
	base: string;
	/** `studio`: the studio merges. `pull-request`: GitHub does, through a PR. */
	merge: 'studio' | 'pull-request';
	chats: ChatInfo[];
}

/** GET/POST /api/preview — the worker's answer (src/studio-preview.ts). */
export type StudioPreview =
	| { state: 'none' }
	| { state: 'ready'; url: string; versionId: string; reused: boolean; built?: boolean; authNote?: string };

/** Run's answer while the build the plane accepted for it runs (STUDIO_ASYNC_BUILD): the build to follow. */
export type StudioPreviewBuilding = { state: 'building'; buildId: string; slug: string };

/** GET /api/preview/data — the production-data slot, and whether Run may make one (#3108). */
export type StudioDataPreview = StudioPreview & { fork: { ok: true } | { ok: false; reason: string } };

/** GET /api/preview/personas — who the seeded slot can be signed in as (#3145). */
export interface StudioPersona {
	sub: string;
	name: string;
	role?: string;
	note?: string;
}

export interface SessionInfo {
	sourceProjects?: boolean;
	root: string;
	vertical: string;
	project: Pick<ProjectInfo, 'id' | 'name' | 'nameSource'>;
	/** The hosted studio's current chat and the base it merges into; the local server has neither. */
	chat?: Pick<ChatInfo, 'id' | 'title' | 'branch'>;
	base?: string;
	/** 'project' = the vertical is its own git repo (§4.6); 'scoped' = legacy demos/*. */
	repoMode: 'project' | 'scoped';
	/** The build-phase ladder position — a workspace fact, computed server-side
	 * (interview: no spec/concept.md; scaffold: no src/module.ts yet; iterate).
	 * Null from the hosted host before the project's first turn. */
	phase: BuildPhase | null;
	modelSpec: string;
	endpoint?: string;
	endpointSource?: string;
	modelError: string | null;
	envFiles: string[];
	busy: boolean;
	turns: number;
	foreign: string[];
	mode: string;
}

export interface ProviderEntry {
	name: string;
	kind: 'direct' | 'compatible';
	hosting: { vendor: string; location: string; host: string; dataNote: string };
	/**
	 * `missing` names the variables this environment actually lacks — the endpoint as
	 * well as the key, and `envVar` alone can name a secret that is already set.
	 */
	credential: { envVar: string | null; set: boolean; missing: string[] };
	listable: boolean;
	suggested: string[];
	/** The `<provider>:auto` pair — fast (interview) + strong (build) — when declared. */
	pair?: { fast: string; strong: string };
}

/** A team (= tenant, dashboard-teams.md) the signed-in user builds for. */
export interface TeamInfo {
	id: string;
	slug: string;
	name: string;
}

export interface MeInfo {
	email: string | null;
	/** Platform staff (vs a team's builder) — drives the studio-wide usage tab. */
	staff: boolean;
	teams: TeamInfo[];
	/**
	 * D-94: the person builds for one scope of an app and is a member of no team: `teams` is the one
	 * tenant holding the scope. Their projects are plugins of `app`, which they build and install here.
	 */
	place?: { scopeId: string; app: string };
}

/**
 * The team every API call acts in — hosted mode only. `App` pins it after
 * `/api/me` resolves (from the URL's team slug); the local server (mode A) has
 * no teams, so it stays null there and requests carry no header.
 */
let teamId: string | null = null;
export function setApiTeam(id: string | null): void {
	teamId = id;
}

/** All studio calls go through here: `fetch` + the team-selection header. */
function f(input: string, init?: RequestInit): Promise<Response> {
	if (!teamId) return window.fetch(input, init);
	const headers = new Headers(init?.headers);
	headers.set('x-substrat-tenant', teamId);
	return window.fetch(input, { ...init, headers });
}

/** A refused call: the sentence as the message, with the status and body it came in. */
export class ApiError extends Error {
	constructor(message: string, readonly status: number, readonly body: unknown) {
		super(message);
	}
}

/**
 * What a failed response says: the problem's `detail`. A 500 carries none (nobody reviewed the
 * throw), and the sentence shown for it has always been `internal error`, so that stays.
 */
export function refusalSentence(res: Response, body: object | null): string {
	return (body as { detail?: string } | null)?.detail ?? (res.status === 500 ? 'internal error' : `HTTP ${res.status}`);
}

async function j<T>(res: Response): Promise<T> {
	const body = (await res.json()) as T & { detail?: string };
	if (!res.ok) throw new ApiError(refusalSentence(res, body), res.status, body);
	return body;
}

/** GET /api/snapshot — the working tree as one object (see api.snapshot). */
export interface WorkspaceSnapshotInfo {
	dir: string;
	generatedAt: string;
	files: Record<string, string>;
	/** Present in the tree but not in `files` (binary or oversize). */
	skipped: string[];
}

export interface UsageDay {
	date: string;
	input: number;
	output: number;
}

export interface UsageByProject {
	projectId: string;
	input: number;
	output: number;
	turns: number;
}

export interface UsageByModel {
	/** Normalized `provider:modelId`; null for entries recorded before the model dimension existed. */
	model: string | null;
	input: number;
	output: number;
	/** Cache slices of `input`, when the provider reported them (0 otherwise). Optional: older API responses predate them. */
	cacheRead?: number;
	cacheWrite?: number;
	/** USD decimal strings; null when the model has no rate card entry. */
	listUsd: string | null;
	billedUsd: string | null;
}

export interface UsageReport {
	totals: { input: number; output: number };
	daily: UsageDay[];
	byProject: UsageByProject[];
	byModel: UsageByModel[];
	cost: { listUsd: string; billedUsd: string; unpricedTokens: number };
	markupPercent: number;
	windowDays: number;
	generatedAt: string;
}

export const api = {
	/**
	 * Who am I + which teams. Null means "no team scoping here": the local
	 * server (mode A) has no such route and 404s. Anything else non-OK is a
	 * real error (a hosted studio that cannot resolve memberships must say so,
	 * not quietly behave like local mode and then 400 on every call).
	 */
	me: async (): Promise<MeInfo | null> => {
		const r = await f('/api/me');
		if (r.status === 404) return null;
		return j<MeInfo>(r);
	},
	session: () => f('/api/session').then((r) => j<SessionInfo>(r)),
	usage: () => f('/api/usage').then((r) => j<UsageReport>(r)),
	providers: () => f('/api/providers').then((r) => j<ProviderEntry[]>(r)),
	models: (provider: string) =>
		f(`/api/models?provider=${encodeURIComponent(provider)}`).then((r) =>
			j<{ models: string[] }>(r),
		),
	setModel: (spec: string) =>
		f('/api/model', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ spec }),
		}).then((r) => j<{ spec: string; endpoint?: string }>(r)),
	history: () =>
		f('/api/history').then((r) => j<Array<{ role: 'user' | 'assistant'; text: string }>>(r)),
	projects: () =>
		f('/api/projects').then((r) => j<{ current: string; projects: ProjectInfo[] }>(r)),
	createProject: (name?: string, source?: { slug?: string; repository?: { kind: 'github'; owner: string; repo: string; branch: string; directory: string } }) =>
		f('/api/projects', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name, ...source }),
		}).then((r) => j<ProjectInfo>(r)),
	verticals: () => f('/api/verticals').then((r) => j<{ entries: Array<{ slug: string; name: string }> }>(r)),
	/**
	 * A release of the base branch: the version, once built while the request waits, or the build
	 * the plane accepted (202, with the builder's `STUDIO_ASYNC_BUILD` on), which the caller follows
	 * with `releaseProgress` (release-follow.ts).
	 */
	buildRelease: async (version: string): Promise<ReleaseStarted> => {
		const r = await f('/api/release', {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version }),
		});
		if (r.status === 202) {
			const { buildId, slug } = await j<{ buildId: string; slug: string }>(r);
			return { accepted: { buildId, slug } };
		}
		return { release: await j<{ id: string; admission: string }>(r) };
	},
	/**
	 * Install a built version of the open plugin for the person's place (D-94). Without `review`, or
	 * with one that no longer holds, the answer is the review to confirm and nothing was installed.
	 */
	installPlugin: (versionId: string, review?: Extract<InstallAnswer, { outcome: 'review' }>['confirm']) =>
		f('/api/studio/install', {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionId, ...(review ? { review } : {}) }),
		}).then((r) => j<InstallAnswer>(r)),
	/** Where an accepted release has got to; the slug is the one its 202 answered. */
	releaseProgress: (buildId: string, slug: string) =>
		f(`/api/release/${encodeURIComponent(buildId)}?slug=${encodeURIComponent(slug)}`).then((r) => j<ReleaseProgress>(r)),
	selectProject: (id: string) =>
		f('/api/projects/select', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id }),
		}).then((r) => j<ProjectInfo>(r)),
	removeProject: (id: string) =>
		f('/api/projects/remove', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id }),
		}).then((r) => j<{ removed: string; current: string | null }>(r)),
	/** Null where the host has no chats (the local server): one conversation per project there. */
	chats: async (): Promise<ChatsInfo | null> => {
		const r = await f('/api/chats');
		if (r.status === 404) return null;
		return j<ChatsInfo>(r);
	},
	newChat: () => f('/api/chats', { method: 'POST' }).then((r) => j<ChatInfo>(r)),
	selectChat: (id: string) =>
		f('/api/chats/select', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id }),
		}).then((r) => j<ChatInfo>(r)),
	removeChat: (id: string) =>
		f('/api/chats/remove', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id }),
		}).then((r) => j<{ removed: string; current: string }>(r)),
	/** Merge the current chat into the base. Minutes when the base moved: the gates run first. */
	mergeChat: () =>
		f('/api/chats/merge', { method: 'POST' }).then((r) =>
			j<{ how: 'fast-forward' | 'merge' | 'up-to-date'; revision: string; base: string }>(r),
		),
	renameProject: (name: string) =>
		f('/api/project', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name }),
		}).then((r) => j<ProjectInfo>(r)),
	/**
	 * The whole working tree in one response (path → content, relative to the
	 * vertical dir) — the container-free read path. Null when the host has no
	 * snapshot to give (pre-first-commit project, or an older server): callers
	 * fall back to the per-directory `files`/`file` endpoints.
	 */
	snapshot: async (): Promise<WorkspaceSnapshotInfo | null> => {
		const r = await f('/api/snapshot');
		if (!r.ok) return null;
		return (await r.json()) as WorkspaceSnapshotInfo;
	},
	files: (path: string) =>
		f(`/api/files?path=${encodeURIComponent(path)}`).then((r) => j<{ entries: string[] }>(r)),
	file: (path: string) =>
		f(`/api/file?path=${encodeURIComponent(path)}`).then((r) => j<{ content: string }>(r)),
	saveFile: (path: string, content: string) =>
		f('/api/file', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ path, content }),
		}).then((r) => j<{ ok: boolean }>(r)),
	gates: () => f('/api/gates', { method: 'POST' }).then((r) => j<GateRun>(r)),
	abort: () => f('/api/abort', { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
	devStatus: () =>
		f('/api/dev').then((r) =>
			j<{
				state: 'stopped' | 'starting' | 'running' | 'error';
				url: string | null;
				apiPort: number | null;
				webPort: number | null;
				log: string[];
			}>(r),
		),
	/** Hosted Run (#2895): the studio's preview slot as it stands. */
	studioPreview: () => f('/api/preview').then((r) => j<StudioPreview>(r)),
	/** Release the saved revision onto the slot. Minutes: it is a full build. */
	runStudioPreview: () => f('/api/preview', { method: 'POST' }).then((r) => j<StudioPreview | StudioPreviewBuilding>(r)),
	/** Where a Run's accepted build has got to; once published, the slot the worker bound it to. */
	followStudioPreview: (buildId: string, slug: string) =>
		f(`/api/preview/follow/${encodeURIComponent(buildId)}`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug }),
		}).then((r) => j<ReleaseProgress<StudioPreview>>(r)),
	/** A preview over a copy of the installed app's data, as the signed-in person (#3108). */
	studioDataPreview: () => f('/api/preview/data').then((r) => j<StudioDataPreview>(r)),
	runStudioDataPreview: () => f('/api/preview/data', { method: 'POST' }).then((r) => j<StudioPreview | StudioPreviewBuilding>(r)),
	/** Where a production-data Run's accepted build has got to; once published, the slot copied as the person. */
	followStudioDataPreview: (buildId: string, slug: string, copying: string | null) =>
		f(`/api/preview/data/follow/${encodeURIComponent(buildId)}`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, copying }),
		}).then((r) => j<ReleaseProgress<StudioPreview>>(r)),
	/** The seeded slot's people, and a one-time URL that signs the frame in as one of them (#3145). */
	studioPersonas: () => f('/api/preview/personas').then((r) => j<{ personas: StudioPersona[]; note?: string }>(r)),
	studioSignIn: (sub: string) =>
		f('/api/preview/sign-in', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ sub }),
		}).then((r) => j<{ url: string }>(r)),
	dev: (action: 'start' | 'stop') =>
		f('/api/dev', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ action }),
		}).then((r) => j<{ state: string }>(r)),
	metric: (data: Record<string, unknown>) =>
		f('/api/metrics', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(data),
		}).catch(() => undefined),
};

/**
 * Run a turn, invoking `onEvent` for each NDJSON line as it arrives.
 * The stream is the DO-WebSocket analog (§7.1); on Cloudflare this function is
 * the only thing that changes shape.
 */
export async function streamTurn(
	message: string,
	onEvent: (e: BuildEvent) => void,
	/** Called on EVERY received chunk, heartbeats included — the liveness signal.
	 * Events prove progress; activity only proves the request is still alive. */
	onActivity?: () => void,
): Promise<void> {
	const res = await f('/api/turn', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ message }),
	});
	if (!res.ok || !res.body) {
		const body = (await res.json().catch(() => ({}))) as { detail?: string };
		throw new Error(refusalSentence(res, body));
	}
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		onActivity?.();
		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split('\n');
		buffer = lines.pop() ?? '';
		for (const line of lines) {
			if (line.trim()) onEvent(JSON.parse(line) as BuildEvent);
		}
	}
	if (buffer.trim()) onEvent(JSON.parse(buffer) as BuildEvent);
}
