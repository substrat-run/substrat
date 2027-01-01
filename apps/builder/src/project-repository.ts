/**
 * A vertical's project repository, as the dashboard's CI setup names it (#2953).
 *
 * D-66 gives a project one authoritative repository. A connected GitHub repository becomes it
 * only when the vertical has no project yet: the setup then creates a `github` project with the
 * branch and directory it set the workflow up with, so the first `substrat push` finds it rather
 * than creating a hosted (`artifacts`) one. A project that already exists is kept as it is,
 * whichever repository it holds; the answer says which, and why nothing changed.
 *
 * The one exception is the team owner's explicit act: a request naming the hosted project it
 * `replaces` re-points that project. Nothing is copied between the two repositories. The hosted one
 * stays, named on the project, and is deleted with it.
 */
import type { ProjectRepository, ProjectRepositoryStatus, RepositoryAssociation, RepositoryAssociationRequest } from '@substrat-run/contracts';
import { chatStatus, type ChatEntry } from './chats.js';
import { workIn } from './progress.js';
import { repositoryAccess, type ArtifactRepositories } from './repositories.js';

interface Project {
	readonly id: string;
	readonly repository: ProjectRepository;
}

/** What a re-point reads and writes of a project (`ProjectEntry`, agent.ts). */
interface RepointedProject extends Project {
	directory: string;
	dir: string;
	updatedAt: string;
	revision?: string;
	chats?: ChatEntry[];
	hostedBefore?: HostedBefore;
}

/** The hosted repository a project was re-pointed away from, and when. */
export interface HostedBefore {
	name: string;
	branch: string;
	until: string;
}

/**
 * Which repository `project` builds from, or `none` when the vertical has no project. `made`, where the
 * caller asked: whether this project, or a removed one of the vertical's, was worked on in the builder.
 */
export function repositoryStatus(project: Project | undefined, made?: { project: boolean; removed: boolean }): ProjectRepositoryStatus {
	const removed = made?.removed ? { madeInBuilder: true } : {};
	if (!project) return { state: 'none', ...removed };
	const r = project.repository;
	return r.kind === 'github'
		? { state: 'github', projectId: project.id, owner: r.owner, repo: r.repo, branch: r.branch, directory: r.directory, ...removed }
		: { state: 'artifacts', projectId: project.id, branch: r.branch, ...(made ? { madeInBuilder: made.project || made.removed } : {}) };
}

/**
 * What associating `wanted` with the vertical does. GitHub names are case-insensitive, so
 * `Acme/Garden` is the repository `acme/garden` already is; a branch and a directory are not.
 */
export function associationPlan(
	project: Project | undefined,
	{ replaces, ...wanted }: RepositoryAssociationRequest,
): { create: ProjectRepository } | { repoint: RepositoryAssociation } | { outcome: 'unchanged' } | { outcome: 'refused'; reason: string } {
	if (!project) return { create: { kind: 'github', ...wanted } };
	const r = project.repository;
	if (r.kind === 'artifacts') {
		if (replaces === project.id) return { repoint: wanted };
		// Asked about a project that has since been removed and made again: not the one the owner saw.
		if (replaces) return { outcome: 'refused', reason: 'this vertical’s project changed meanwhile; read it again before changing where it builds from' };
		return {
			outcome: 'refused',
			reason: 'this vertical already builds from a hosted repository, which a connected GitHub repository does not replace; its project is kept as it is',
		};
	}
	const same = r.owner.toLowerCase() === wanted.owner.toLowerCase()
		&& r.repo.toLowerCase() === wanted.repo.toLowerCase()
		&& r.branch === wanted.branch
		&& r.directory === wanted.directory;
	if (same) return { outcome: 'unchanged' };
	const where = `${r.owner}/${r.repo} (branch ${r.branch}${r.directory === '.' ? '' : `, directory ${r.directory}`})`;
	return { outcome: 'refused', reason: `this vertical already builds from ${where}; its project is kept as it is` };
}

/**
 * Why a hosted project's chats keep it from being re-pointed, or null. A chat's work is on a branch
 * of the hosted repository, or not committed at all, and neither moves to GitHub, so it is finished or
 * removed first rather than lost. `stored` is each chat's editor snapshot, by its id.
 */
export function unfinishedChats(chats: readonly ChatEntry[], stored: ReadonlyMap<string, string | undefined>): string | null {
	const unfinished = chats.filter((c) => chatStatus(c) === 'unmerged' || workIn(stored.get(c.id)) !== null);
	if (!unfinished.length) return null;
	const named = unfinished.slice(0, 3).map((c) => `“${c.title}”`).join(', ');
	const rest = unfinished.length > 3 ? ` and ${unfinished.length - 3} more` : '';
	return `work in the studio is not merged yet, and it would stay behind in the hosted repository: ${named}${rest}. Merge or remove ${unfinished.length === 1 ? 'that chat' : 'those chats'} first`;
}

/**
 * The project, building from `wanted` instead of its hosted repository. Its chats keep their
 * conversations and forget the hosted commits they stood on: none of those is in the GitHub
 * repository, so each starts its branch from that repository's base at its next checkout.
 */
export function repointed<P extends RepointedProject>(entry: P, wanted: RepositoryAssociation, checkoutRoot: string, now: string): P {
	if (entry.repository.kind !== 'artifacts') throw new Error('only a hosted project is re-pointed');
	const { revision: _base, ...kept } = entry;
	return {
		...kept as P,
		repository: { kind: 'github', ...wanted },
		directory: wanted.directory,
		dir: wanted.directory === '.' ? checkoutRoot : `${checkoutRoot}/${wanted.directory}`,
		updatedAt: now,
		hostedBefore: { name: entry.repository.name, branch: entry.repository.branch, until: now },
		...(entry.chats ? { chats: entry.chats.map(({ revision: _r, startRevision: _s, mergedRevision: _m, ...chat }) => chat) } : {}),
	};
}

/** Only hosted repositories need a credential. Never ask for a connected repository's token. */
export async function cloneRepository(artifacts: ArtifactRepositories, project: Project | undefined): Promise<Response> {
	const status = repositoryStatus(project);
	if (project?.repository.kind !== 'artifacts') return Response.json({ status });
	const access = await repositoryAccess(artifacts, project.repository, 'read', async () => {
		throw new Error('Expected a hosted repository.');
	});
	return Response.json({ status, access }, { headers: { 'cache-control': 'no-store' } });
}
