import { principalId, projectRepositoryStatus, tenantId, verticalSlug, z, type PlatformActorId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import { serviceTokenAuth } from '@substrat-run/control-plane-api';
import { refuse, refuseStatus } from './problem.js';

const request = z.object({ tenantId, principal: principalId, slug: verticalSlug });
const answer = z.object({
  status: projectRepositoryStatus,
  access: z.object({ remote: z.string(), authorization: z.string() }).optional(),
});

/** Only the dashboard service makes this assertion, after checking the person's current team role. */
export async function projectClone(
  req: Request,
  actor: PlatformActorId,
  admin: ScopeHost['admin'],
  token: string | undefined,
  builder: Pick<Fetcher, 'fetch'> | undefined,
): Promise<Response> {
  if (!token || !(await serviceTokenAuth(token, actor)(req))) return refuse('forbidden', 'Service authentication required.');
  const input = request.safeParse(await req.json().catch(() => null));
  if (!input.success) return refuse('validation_failed', 'A workspace, person and app are required.');
  const { tenantId, principal, slug } = input.data;
  const vertical = (await admin.listVerticals(actor)).find((v) =>
    v.ownerTenant === tenantId && (v.slug === slug || v.slug.slice(v.slug.indexOf('/') + 1) === slug));
  if (!vertical) return refuse('not_found', 'No such app in this workspace.');
  const unavailable = () => refuseStatus(503, 'Source access is unavailable.');
  const attributed = admin.attributed?.({ tenantId, principal });
  if (!builder || !attributed?.recordProjectClone) return unavailable();
  try {
    const slug = vertical.slug;
    const url = 'https://builder/internal/project-repository?slug=' + encodeURIComponent(slug);
    const headers = { 'x-service-token': token, 'x-substrat-tenant': tenantId };
    const metadata = await builder.fetch(new Request(url, { headers }));
    if (!metadata.ok) return unavailable();
    const before = answer.parse(await metadata.json()).status;
    if (before.state !== 'artifacts') return Response.json({ slug, status: before });

    // A lost response or failed outcome write leaves an identifiable intent for audit settlement.
    const entry = { tenantId, principal, slug, projectId: before.projectId, operationId: ulid() };
    await attributed.recordProjectClone(actor, { ...entry, phase: 'intent' });
    const response = await builder.fetch(new Request(url + '&projectId=' + encodeURIComponent(entry.projectId), {
      method: 'POST', headers,
    }));
    if (!response.ok) return unavailable();
    const { status, access } = answer.parse(await response.json());
    if (status.state !== 'artifacts' || status.projectId !== entry.projectId || !access) return unavailable();
    await attributed.recordProjectClone(actor, { ...entry, phase: 'applied' });
    return Response.json({ slug, status, access }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    // Provider errors and malformed replies may contain authentication material.
    return unavailable();
  }
}
