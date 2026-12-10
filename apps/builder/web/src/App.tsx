/**
 * The studio shell, per the design handoff: 56px top bar (strata glyph, title,
 * project slug, repo badge, model chip), 360px chat, tab pills
 * Preview · Code · Database · Gates.
 *
 * Database is present but disabled: it needs restored-snapshot support
 * (preview-and-snapshots.md) that the platform has not built yet — a visible
 * disabled tab is honest, an absent one hides the roadmap and a fake one lies.
 * Same for "Create preview PR", which needs the push seam.
 */
import { Badge, Button } from '@substrat-run/ui';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, setApiTeam, streamTurn, type BuildPhase, type MeInfo, type PlanAssumption, type SessionInfo, type TeamInfo } from './api.js';
import { appendEvent, Chat, type ChatItem } from './Chat.js';
import { ChatBar } from './ChatBar.js';
import { CodePane } from './CodePane.js';
import { ConceptPane } from './ConceptPane.js';
import { GatesPane } from './GatesPane.js';
import { ModelPane } from './ModelPane.js';
import { ModelPicker } from './ModelPicker.js';
import { PreviewPane } from './PreviewPane.js';
import { ProjectMenu } from './ProjectMenu.js';
import { rememberedTeam, rememberTeam, TeamMenu } from './TeamMenu.js';
import { UsagePane } from './UsagePane.js';

// Only a person building for one place installs from here (D-94): nobody else loads its elements.
// A tab opened before a deploy asks for a file that is gone, and an unhandled failure here blanks the studio.
const InstallDialog = lazy(() => import('./InstallDialog.js').then((m) => ({ default: m.InstallDialog }), () => ({ default: StudioMoved })));

function StudioMoved(props: { onClose: () => void }) {
	return (
		<div className="picker-backdrop" onClick={props.onClose}>
			<div className="picker prompt-dialog" role="alertdialog" aria-label="The studio was updated" onClick={(e) => e.stopPropagation()}>
				<h2>The studio was updated</h2>
				<p>Reload the page to build and install. Your work is saved.</p>
				<div className="prompt-actions">
					<button className="pill" onClick={props.onClose}>Close</button>
					<button className="primary" onClick={() => window.location.reload()}>Reload</button>
				</div>
			</div>
		</div>
	);
}

type Tab = 'preview' | 'concept' | 'model' | 'code' | 'database' | 'gates' | 'usage';

const PHASE_STEPS: readonly { key: BuildPhase; label: string; hint: string }[] = [
	{ key: 'interview', label: 'Interview', hint: 'No approved concept yet — the model asks, one question at a time' },
	{ key: 'model', label: 'Model', hint: 'Concept approved (spec/concept.md) — next, the declared model (spec/model.ts)' },
	{ key: 'scenario', label: 'Tests', hint: 'Model declared — next, the scenario tests, written before the code they judge' },
	{ key: 'scaffold', label: 'Build', hint: 'Tests written (test/scenario.test.ts) — next, the first build' },
	{ key: 'iterate', label: 'Iterate', hint: 'The module exists — extending against the approved concept' },
];

/**
 * The build-phase ladder, as a stepper. Renders ONLY server-derived state
 * (workspace facts: spec/concept.md, src/module.ts) — the same facts that
 * decide which skills the model carries, so what the user sees IS what the
 * generator is loaded for.
 */
function PhaseStepper(props: { phase: BuildPhase }) {
	const cur = PHASE_STEPS.findIndex((s) => s.key === props.phase);
	return (
		<div className="phase-stepper" role="group" aria-label="build phase">
			{PHASE_STEPS.map((s, i) => (
				<span
					key={s.key}
					title={s.hint}
					className={`phase-step ${i < cur ? 'done' : ''} ${i === cur ? 'current' : ''}`}
				>
					{i < cur ? '✓ ' : ''}{s.label}
				</span>
			))}
		</div>
	);
}

/**
 * The builder mark (logo/builder-mark-*.svg), inlined so the hammer head themes
 * itself: brand-600 in light, brand-400 in dark — the exact colors of the two
 * shipped variants — via one CSS variable instead of an image swap. The amber
 * handle is --layer-vertical in both themes, as in the source files.
 */
function BuilderMark(props: { size?: number }) {
	const s = props.size ?? 22;
	return (
		<svg viewBox="0 0 48 48" width={s} height={s} aria-hidden>
			<g transform="rotate(30 24 24)">
				<rect x="10" y="7" width="28" height="10" rx="3" fill="var(--mark-head)" />
				<rect x="20" y="16" width="8" height="5" fill="var(--mark-head)" />
				<rect x="21" y="19" width="6" height="24" rx="3" fill="var(--layer-vertical)" />
			</g>
		</svg>
	);
}

