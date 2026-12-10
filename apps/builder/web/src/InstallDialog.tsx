/**
 * Build and install, for a person building for one place (D-94): build what is on the base branch,
 * read what the built version does, and confirm it. The control plane installs nothing without the
 * review this dialog shows, and answers a newer one when the version or what runs today has changed,
 * so a confirmation is always of what is on the screen.
 */
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { browserStore } from './followed-build.js';
import { installedText, rememberBuilt, rememberedBuilt, reviewSections, type BuiltVersion, type InstallAnswer } from './install-review.js';

export function InstallDialog(props: { project: string; name: string; app: string; base: string; onClose: () => void }) {
	const [version, setVersion] = useState('1.0.0');
	const [built, setBuilt] = useState<BuiltVersion | null>(() => rememberedBuilt(browserStore(), props.project));
	const [answer, setAnswer] = useState<InstallAnswer | null>(null);
	const [changed, setChanged] = useState(false);
	const [working, setWorking] = useState<'building' | 'reading' | 'installing' | null>(null);
	const [error, setError] = useState('');

	async function act(doing: NonNullable<typeof working>, run: () => Promise<void>): Promise<void> {
		if (working) return;
		setWorking(doing);
		setError('');
		try {
			await run();
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setWorking(null);
		}
	}
	const read = (of: BuiltVersion) => act('reading', async () => { setChanged(false); setAnswer(await api.installPlugin(of.id)); });
	const build = () => act('building', async () => {
		const started = await api.buildRelease(version.trim());
		// A build for one place is waited for (scope-studio.ts), so there is never one to follow.
		if (!('release' in started)) throw new Error('the build was accepted but not finished; build it again in a moment');
		const next = { id: started.release.id, version: version.trim() };
		rememberBuilt(browserStore(), props.project, next);
		setBuilt(next);
	});
	const confirm = () => act('installing', async () => {
		if (!built || answer?.outcome !== 'review') return;
		const next = await api.installPlugin(built.id, answer.confirm);
		setChanged(next.outcome === 'review');
		setAnswer(next);
		if (next.outcome === 'installed') rememberBuilt(browserStore(), props.project, null);
	});
	useEffect(() => {
		if (built && !answer) void read(built);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [built]);

	const close = () => !working && props.onClose();
	const review = answer?.outcome === 'review' ? answer : null;
	return (
		<div className="picker-backdrop" onClick={close}>
			<div className="picker prompt-dialog install-dialog" role="dialog" aria-label="Build and install" onClick={(e) => e.stopPropagation()}>
				{answer?.outcome === 'installed' ? (
					<>
						<h2>“{props.name}” is installed</h2>
						<p role="status">{installedText(answer)}</p>
						{answer.hostname && <p><a href={`https://${answer.hostname}`} target="_blank" rel="noreferrer">Open it ↗</a></p>}
					</>
				) : built ? (
					<>
						<h2>Install “{props.name}” {built.version}?</h2>
						<div className="sub">
							{review?.replaces ? `It replaces ${review.replaces.version.version}, which runs now.` : `It is added to ${props.app}, for your place only.`}
						</div>
						{changed && <p role="alert">Something changed since you read this. Read it again before you install.</p>}
						{!review && !error && <p role="status">Reading what it does…</p>}
						{review && (
							<div className="install-review">
								{reviewSections(review).map((s) => (
									<section key={s.title}>
										<h3>{s.title}</h3>
										<ul>
											{s.lines.map((l, i) => (
												<li key={i} className={`${l.change ?? ''} ${l.warn ? 'warn' : ''}`}>
													{l.change && <span className="install-change">{l.change === 'new' ? 'New' : 'No longer'}</span>}
													{l.text}
												</li>
											))}
										</ul>
									</section>
								))}
							</div>
						)}
					</>
				) : (
					<>
						<h2>Build “{props.name}”</h2>
						<p>Build what is on {props.base}. A chat’s work is in it once merged. You read what it does before anything is installed.</p>
						<label>Version<input className="prompt-input" value={version} onChange={(e) => setVersion(e.target.value)} disabled={working !== null} /></label>
					</>
				)}
				{error && <p role="alert">{error}</p>}
				<div className="prompt-actions">
					<button className="pill" disabled={working !== null} onClick={close}>{answer?.outcome === 'installed' ? 'Done' : 'Close'}</button>
					{answer?.outcome !== 'installed' && (built ? (
						<>
							<button className="pill" disabled={working !== null} onClick={() => { rememberBuilt(browserStore(), props.project, null); setBuilt(null); setAnswer(null); setError(''); }}>Build again</button>
							{review
								? <button className="primary" disabled={working !== null} onClick={() => void confirm()}>{working === 'installing' ? 'Installing…' : 'Install'}</button>
								: <button className="primary" disabled={working !== null} onClick={() => void read(built)}>{working === 'reading' ? 'Reading…' : 'Try again'}</button>}
						</>
					) : (
						<button className="primary" disabled={working !== null || !version.trim()} onClick={() => void build()}>{working === 'building' ? 'Building…' : 'Build'}</button>
					))}
				</div>
			</div>
		</div>
	);
}
