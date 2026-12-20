/**
 * Starts the build a push or a pressed rerun passed every rule for (#2955, #2957), with the
 * build-only credential D-66 decides. The dashboard's tenant credential is kept off the deploy and
 * build routes, so each accept asks the control plane for a credential naming this team, this app,
 * this commit, its version and the id the ledger gave the build, spends it on that one request and
 * keeps it nowhere; it expires within minutes (`build-token.ts` in control-plane-api). A refusal throws, which releases the ledger's claim and
 * answers GitHub with a 5xx it can redeliver.
 *
 * Kept free of Cloudflare imports, like `github-webhook.ts`, so it compiles and tests under node.
 */
import { problemDetail, type SourceBuildRequest } from '@substrat-run/contracts';

/** One request to the control plane on the service token given, as `ControlPlaneTransport.request` makes it. */
export type PlaneRequest = (serviceToken: string, path: string, init: RequestInit) => Promise<Response>;

async function posted<T>(what: string, res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`the control plane refused ${what} (${res.status}): ${problemDetail(body) ?? 'it gave no reason'}`);
  return body as T;
}

/**
 * Accepts `request`, a pinned revision build, for the tenant's app; answers the build's id.
 * `serviceToken` is the dashboard's own, which may ask for a build credential; it starts nothing.
 */
export async function acceptPushBuild(
  plane: PlaneRequest,
  serviceToken: string,
  tenantId: string,
  slug: string,
  request: SourceBuildRequest,
  buildId: string,
): Promise<{ buildId: string }> {
  const minted = await plane(serviceToken, '/build-tokens', {
    method: 'POST',
    body: JSON.stringify({ tenantId, vertical: slug, revision: request.revision, version: request.version, buildId }),
  });
  const { token } = await posted<{ token: string }>('a build credential', minted);
  const started = await plane(token, `/verticals/${encodeURIComponent(slug)}/builds`, {
    method: 'POST',
    body: JSON.stringify({ ...request, tenant: tenantId }),
  });
  return { buildId: (await posted<{ buildId: string }>('the build', started)).buildId };
}
