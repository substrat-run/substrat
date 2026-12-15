/** The dashboard resolves the verified login in its own directory on each call. */
export interface StudioAccessEnv {
	STUDIO_ACCESS?: { allowed(team: string, subject: string): Promise<boolean> };
}

export const STUDIO_DENIED = 'Studio requires permission to manage apps in this team. Ask a team administrator for access.';

async function check(env: StudioAccessEnv, team: string, subject: string): Promise<boolean | undefined> {
	if (!subject || !team || !env.STUDIO_ACCESS) return undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const decision = await Promise.race([
			env.STUDIO_ACCESS.allowed(team, subject),
			new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 5000); }),
		]);
		return typeof decision === 'boolean' ? decision : undefined;
	} catch {
		return undefined;
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

export async function allowed(env: StudioAccessEnv, team: string, subject: string): Promise<boolean> {
	return (await check(env, team, subject)) === true;
}

/** Only an active turn tolerates brief service failures. A definite denial always ends it. */
export function watchTurnAccess(
	env: StudioAccessEnv, team: string, subject: string, revoke: () => void, intervalMs = 30_000,
): () => void {
	let finished = false;
	let checking = false;
	let failures = 0;
	const timer = setInterval(async () => {
		if (checking || finished) return;
		checking = true;
		const decision = await check(env, team, subject);
		checking = false;
		if (finished) return;
		failures = decision === undefined ? failures + 1 : 0;
		if (decision === false || failures >= 3) {
			stop();
			revoke();
		}
	}, intervalMs);
	function stop() {
		finished = true;
		clearInterval(timer);
	}
	return stop;
}

export function watchTurnStream(
	env: StudioAccessEnv, team: string, subject: string, running: AbortController,
	writer: WritableStreamDefaultWriter<Uint8Array>,
): () => void {
	return watchTurnAccess(env, team, subject, () => {
		running.abort();
		void writer.abort(new Error(STUDIO_DENIED)).catch(() => undefined);
	});
}
