import { repositoryGit, type RepositorySandbox } from './repositories.js';
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';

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
) {
	let finished = false;
	let pending: Promise<void> | undefined;
	let failures = 0;
	async function inspect() {
		const decision = await check(env, team, subject);
		if (finished) return;
		failures = decision === undefined ? failures + 1 : 0;
		if (decision === false || failures >= 3) {
			stop();
			revoke();
		}
	}
	function checkNow() {
		if (finished) return;
		return pending ??= inspect().finally(() => { pending = undefined; });
	}
	const timer = setInterval(checkNow, intervalMs);
	function stop() {
		finished = true;
		clearInterval(timer);
	}
	return Object.assign(stop, { checkNow });
}

export function watchTurnStream(
	env: StudioAccessEnv, team: string, subject: string, running: AbortController,
	writer: WritableStreamDefaultWriter<Uint8Array>, revoked: AbortController,
) {
	return watchTurnAccess(env, team, subject, () => {
		revoked.abort(new Error(STUDIO_DENIED));
		running.abort();
		void writer.abort(new Error(STUDIO_DENIED)).catch(() => undefined);
	});
}

// A user stop still runs the final checks. Revocation instead prevents every
// subsequent gate and commit command, even when an earlier command was pending.
export async function turnStep<T>(revoked: AbortSignal, operation: () => Promise<T>): Promise<T> {
	revoked.throwIfAborted();
	const result = await operation();
	revoked.throwIfAborted();
	return result;
}

export function turnSandbox(sb: SandboxLike, revoked: AbortSignal): RepositorySandbox {
	const guard = <T>(operation: () => Promise<T>) => turnStep(revoked, operation);
	return {
		runRepositoryGit: (access, args, cwd) => repositoryGit(sb, access, args, cwd, revoked),
		exec: (...args) => guard(() => sb.exec(...args)),
		readFile: (...args) => guard(() => sb.readFile(...args)),
		writeFile: (...args) => guard(() => sb.writeFile(...args)),
		mkdir: (...args) => guard(() => sb.mkdir(...args)),
		listFiles: (...args) => guard(() => sb.listFiles(...args)),
		exposePort: (...args) => guard(() => sb.exposePort(...args)),
	};
}
