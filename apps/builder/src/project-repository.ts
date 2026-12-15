/**
 * A vertical's project repository, as the dashboard's CI setup names it (#2953).
 *
 * D-66 gives a project one authoritative repository. A connected GitHub repository becomes it
 * only when the vertical has no project yet: the setup then creates a `github` project with the
 * branch and directory it set the workflow up with, so the first `substrat push` finds it rather
 * than creating a hosted (`artifacts`) one. A project that already exists is never re-pointed
 * here, whichever repository it holds; the answer says which, and why nothing changed.
 */
import type { ProjectRepository, ProjectRepositoryStatus, RepositoryAssociation } from '@substrat-run/contracts';
import { repositoryAccess, type ArtifactRepositories } from './repositories.js';

interface Project {
	readonly id: string;
	readonly repository: ProjectRepository;
}

/** Which repository `project` builds from, or `none` when the vertical has no project. */
export function repositoryStatus(project: Project | undefined): ProjectRepositoryStatus {
	if (!project) return { state: 'none' };
	const r = project.repository;
	return r.kind === 'github'
		? { state: 'github', projectId: project.id, owner: r.owner, repo: r.repo, branch: r.branch, directory: r.directory }
		: { state: 'artifacts', projectId: project.id, branch: r.branch };
}

/**
 * What associating `wanted` with the vertical does. GitHub names are case-insensitive, so
 * `Acme/Garden` is the repository `acme/garden` already is; a branch and a directory are not.
 */
export function associationPlan(
	project: Project | undefined,
	wanted: RepositoryAssociation,
): { create: ProjectRepository } | { outcome: 'unchanged' } | { outcome: 'refused'; reason: string } {
	if (!project) return { create: { kind: 'github', ...wanted } };
	const r = project.repository;
	if (r.kind === 'artifacts') {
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

/** Only hosted repositories need a credential. Never ask for a connected repository's token. */
export async function cloneRepository(artifacts: ArtifactRepositories, project: Project | undefined): Promise<Response> {
	const status = repositoryStatus(project);
	if (project?.repository.kind !== 'artifacts') return Response.json({ status });
	const access = await repositoryAccess(artifacts, project.repository, 'read', async () => {
		throw new Error('Expected a hosted repository.');
	});
	return Response.json({ status, access }, { headers: { 'cache-control': 'no-store' } });
}
