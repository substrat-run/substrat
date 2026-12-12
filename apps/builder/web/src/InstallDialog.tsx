/**
 * Build and install, for a person building for one place (D-94): build what is on the base branch,
 * read what the built version does, and confirm it. The control plane installs nothing without the
 * review this dialog shows, and answers a newer one when the version or what runs today has changed,
 * so a confirmation is always of what is on the screen.
 *
 * Drawn with Web Awesome. `App.tsx` loads this module when the dialog opens, so nobody else's studio
 * carries the elements; the registration has to run before the first render, hence here.
 */
import '@substrat-run/ui/wa/register';
import '@substrat-run/ui/wa.css';
import { Button, Dialog, Input, InstallReview } from '@substrat-run/ui/wa';
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { browserStore } from './followed-build.js';
import { installedText, missingText, rememberBuilt, rememberedBuilt, type BuiltVersion, type InstallAnswer } from './install.js';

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

	const again = () => {
		rememberBuilt(browserStore(), props.project, null);
		setBuilt(null);
		setAnswer(null);
		setError('');
	};
	const failed = error && <p role="alert" className="install-error">{error}</p>;
	const shown = { open: true, busy: working !== null, onCancel: props.onClose, width: 560 };

	if (answer?.outcome === 'installed') {
		const at = answer.hostname;
		return (
			<Dialog {...shown} title={`“${props.name}” is installed`} cancelLabel="Done" confirmLabel="Open it" onConfirm={at ? () => window.open(`https://${at}`, '_blank', 'noreferrer') : undefined}>
				<p role="status">{installedText(answer)}</p>
			</Dialog>
		);
	}
	if (!built) {
		return (
			<Dialog
				{...shown}
				title={`Build “${props.name}”`}
				description={`Build what is on ${props.base}. A chat’s work is in it once merged. You read what it does before anything is installed.`}
				cancelLabel="Close"
				confirmLabel="Build"
				confirmDisabled={!version.trim()}
				onConfirm={() => void build()}
			>
				<Input label="Version" value={version} disabled={working !== null} onChange={(e) => setVersion(e.target.value)} />
				{failed}
			</Dialog>
		);
	}
	const review = answer;
	const missing = review && missingText(review.confirm.entitlements);
	return (
		<Dialog
			{...shown}
			title={`Install “${props.name}” ${built.version}?`}
			description={review?.replaces ? `It replaces ${review.replaces.version.version}, which runs now.` : `It is added to ${props.app}, for your place only.`}
			cancelLabel="Close"
			confirmLabel={missing ? 'Check again' : review ? 'Install' : 'Try again'}
			onConfirm={() => void (review && !missing ? confirm() : read(built))}
		>
			{!review && !error && <p role="status">Reading what it does…</p>}
			{review && (
				<InstallReview
					review={review.review}
					replaces={review.replaces}
					notice={error || missing || (changed ? 'Something changed since you read this. Read it again before you install.' : undefined)}
				/>
			)}
			{!review && failed}
			<Button variant="ghost" size="sm" disabled={working !== null} onClick={again}>Build again</Button>
		</Dialog>
	);
}
