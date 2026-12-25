import { tenantId as tenantIdSchema } from '@substrat-run/contracts';
import { refuse } from './problem.js';

/**
 * #4379: a tenant's own studio workspace, removed once the tenant is reaped. A reaped scope's
 * workspace goes with its scope (D-94, `/internal/workspace`); this is the team's own, which holds
 * every project the team built in the studio, and which nothing removed until now.
 *
 * Only the control plane asks (the `/internal/*` service token), and only from the last step of a
 * tenant's end: the tenant's due-work row, which runs once the tenant is `reaped` and retries until
 * this answers 204. The builder does not take the caller's word for it. It asks the control plane
 * itself whether the tenant is reaped — terminal, its scopes' data already gone, never restorable —
 * and refuses anything else: an active, suspended or deleting tenant, one the control plane does not
 * know, or an answer it could not get. So a wrong or replayed call deletes nothing.
 *
 * The removal is the one a reaped scope's workspace takes (`deleteWorkspace`, scope-workspace.ts), on
 * the tenant's own agent: refused while a turn or a build runs there, each project's hosted
 * repositories and sandbox deleted, its conversation record marked for deletion 30 days later
 * (record-retention.ts), then everything the agent stores. A GitHub repository is the team's own
 * and is never deleted. It cannot be undone.
 *
 * `GET` is the dry run: what a removal would take, for any tenant, changing nothing.
 */
export interface TenantWorkspaceDeps {
	/** The tenant's status as the control plane holds it now; null for one it does not know. Throws when it cannot say. */
	tenantStatus(tenantId: string): Promise<string | null>;
	/** The tenant's own agent (`studioAgentName(tenantId)`). */
	agent(request: Request): Promise<Response>;
}

export async function tenantWorkspace(deps: TenantWorkspaceDeps, method: 'GET' | 'DELETE', tenant: string): Promise<Response> {
	const parsed = tenantIdSchema.safeParse(tenant);
	if (!parsed.success) return refuse(400, 'x-substrat-tenant names no tenant');
	const tenantId = parsed.data;
	let status: string | null;
	try {
		status = await deps.tenantStatus(tenantId);
	} catch (e) {
		console.warn(JSON.stringify({ msg: 'studio.tenant-workspace.unjudged', tenantId, reason: e instanceof Error ? e.message : String(e) }));
		return refuse(503, 'the control plane could not say whether this tenant is reaped; nothing is deleted, ask again');
	}
	const headers = { 'x-substrat-tenant': tenantId };
	if (method === 'GET') {
		const res = await deps.agent(new Request('https://agent/internal/workspace/contents', { headers }));
		if (!res.ok) return res;
		const contents = (await res.json()) as { projects: unknown[]; running: unknown };
		return Response.json({
			tenantId,
			tenantStatus: status ?? 'unknown',
			// Whether a removal asked now would go ahead, as far as a read can say.
			removable: status === 'reaped' && contents.running === null,
			...contents,
			alsoDeleted: ['every project\u2019s sandbox', 'the workspace\u2019s chats, build records and everything else its agent stores'],
			recordsDeletedAfterDays: 30,
		});
	}
	if (status !== 'reaped') {
		return refuse(409, `tenant ${tenantId} is ${status ?? 'unknown to the control plane'}: its studio workspace is removed only once the tenant is reaped`);
	}
	const res = await deps.agent(new Request('https://agent/internal/workspace', { method: 'DELETE', headers }));
	console.log(JSON.stringify({ msg: 'studio.tenant-workspace.removal', tenantId, status: res.status }));
	return res;
}