function toggleTheme(): void {
	const next = document.documentElement.dataset['theme'] === 'dark' ? 'light' : 'dark';
	document.documentElement.dataset['theme'] = next;
	document.documentElement.classList.toggle('wa-dark', next === 'dark');
	localStorage.setItem('builder-theme', next);
}

export function App() {
	/**
	 * Team resolution (hosted mode): undefined = resolving, null = the local
	 * server (mode A — no teams, no header), an object = hosted with the
	 * memberships listed. Resolved BEFORE any project/session call so every
	 * request carries the right `x-substrat-tenant` from the first fetch.
	 */
	const [me, setMe] = useState<MeInfo | null | undefined>(undefined);
	const [team, setTeam] = useState<TeamInfo | null>(null);
	const [meError, setMeError] = useState<string | null>(null);
	const [session, setSession] = useState<SessionInfo | null>(null);
	// The ladder position shown by the stepper. Sourced ONLY from server truth:
	// the session payload at load, then `phase` events during turns — never
	// inferred client-side, so the stepper cannot show a state that isn't real.
	const [phase, setPhase] = useState<BuildPhase | null>(null);
	const [items, setItems] = useState<ChatItem[]>([]);
	const [busy, setBusy] = useState(false);
	const [chosenTab, setTab] = useState<Tab>('preview');
	// A plugin built for one place has no preview (scope-studio.ts), so its studio opens on the concept.
	const tab: Tab = me?.place && chosenTab === 'preview' ? 'concept' : chosenTab;
	const [pickerOpen, setPickerOpen] = useState(false);
	const [installing, setInstalling] = useState(false);
	const [refreshKey, setRefreshKey] = useState(0);
	/** Assumption chips the builder tapped — applied later as ONE follow-up turn. */
	const [queued, setQueued] = useState<PlanAssumption[]>([]);

	/**
	 * Liveness: `lastActivity` is bumped by every received chunk (heartbeats
	 * included). While busy, a 1s ticker measures real silence — the indicator
	 * animates only while the request is demonstrably alive, and switches to a
	 * measured "no signal for Ns" once it is not. Nothing here is a fake timer:
	 * the elapsed number is the one thing a timer can honestly report.
	 */
	const lastActivity = useRef(Date.now());
	const [silentForS, setSilentForS] = useState(0);
	const [workLabel, setWorkLabel] = useState('working');
	useEffect(() => {
		if (!busy) return;
		const t = setInterval(
			() => setSilentForS(Math.floor((Date.now() - lastActivity.current) / 1000)),
			1000,
		);
		return () => clearInterval(t);
	}, [busy]);

	function toggleChip(a: PlanAssumption): void {
		setQueued((q) => {
			const on = q.some((x) => x.id === a.id);
			void api.metric({
				kind: on ? 'assumption-untap' : 'assumption-tap',
				id: a.id,
				category: a.category,
				reversalCost: a.reversalCost,
			});
			return on ? q.filter((x) => x.id !== a.id) : [...q, a];
		});
	}

	function applyQueued(): void {
		if (queued.length === 0) return;
		const message =
			'Apply these queued plan alternatives (one edit pass, keep everything else as built):\n' +
			queued.map((a) => `- ${a.alternative} (instead of: ${a.assumption})`).join('\n');
		setQueued([]);
		void send(message);
	}

	function dismissQueued(): void {
		for (const a of queued) void api.metric({ kind: 'assumption-dismiss', id: a.id, category: a.category });
		setQueued([]);
	}

	const refreshSession = useCallback(() => {
		void api.session().then(
			(s) => {
				setSession(s);
				setPhase(s.phase);
			},
			() => setSession(null),
		);
	}, []);

	/** Full reload: session + persisted history. Runs at boot (resume — "pick up
	 * where we were") and after a project switch/create/rename. */
	const reloadProject = useCallback(() => {
		refreshSession();
		void api.history().then((h) =>
			setItems(h.map((t) => ({ kind: t.role, text: t.text }) as ChatItem)),
		);
		setQueued([]);
		setRefreshKey((k) => k + 1);
	}, [refreshSession]);

	// Boot: resolve teams first. The URL's first segment is the team slug
	// (dashboard-style: /<team-slug>); an absent or unknown slug falls back to
	// the remembered team, then the first membership, and the URL is rewritten
	// to match — so a pasted link always lands in the team it names.
	useEffect(() => {
		void api.me().then(
			(m) => {
				setMe(m);
				if (!m || m.teams.length === 0) return; // local mode, or no memberships
				const slugInUrl = window.location.pathname.split('/').filter(Boolean)[0];
				const picked =
					m.teams.find((t) => t.slug === slugInUrl) ??
					m.teams.find((t) => t.id === rememberedTeam()) ??
					m.teams[0]!;
				if (picked.slug !== slugInUrl) window.history.replaceState(null, '', `/${picked.slug}`);
				rememberTeam(picked.id);
				setApiTeam(picked.id);
				setTeam(picked);
			},
			(e) => setMeError(e instanceof Error ? e.message : String(e)),
		);
	}, []);

	// Load the project only once the scope is settled — local mode (me === null)
	// or a pinned team. Before that, any /api call would race the team header.
	const scoped = me === null || team !== null;
	useEffect(() => {
		if (scoped) reloadProject();
	}, [scoped, reloadProject]);

	async function send(message: string): Promise<void> {
		setBusy(true);
		setItems((it) => [...it, { kind: 'user', text: message }]);
		lastActivity.current = Date.now();
		setSilentForS(0);
		setWorkLabel('working');
		// The server always emits a `gates` event at the end of a turn — even when
		// the generator failed — so a stream that closes without one died early.
		let sawGates = false;
		try {
			await streamTurn(
				message,
				(e) => {
					// Phase events feed the stepper, not the transcript — a line per
					// turn start would be noise; the stepper is the visualization.
					if (e.type === 'phase') {
						setPhase(e.phase);
						// The model is done and waits on the builder, so put it in front of them.
						if (e.phase === 'scenario') setTab('model');
						return;
					}
					// The panes re-read on this key; mid-turn is the point of the event.
					if (e.type === 'workspace-updated' || e.type === 'commit') {
						setRefreshKey((k) => k + 1);
						if (e.type === 'workspace-updated') return;
					}
					if (e.type === 'gates') sawGates = true;
					// The moment the interview lands the concept, show it — this is the
					// document the whole interview exists to produce.
					if (e.type === 'file-written' && e.path.endsWith('spec/concept.md')) {
						setTab('concept');
					}
					if (e.type === 'thinking') setWorkLabel('thinking');
					else if (e.type === 'tool-call') setWorkLabel(`${e.tool}: ${e.summary.slice(0, 60)}`);
					else if (e.type === 'file-written') setWorkLabel(`writing ${e.path}`);
					else if (e.type === 'check') setWorkLabel(`gate: ${e.result.name}`);
					setItems((it) => appendEvent(it, e));
				},
				() => {
					lastActivity.current = Date.now();
				},
			);
			if (!sawGates) {
				setItems((it) => [
					...it,
					{
						kind: 'event',
						e: {
							type: 'error',
							message:
								'The stream ended before the turn completed. The server may still be finishing it — the result will be in the project on the next turn; nothing is lost (every turn commits).',
							fatal: false,
						},
					},
				]);
			}
		} catch (e) {
			setItems((it) => [
				...it,
				{
					kind: 'event',
					e: {
						type: 'error',
						message: `Connection lost mid-turn: ${(e as Error).message}. The server keeps running the turn and commits it; re-send only if the next session state shows no result.`,
						fatal: true,
					},
				},
			]);
		} finally {
			setBusy(false);
			setRefreshKey((k) => k + 1);
			refreshSession();
		}
	}

	const provider = session?.modelSpec.split(':')[0] ?? '';
	const slug = session?.vertical.split('/').pop() ?? '…';

	// Hosted-mode dead ends, honestly stated: a membership lookup that failed is
	// an error (NOT silently treated as local mode), and an account with no team
	// yet has nowhere to build — teams are created in the dashboard.
	if (meError) {
		return (
			<div className="app">
				<div className="note">Could not resolve your teams: {meError}. Reload to retry.</div>
			</div>
		);
	}
	if (me && me.teams.length === 0) {
		return (
			<div className="app">
				<div className="note">
					Your account has no team yet. Create one in the dashboard, then come back — builder
					projects live in a team.
				</div>
			</div>
		);
	}

	return (
		<div className="app">
			<header className="header">
				<BuilderMark />
				<h1>
					<span className="wm-builder">Builder</span> <span className="wm-studio">Studio</span>
				</h1>
				{me && team && (
					<>
						<span className="sep">·</span>
						{me.place ? <span className="slug" title={`Plugins of ${me.place.app}, for your place`}>{team.name}</span> : <TeamMenu teams={me.teams} current={team} busy={busy} />}
					</>
				)}
				<span className="sep">·</span>
				{session ? (
					<ProjectMenu
						name={session.project.name}
						project={session.project.id}
						sourceProjects={session.sourceProjects ?? false}
						place={me?.place !== undefined}
						dir={session.vertical}
						base={session.base}
						busy={busy}
						onChanged={reloadProject}
					/>
				) : (
					<span className="slug mono">{slug}</span>
				)}
				{session && (
					<Badge status={session.repoMode === 'project' ? 'brand' : 'warning'} dot={false}>
						{session.repoMode === 'project' ? `own repo · ${session.chat?.branch ?? 'main'}` : 'scoped · monorepo'}
					</Badge>
				)}
				{phase && <PhaseStepper phase={phase} />}
				{session?.modelError && <Badge status="danger">model unavailable</Badge>}
				<span className="spacer" />
				<button className="icon-btn" onClick={toggleTheme} title="Toggle light/dark theme">◐</button>
				{me?.place ? (
					<Button size="sm" disabled={busy || !session} onClick={() => setInstalling(true)}>Build and install…</Button>
				) : (
					<span title="Requires the push seam (self-serve-deploy.md) — not wired yet">
						<Button size="sm" disabled>Create preview PR</Button>
					</span>
				)}
			</header>

			{session && session.foreign.length > 0 && (
				<div className="note">
					{session.foreign.length} uncommitted file(s) outside {session.vertical} — left alone;
					commits are scoped to the app
				</div>
			)}

			<div className="main">
				<div className="chat-col">
					<ChatBar busy={busy} refreshKey={refreshKey} onChanged={reloadProject} />
					{/* Post-build apply: queued chips become one follow-up edit turn.
					    Dismissible; never blocks; generation never waited on it. */}
					{!busy && queued.length > 0 && (
						<div className="apply-bar">
							<span>
								{queued.length} change{queued.length === 1 ? '' : 's'} queued
							</span>
							<Button size="sm" onClick={applyQueued}>Apply</Button>
							<Button size="sm" variant="ghost" onClick={dismissQueued}>Dismiss</Button>
						</div>
					)}
					<Chat
						items={items}
						busy={busy}
						phase={phase}
						liveness={{ label: workLabel, silentForS }}
						queued={queued}
						vertical={session?.vertical ?? null}
						model={session?.modelSpec ?? '…'}
						modelTitle={session ? `${provider} · ${session.endpoint ?? 'default endpoint'}` : undefined}
						onOpenPicker={() => setPickerOpen(true)}
						onToggleChip={toggleChip}
						onSend={(m) => void send(m)}
						onAbort={() =>
							void api.abort().catch((e: Error) => {
								// A stop that did nothing must say so — the turn is still running.
								setItems((it) => [
									...it,
									{
										kind: 'event',
										e: { type: 'error', message: `Stop failed: ${e.message}`, fatal: false },
									},
								]);
							})
						}
					/>
				</div>
				<div className="right-col">
					<nav className="tabs">
						{!me?.place && (
							<button className={tab === 'preview' ? 'active' : ''} onClick={() => setTab('preview')}>
								Preview
							</button>
						)}
						<button className={tab === 'concept' ? 'active' : ''} onClick={() => setTab('concept')}>
							Concept
						</button>
						<button className={tab === 'model' ? 'active' : ''} onClick={() => setTab('model')}>
							Model
						</button>
						<button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
							Code
						</button>
						<button
							disabled
							title="Requires restored-snapshot support (preview-and-snapshots.md) — not built yet"
						>
							Database
						</button>
						<button className={tab === 'gates' ? 'active' : ''} onClick={() => setTab('gates')}>
							Gates
						</button>
						{/* Studio-wide spend (cross-team until metering is per-team), so staff
						    only; local mode (me null) is single-operator and keeps it. */}
						{me?.staff !== false && (
							<button className={tab === 'usage' ? 'active' : ''} onClick={() => setTab('usage')}>
								Usage
							</button>
						)}
					</nav>
					<div className="pane">
						{tab === 'preview' && (
							// Keyed to the project, so a switch never frames the previous project's slot.
							<PreviewPane key={session?.project.id ?? ''} project={session?.project.id ?? ''} hosted={session?.sourceProjects ?? false} />
						)}
						{tab === 'concept' && session && (
							<ConceptPane vertical={session.vertical} refreshKey={refreshKey} />
						)}
						{tab === 'model' && session && (
							<ModelPane
								vertical={session.vertical}
								title={session.project.name}
								refreshKey={refreshKey}
							/>
						)}
						{tab === 'code' && session && (
							<CodePane vertical={session.vertical} refreshKey={refreshKey} />
						)}
						{tab === 'gates' && <GatesPane />}
						{tab === 'usage' && <UsagePane />}
					</div>
				</div>
			</div>

			{installing && me?.place && session && (
				<Suspense fallback={null}><InstallDialog
					key={session.project.id}
					project={session.project.id}
					name={session.project.name}
					app={me.place.app}
					base={session.base ?? 'main'}
					onClose={() => setInstalling(false)}
				/></Suspense>
			)}

			{pickerOpen && session && (
				<ModelPicker
					current={session.modelSpec}
					onPicked={() => {
						setPickerOpen(false);
						refreshSession();
					}}
					onClose={() => setPickerOpen(false)}
				/>
			)}
		</div>
	);
}
