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
	/**
	 * Mark the project's conversation record for deletion once its retention is over (#4379,
	 * record-retention.ts). Throws when it cannot, which keeps the project listed.
	 */
	markRemoved(entry: P): Promise<void>;
	forget(entry: P): Promise<void>;
}

/**
 * Delete one project's source, sandbox and entry. The repository first: a refused delete leaves the
 * project listed and the removal retryable, never a repository no entry points at any more. A GitHub
 * repository is the team's own and is never deleted.
 *
 * Its conversation record is marked last before the entry goes, and a mark that fails leaves the
 * project listed for a repeat. The record itself is deleted 30 days later (#4379), unless the project
 * is by then still listed or has run a turn since: a removal that stopped after the mark leaves it in
 * use, and the purge keeps it (record-retention.ts).
 */
export async function deleteProject<P extends StoredProject>(entry: P, hold: ProjectHold<P>): Promise<void> {
	if (entry.repository.kind === 'artifacts') await hold.repositories.delete(entry.repository.name);
	if (entry.hostedBefore) await hold.repositories.delete(entry.hostedBefore.name);
	// The submitted snapshots of its builds (#2952). Absent unless it is a GitHub project that took a
	// CLI push; a missing repository deletes as false.
	await hold.repositories.delete(snapshotRepositoryName(entry.id));
	await hold.destroySandbox(entry).catch(() => undefined);
	await hold.markRemoved(entry);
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

/** One project as a removal would take it (#4379): what is deleted, by name, and what is kept. */
export interface WorkspaceProjectContents {
	projectId: string;
	slug: string | null;
	/** Its chats, each deleted with the workspace's storage. */
	chats: number;
	/** The hosted repositories `deleteProject` deletes, by name. A missing one deletes as nothing. */
	deleted: string[];
	/** A GitHub repository, `owner/repo`: the team's own, never deleted. */
	kept: string | null;
}

/**
 * What `deleteWorkspace` would take, read off the registry and nothing else: the dry run of a
 * removal. Besides these, every project's sandbox goes, and everything the agent stores; each
 * project's conversation record is marked, and deleted 30 days later (record-retention.ts).
 */
export function workspaceContents(
	projects: readonly (StoredProject & { slug?: string; chats?: readonly unknown[] })[],
): WorkspaceProjectContents[] {
	return projects.map((entry) => ({
		projectId: entry.id,
		slug: entry.slug ?? null,
		chats: entry.chats?.length ?? 0,
		deleted: [
			...(entry.repository.kind === 'artifacts' ? [entry.repository.name] : []),
			...(entry.hostedBefore ? [entry.hostedBefore.name] : []),
			snapshotRepositoryName(entry.id),
		],
		kept: entry.repository.kind === 'github' ? `${entry.repository.owner}/${entry.repository.repo}` : null,
	}));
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
