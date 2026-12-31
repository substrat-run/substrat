/**
 * The preview tab. Two hosts, two meanings of Run:
 *
 * - LOCAL (mode A): the studio starts and manages the generated app's two dev
 *   processes (API + web) on freshly allocated ports and wires the iframe to the
 *   reported URL. "running" is only shown once the web port has actually
 *   answered — the liveness rule, applied to the app itself.
 * - HOSTED (#2895): Run releases the saved revision onto the studio's preview
 *   slot and frames the slot's URL — the app on the stack it ships on, with no
 *   process in the sandbox to keep awake. A refusal is shown in its own words.
 *   The slot holds the project's sample world by default; "production data"
 *   (#3108) runs it on a copy of the installed app instead, offered only where
 *   the control plane would admit it, and saying why where it would not.
 *   A sample-data slot is signed into from "Sign in as…" (#3145): the frame is
 *   cross-site, so the app's own sign-in cannot reach the persona picker there.
 *
 * The manual URL field stays as an escape hatch for an app opened by address. The
 * hosted studio takes https alone, which is all its page may frame; the local one
 * also takes http, for an app the user runs in their own terminal.
 */
import { useEffect, useReducer, useRef, useState } from 'react';
import { api, type StudioDataPreview, type StudioPersona, type StudioPreview, type StudioPreviewBuilding } from './api.js';
import { retryWhileBusy } from './busy-retry.js';
import { openAddress } from './open-address.js';
import { PreviewFrame } from './PreviewFrame.js';
import { browserStore, followedBuild, followRemembered, type FollowedAt, type FollowedBuild } from './followed-build.js';

type DevState = 'stopped' | 'starting' | 'running' | 'error';

export function PreviewPane(props: { hosted: boolean; project: string }) {
	return props.hosted ? <HostedPreview project={props.project} /> : <LocalPreview />;
}

