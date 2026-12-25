import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { tenantWorkspace, type TenantWorkspaceDeps } from '../src/tenant-workspace.js';

const TENANT = '01M6M2KNCVEV3AFPHTAMYRMC1X';

/** A control plane answering `status`, and the tenant's own agent, recording what it was asked. */
function world(status: string | null | Error, agentAnswer: () => Response = () => new Response(null, { status: 204 })) {
	const asked: string[] = [];
	const deps: TenantWorkspaceDeps = {
		tenantStatus: async (tenantId) => {
			expect(tenantId).toBe(TENANT);
			if (status instanceof Error) throw status;
			return status;
		},
		agent: async (request) => {
			asked.push(`${request.method} ${new URL(request.url).pathname}`);
			expect(request.headers.get('x-substrat-tenant')).toBe(TENANT);
			if (request.method === 'GET') {
				return Response.json({ projects: [{ projectId: 'p1', slug: 'desk', chats: 2, deleted: ['project-p1', 'snapshots-p1'], kept: null }], running: null });
			}
			return agentAnswer();
		},
	};
	return { deps, asked };
}

describe("a tenant's own studio workspace, removed once the tenant is reaped (#4379)", () => {
	it.each([
		['active', 'active'],
		['paused', 'suspended'],
		['restorable', 'deleting'],
	])('refuses a tenant that is %s, and asks its workspace nothing', async (_, status) => {
		const w = world(status);
		const res = await tenantWorkspace(w.deps, 'DELETE', TENANT);
		expect(res.status).toBe(409);
		expect((await res.json() as { detail: string }).detail).toContain(`is ${status}`);
		expect(w.asked).toEqual([]);
	});

	it('refuses a tenant the control plane does not know, so a wrong id deletes nothing', async () => {
		const w = world(null);
		const res = await tenantWorkspace(w.deps, 'DELETE', TENANT);
		expect(res.status).toBe(409);
		expect(w.asked).toEqual([]);
	});

	it('refuses while the control plane cannot say, so the caller retries and nothing is deleted', async () => {
		const w = world(new Error('control plane unreachable'));
		const res = await tenantWorkspace(w.deps, 'DELETE', TENANT);
		expect(res.status).toBe(503);
		expect(w.asked).toEqual([]);
	});

	it('refuses a malformed tenant id before asking anybody', async () => {
		const w = world('reaped');
		expect((await tenantWorkspace(w.deps, 'DELETE', 'not-a-tenant')).status).toBe(400);
		expect(w.asked).toEqual([]);
	});

	it("removes a reaped tenant's workspace through the same removal a reaped scope's takes", async () => {
		const w = world('reaped');
		const res = await tenantWorkspace(w.deps, 'DELETE', TENANT);
		expect(res.status).toBe(204);
		expect(w.asked).toEqual(['DELETE /internal/workspace']);
	});

	it('relays the refusal of a workspace where something runs, for the caller to retry', async () => {
		const w = world('reaped', () => Response.json({ status: 409, detail: 'a build is running' }, { status: 409 }));
		const res = await tenantWorkspace(w.deps, 'DELETE', TENANT);
		expect(res.status).toBe(409);
		expect(w.asked).toEqual(['DELETE /internal/workspace']);
	});

	it('the dry run lists what would go and deletes nothing, whatever the tenant is', async () => {
		for (const [status, removable] of [['active', false], ['deleting', false], ['reaped', true]] as const) {
			const w = world(status);
			const res = await tenantWorkspace(w.deps, 'GET', TENANT);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({
				tenantId: TENANT,
				tenantStatus: status,
				removable,
				projects: [{ projectId: 'p1', deleted: ['project-p1', 'snapshots-p1'], kept: null }],
			});
			expect(w.asked).toEqual(['GET /internal/workspace/contents']);
		}
	});

	it('is served only to the control plane, ahead of the routes that take a scope', () => {
		const worker = readFileSync(fileURLToPath(new URL('../src/worker.ts', import.meta.url)), 'utf8');
		const gate = worker.indexOf("if (!c.env.CP_SERVICE_TOKEN || supplied !== c.env.CP_SERVICE_TOKEN) return refuse(403, 'forbidden');");
		const route = worker.indexOf("path === '/internal/tenant-workspace'");
		expect(gate).toBeGreaterThan(0);
		expect(route).toBeGreaterThan(gate);
		expect(route).toBeLessThan(worker.indexOf("const reapedWorkspace = "));
	});
});
