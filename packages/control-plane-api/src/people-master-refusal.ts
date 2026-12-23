/**
 * K-63: the people-master refusal, for a call the control plane places itself.
 *
 * The router refuses an install's peer call to its people master unless the tenant bound that master
 * as one (`peer_bindings.people`, `readPeerCallTarget`), behind `PEOPLE_MASTER_BINDING=enforce`. A call
 * a module queues (`ctx.requestPlatform` of a peer call) never reaches the router: the drain resolves
 * and places it. This is the same rule for that path, so the switch refuses the master on every path a
 * dependent reaches it by. The rule itself is the kernel's (`peopleMasterAppIn`, `peopleMasterUnbound`);
 * this only reads what it needs through the admin surface.
 *
 * Judged only for a call that resolved to an install, as the router judges it. A named environment's
 * call is answered by its pair, so it never comes here.
 */
import { LIST_PAGE_MAX, peopleOfManifestJson, type PlatformActorId, type Scope, type TenantId } from '@substrat-run/contracts';
import { peerVerticalSpellings, peopleMasterAppIn, peopleMasterUnbound, type HostAdmin } from '@substrat-run/kernel';

export type PeopleMasterRefusalAdmin = Pick<HostAdmin, 'versionManifest' | 'peerBinding' | 'listScopes'>;

/** What the drain answers a queued call to an unbound master with, in the router's words. */
export const peopleMasterUnboundMessage = (caller: string, master: string): string =>
  `'${caller}' takes its people from '${master}', and this tenant has not bound which install of it; ` +
  "choose its people master on this app's peers panel";

/**
 * Whether the call from `caller` (running `versionId`) under the name `vertical`, which reached the
 * install `target`, is a call to its people master that the tenant did not bind as one. Throws when a
 * read fails, which the drain keeps pending.
 */
export async function peopleMasterUnboundFor(
  admin: PeopleMasterRefusalAdmin,
  actor: PlatformActorId,
  input: {
    tenant: { id: TenantId; slug: string | null };
    caller: Pick<Scope, 'id' | 'vertical'>;
    versionId: string | null;
    vertical: string;
    target: Pick<Scope, 'vertical'>;
  },
): Promise<{ master: string } | null> {
  const { tenant, caller, versionId, vertical, target } = input;
  if (!caller.vertical || !versionId) return null;
  const master = peopleOfManifestJson(await admin.versionManifest(actor, caller.vertical, versionId))?.master;
  if (!master) return null;
  // The app the master's name reaches in this tenant, from every live scope under a spelling of it.
  const scopes: Scope[] = [];
  for (const spelling of peerVerticalSpellings(master, tenant.slug)) {
    let cursor: string | undefined;
    for (;;) {
      const page = await admin.listScopes(actor, { tenantId: tenant.id, vertical: spelling, status: ['active'], limit: LIST_PAGE_MAX, ...(cursor ? { cursor } : {}) });
      scopes.push(...page);
      if (page.length < LIST_PAGE_MAX) break;
      cursor = page.at(-1)!.id;
    }
  }
  const masterApp = peopleMasterAppIn(
    scopes.map((s) => ({ ...s, createdAt: s.createdAt ?? '' })),
    tenant,
    master,
  );
  const binding = await admin.peerBinding(actor, tenant.id, caller.id, vertical);
  return peopleMasterUnbound(masterApp, target.vertical, binding) ? { master } : null;
}
