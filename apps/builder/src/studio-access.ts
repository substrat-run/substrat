/** The dashboard resolves the verified login in its own directory on each call. */
export interface StudioAccessEnv {
	STUDIO_ACCESS?: { allowed(team: string, subject: string): Promise<boolean> };
}

export const STUDIO_DENIED = 'Studio requires permission to manage apps in this team. Ask a team administrator for access.';

export async function allowed(env: StudioAccessEnv, team: string, subject: string): Promise<boolean> {
	if (!subject || !team || !env.STUDIO_ACCESS) return false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return (await Promise.race([
			env.STUDIO_ACCESS.allowed(team, subject),
			new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 5000); }),
		])) === true;
	} catch {
		return false;
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/** Turns keep running even after a disconnect. Stop the original turn only, including its stream. */
export function watchTurnAccess(env: StudioAccessEnv, team: string, subject: string, revoke: () => void): () => void {
	let finished = false;
	const timer = setInterval(async () => {
		if (!(await allowed(env, team, subject)) && !finished) {
			stop();
			revoke();
		}
	}, 5000);
	function stop() {
		finished = true;
		clearInterval(timer);
	}
	return stop;
}