/** The address field both previews have: Enter opens what was typed, or says why it does not. */
function AddressField(props: { hosted: boolean; placeholder: string; onOpen: (url: string) => void; onRefused: (why: string | null) => void }) {
	const [typed, setTyped] = useState('');
	function open(): void {
		if (!typed.trim()) return;
		const address = openAddress(typed, { hosted: props.hosted, origin: window.location.origin });
		if ('refused' in address) props.onRefused(address.refused);
		else props.onOpen(address.url);
	}
	function type(text: string): void {
		setTyped(text);
		props.onRefused(null);
	}
	return <input value={typed} onChange={(e) => type(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && open()} placeholder={props.placeholder} />;
}

function LocalPreview() {
	const [state, setState] = useState<DevState>('stopped');
	const [url, setUrl] = useState<string | null>(null);
	const [log, setLog] = useState<string[]>([]);
	/** Why the address typed in the field was not opened. */
	const [refused, setRefused] = useState<string | null>(null);
	const [src, setSrc] = useState<string | null>(null);
	const [frame, reloadFrame] = useReducer((n: number) => n + 1, 0);
	const polling = useRef(false);

	async function refresh(): Promise<void> {
		const s = await api.devStatus().catch(() => null);
		if (!s) return;
		setState(s.state);
		setUrl(s.url);
		setLog(s.log);
		if (s.state === 'running' && s.url && !src) setSrc(s.url);
	}

	useEffect(() => {
		void refresh();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Poll while the app is coming up or running — status truth, not a timer
	// pretending to be progress.
	useEffect(() => {
		if (state !== 'starting' && state !== 'running') return;
		if (polling.current) return;
		polling.current = true;
		const t = setInterval(() => void refresh(), 2000);
		return () => {
			clearInterval(t);
			polling.current = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [state]);

	async function start(): Promise<void> {
		setState('starting');
		setSrc(null);
		await api.dev('start').catch(() => setState('error'));
		void refresh();
	}

	async function stop(): Promise<void> {
		await api.dev('stop').catch(() => undefined);
		setSrc(null);
		void refresh();
	}

	return (
		<div className="preview">
			<div className="preview-bar">
				{state === 'stopped' || state === 'error' ? (
					<button className="pill" onClick={() => void start()}>▶ Run</button>
				) : (
					<button className="pill" onClick={() => void stop()}>■ Stop</button>
				)}
				<span className={`badge ${state === 'running' ? 'ok' : state === 'error' ? 'bad' : 'warn'}`}>
					{state}
					{url ? ` · ${url}` : ''}
				</span>
				<AddressField hosted={false} placeholder="…or open a URL you started yourself" onOpen={setSrc} onRefused={setRefused} />
				{src && <button className="pill" onClick={reloadFrame}>reload</button>}
			</div>
			{refused && <pre className="dev-log" role="alert">{refused}</pre>}
			{state === 'error' && log.length > 0 && (
				<pre className="dev-log">{log.slice(-20).join('\n')}</pre>
			)}
			{src ? (
				<PreviewFrame key={frame} src={src} />
			) : (
				<div className="empty">
					{state === 'starting'
						? 'starting the app — waiting for the web port to answer…'
						: 'Run starts the app (API + web) with fresh ports; or paste a URL you started yourself'}
				</div>
			)}
		</div>
	);
}

type HostedState = 'idle' | 'building' | 'ready' | 'error';
/** Which slot Run deploys to: the sample world, or a copy of the installed app's data. */
type DataKind = 'sample' | 'production';

/** Where a Run on `kind`'s slot remembers the build it follows, so a reload picks it up (D-66). */
const runFollowedAt = (project: string, kind: DataKind): FollowedAt =>
	({ store: browserStore(), project, kind: kind === 'production' ? 'run-production' : 'run-sample' });

function HostedPreview(props: { project: string }) {
	const [kind, setKind] = useState<DataKind>('sample');
	const [state, setState] = useState<HostedState>('idle');
	const [url, setUrl] = useState<string | null>(null);
	const [note, setNote] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	/** What a Run is waiting for while another operation holds the project. */
	const [waiting, setWaiting] = useState<string | null>(null);
	/** Ends that wait: the person's "stop waiting", or the pane going away. */
	const waitAbort = useRef<AbortController | null>(null);
	useEffect(() => () => waitAbort.current?.abort(), []);
	/** Why the address typed in the field was not opened. */
	const [refused, setRefused] = useState<string | null>(null);
	const [src, setSrc] = useState<string | null>(null);
	const [frame, reloadFrame] = useReducer((n: number) => n + 1, 0);
	/** Each slot as last read or run, so switching kind shows that slot's app. */
	const slots = useRef<Record<DataKind, StudioPreview>>({ sample: { state: 'none' }, production: { state: 'none' } });
	/** Each slot's last Run failure, so switching away and back still shows it. */
	const failures = useRef<Record<DataKind, string | null>>({ sample: null, production: null });
	/** The kind on screen, for reads that land after the person has picked another. */
	const shown = useRef<DataKind>('sample');
	const [fork, setFork] = useState<StudioDataPreview['fork'] | null>(null);
	/** Set by Run: the tab's opening read must not land on top of a Run already under way. */
	const ran = useRef(false);
	/** The sample slot's people (#3145), and who the frame was last signed in as. */
	const [personas, setPersonas] = useState<StudioPersona[]>([]);
	const [signedInAs, setSignedInAs] = useState('');
	/** Why nobody is offered when the slot cannot hold a sign-in inside this frame. */
	const [personaNote, setPersonaNote] = useState<string | null>(null);
	/** The one-time sign-in URL the frame was pointed at: spent, so reload goes back to the app. */
	const entered = useRef<string | null>(null);

	function show(p: StudioPreview): void {
		setError(null);
		if (p.state !== 'ready') {
			setState('idle');
			setUrl(null);
			setSrc(null);
			setNote(null);
			return;
		}
		setState('ready');
		setUrl(p.url);
		setSrc(p.url);
		setNote(p.authNote ?? null);
		setSignedInAs('');
		// A re-run rebinds the same URL, so the frame is reloaded rather than left on the old version.
		reloadFrame();
	}

	// Who the sample slot can be signed in as: asked again whenever it is shown ready.
	useEffect(() => {
		setPersonas([]);
		setPersonaNote(null);
		if (kind !== 'sample' || state !== 'ready') return;
		void api.studioPersonas().then((r) => {
			setPersonas(r.personas);
			setPersonaNote(r.note ?? null);
			// The plane's note points at a sign-in this frame would drop: the stale note replaces it.
			if (r.note) setNote(null);
		}, () => undefined);
	}, [kind, state, url]);

	async function signInAs(sub: string): Promise<void> {
		setSignedInAs(sub);
		if (!sub) return;
		setError(null);
		try {
			const { url: enter } = await api.studioSignIn(sub);
			entered.current = enter;
			setSrc(enter);
			reloadFrame();
		} catch (e) {
			setSignedInAs('');
			setError((e as Error).message);
		}
	}

	function reload(): void {
		if (src && src === entered.current) setSrc(url);
		reloadFrame();
	}

	// A Run this project was following when the page went away, on either slot: picked up again, the
	// slot it was for shown, as the press that asked for it would have left it. The production slot's
	// wins when both were, since it is the one the person chose last to wait on a copy for.
	useEffect(() => {
		for (const k of ['production', 'sample'] as const) {
			const build = props.project ? followedBuild(runFollowedAt(props.project, k)) : null;
			if (!build) continue;
			setKind(k);
			shown.current = k;
			void run({ kind: k, build });
			return;
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		void api.studioPreview().then((p) => {
			slots.current.sample = p;
			if (!ran.current && shown.current === 'sample') show(p);
		}, () => undefined);
		void api.studioDataPreview().then(({ fork: f, ...p }) => {
			slots.current.production = p;
			setFork(f);
		}, () => setFork({ ok: false, reason: 'could not ask the control plane' }));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	function choose(next: DataKind): void {
		setKind(next);
		shown.current = next;
		show(slots.current[next]);
		const failed = failures.current[next];
		if (failed) {
			setState('error');
			setError(failed);
		}
	}

	/**
	 * Follow an accepted build of `running`'s slot until the worker has bound it, remembered so a
	 * reload picks it up (D-66). The version the last copy named goes back; the studio continues a
	 * copy only if it is this build's (#2450).
	 */
	const followRun = (running: DataKind, build: FollowedBuild, signal: AbortSignal) =>
		followRemembered<StudioPreview>(runFollowedAt(props.project, running), build, {
			read: (last) => running === 'production'
				? api.followStudioDataPreview(build.buildId, build.slug, last?.state === 'copying' ? last.versionId : null)
				: api.followStudioPreview(build.buildId, build.slug),
			signal,
		});

	async function run(resumed?: { kind: DataKind; build: FollowedBuild }): Promise<void> {
		ran.current = true;
		const running = resumed?.kind ?? kind;
		setState('building');
		setError(null);
		setNote(null);
		const abort = new AbortController();
		waitAbort.current = abort;
		try {
			const started = resumed
				? { state: 'building' as const, buildId: resumed.build.buildId, slug: resumed.build.slug }
				: await retryWhileBusy(
					(): Promise<StudioPreview | StudioPreviewBuilding> => {
						setWaiting(null);
						return running === 'production' ? api.runStudioDataPreview() : api.runStudioPreview();
					},
					{ onWait: setWaiting, signal: abort.signal },
				);
			// Accepted (the builder's STUDIO_ASYNC_BUILD): follow the build until the worker has bound it.
			const p = started.state === 'building'
				? await followRun(running, { buildId: started.buildId, slug: started.slug, acceptedAt: resumed?.build.acceptedAt ?? Date.now() }, abort.signal)
				: started;
			slots.current[running] = p;
			failures.current[running] = null;
			show(p);
		} catch (e) {
			// Stopped while waiting: nothing was started, so the slot is shown as it was.
			if (abort.signal.aborted) {
				show(slots.current[running]);
				return;
			}
			failures.current[running] = (e as Error).message;
			setState('error');
			setError((e as Error).message);
		} finally {
			if (waitAbort.current === abort) waitAbort.current = null;
			setWaiting(null);
		}
	}

	const busy = state === 'building';
	const blocked = kind === 'production' && fork?.ok !== true;
	const label =
		state === 'building' ? (waiting ? `waiting for ${waiting}…` : 'building and deploying') : state === 'ready' ? 'ready' : state === 'error' ? 'failed' : 'not running';
	return (
		<div className="preview">
			<div className="preview-bar">
				<select value={kind} disabled={busy} onChange={(e) => choose(e.target.value as DataKind)} aria-label="preview data">
					<option value="sample">Sample data</option>
					<option value="production" disabled={fork?.ok !== true} title={fork && !fork.ok ? fork.reason : undefined}>
						Production data{fork && !fork.ok ? ` (unavailable: ${fork.reason})` : ''}
					</option>
				</select>
				<button className="pill" disabled={busy || blocked} onClick={() => void run()}>
					{busy ? '… Running' : state === 'ready' ? '↻ Run again' : '▶ Run'}
				</button>
				<span className={`badge ${state === 'ready' ? 'ok' : state === 'error' ? 'bad' : 'warn'}`}>{label}</span>
				{waiting && <button className="pill" onClick={() => waitAbort.current?.abort()}>stop waiting</button>}
				{personas.length > 0 && (
					<select value={signedInAs} disabled={busy} onChange={(e) => void signInAs(e.target.value)} aria-label="sign in as">
						<option value="">Sign in as…</option>
						{personas.map((p) => (
							<option key={p.sub} value={p.sub}>
								{p.name}
								{(p.note ?? p.role) ? ` · ${p.note ?? p.role}` : ''}
							</option>
						))}
					</select>
				)}
				{url && (
					<a className="pill" href={url} target="_blank" rel="noreferrer">
						open in new tab
					</a>
				)}
				<AddressField hosted={true} placeholder="…or open a URL yourself" onOpen={setSrc} onRefused={setRefused} />
				{src && <button className="pill" onClick={reload}>reload</button>}
			</div>
			{personaNote && <pre className="dev-log note">{personaNote}</pre>}
			{error && <pre className="dev-log" role="alert">{error}</pre>}
			{refused && <pre className="dev-log" role="alert">{refused}</pre>}
			{/* The plane's sign-in note describes the picker page; once "Sign in as…" is up, the menu says it. */}
			{note && personas.length === 0 && <pre className="dev-log note">{note}</pre>}
			{/* Why production data is unavailable, only while it is the one chosen; the option's label says it, since a disabled option cannot be chosen to show this. */}
			{kind === 'production' && fork && !fork.ok && <pre className="dev-log note">Production data: {fork.reason}</pre>}
			{src ? (
				<PreviewFrame key={frame} src={src} />
			) : (
				<div className="empty">
					{busy
						? kind === 'production'
							? 'copying the installed app\'s data and deploying the saved source onto it — this takes a few minutes…'
							: 'building the saved source and deploying it to this project\'s preview — this takes a few minutes…'
						: kind === 'production'
							? 'Run deploys the saved source onto a private copy of the installed app\'s data; you sign in with the app\'s own login'
							: 'Run deploys the saved source to a private preview of this project, with its sample data and people to sign in as'}
				</div>
			)}
		</div>
	);
}
