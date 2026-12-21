import type { ProjectRepository } from '@substrat-run/contracts';
import { snapshotRepositoryName } from './build-snapshots.js';

/**
 * The `BuilderAgent` holding a tenant's projects, or, for a scope of it, those of the people an app
 * lets build for that scope alone (D-94). They are two objects: a person let in for one scope reaches
 * no project of the tenant's, so a build of theirs can replace no source the team has.
 */
export const studioAgentName = (tenantId: string, scopeId?: string): string =>
	scopeId ? `scope:${tenantId}:${scopeId}` : tenantId;

/** What a removal reads of a project (`ProjectEntry`, agent.ts). */
interface StoredProject {
	id: string;
	repository: ProjectRepository;
	/** The hosted repository it was re-pointed away from, kept until the project goes (project-repository.ts). */
	hostedBefore?: { name: string };
}

/** Where a project lives outside the agent's own storage, and how its entry is forgotten. */
export interface ProjectHold<P extends StoredProject> {
	repositories: { delete(name: string): Promise<unknown> };
	destroySandbox(entry: P): Promise<unknown>;
	forget(entry: P): Promise<void>;
}

/**
 * Delete one project's source, sandbox and entry. The repository first: a refused delete leaves the
 * project listed and the removal retryable, never a repository no entry points at any more. A GitHub
 * repository is the team's own and is never deleted.
 */
export async function deleteProject<P extends StoredProject>(entry: P, hold: ProjectHold<P>): Promise<void> {
	if (entry.repository.kind === 'artifacts') await hold.repositories.delete(entry.repository.name);
	if (entry.hostedBefore) await hold.repositories.delete(entry.hostedBefore.name);
	// The submitted snapshots of its builds (#2952). Absent unless it is a GitHub project that took a
	// CLI push; a missing repository deletes as false.
	await hold.repositories.delete(snapshotRepositoryName(entry.id));
	await hold.destroySandbox(entry).catch(() => undefined);
	await hold.forget(entry);
}

/**
 * Delete a scope's whole workspace, when the scope it was for is reaped (D-94): every project, and
 * then everything the agent stores, its chats, its builds' records and its alarm included. One that
 * fails leaves the projects it did not reach listed, so a repeat finishes it; repeating it on an
 * empty workspace changes nothing.
 */
export async function deleteWorkspace<P extends StoredProject>(
	projects: readonly P[],
	hold: ProjectHold<P>,
	storage: { deleteAlarm(): Promise<void>; deleteAll(): Promise<void> },
): Promise<void> {
	for (const entry of projects) await deleteProject(entry, hold);
	await storage.deleteAlarm();
	await storage.deleteAll();
}

/**
 * Keeps a build whose request is still held and the deletion of the whole workspace apart. A build
 * writes before it has a place in its vertical's queue, so the queue does not name every one. Nor
 * does this: an accepted build outlives its request and is asked for in storage (`AcceptedBuilds.first`).
 */
export class RemovalGate {
	#builds = 0;
	#removing = false;

	/** Whether a build's request is held now. */
	get building(): boolean {
		return this.#builds > 0;
	}

	/** Run a build, or null while the workspace is being deleted. */
	async build<T>(fn: () => Promise<T>): Promise<T | null> {
		if (this.#removing) return null;
		this.#builds++;
		try {
			return await fn();
		} finally {
			this.#builds--;
		}
	}

	/** Run the deletion, or answer false while a build's request is held. */
	async remove(fn: () => Promise<void>): Promise<boolean> {
		if (this.#removing || this.#builds > 0) return false;
		this.#removing = true;
		try {
			await fn();
			return true;
		} finally {
			this.#removing = false;
		}
	}
}
