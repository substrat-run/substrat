import { ATTACHMENT_BLOB_BINDING, bareSlug, unreachedStore, type PlatformActorId, type TenantId, type UnreachedStore, type Vertical } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { mapError } from './errors.js';

/**
 * #37: the databases and file buckets a tenant's apps keep outside their scopes, which no subject erasure reaches.
 * Read from the ledger, never from what the running version declares: a store an earlier version declared is still there.
 */

const KEPT_FILES_REASON = "the files attached to the app's records are kept: an erasure deletes no file";
const APP_STORE_REASON = 'an erasure does not reach a store the app keeps for the tenant, so the person may still be in it';

/** Whether one of two names is the other without its team's prefix (#417): they may be of one app. */
const aliased = (a: string, b: string): boolean => a.includes('/') !== b.includes('/') && bareSlug(a) === bareSlug(b);

/** Whether two aliased names are registered as two apps of different owners. A name not registered is not known to be another app. */
const twoApps = (registry: readonly Pick<Vertical, 'slug' | 'ownerTenant'>[], a: string, b: string): boolean => {
  const [one, two] = [a, b].map((slug) => registry.find((v) => v.slug === slug));
  return one !== undefined && two !== undefined && one.ownerTenant !== two.ownerTenant;
};

/**
 * The stores `tenantId` has for any of `verticals`, by app and binding: never an id, never what one holds. One read of
 * each ledger, however many apps are asked about, and one of the registry where a store is recorded under an app's other name.
 */
export async function unreachedStoresOf(
  admin: Pick<HostAdmin, 'listTenantStores' | 'listBlobStores' | 'listVerticals'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  verticals: readonly (string | null | undefined)[],
): Promise<UnreachedStore[]> {
  const apps = verticals.filter((v): v is string => Boolean(v));
  if (apps.length === 0) return [];
  const [databases, buckets] = await Promise.all([admin.listTenantStores(actor, { tenantId }), admin.listBlobStores(actor, { tenantId })]);
  const held = [...databases, ...buckets];
  const registry = held.some((s) => !apps.includes(s.vertical) && apps.some((v) => aliased(s.vertical, v))) ? await admin.listVerticals(actor) : [];
  const key = (s: { vertical: string; binding: string }) => `${s.vertical} ${s.binding}`;
  return held
    .filter((s) => apps.some((v) => s.vertical === v || (aliased(s.vertical, v) && !twoApps(registry, s.vertical, v))))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
    .map(({ vertical, binding, kind }) => unreachedStore.parse({ vertical, binding, kind, reason: keepsAttachments({ binding, kind }) ? KEPT_FILES_REASON : APP_STORE_REASON }));
}

/** The bucket the platform itself declares for attachments. A receipt already counts the files kept there. */
const keepsAttachments = (s: Pick<UnreachedStore, 'binding' | 'kind'>): boolean => s.kind === 'blob' && s.binding === ATTACHMENT_BLOB_BINDING;

/** The stores an erasure stays open for: each one the app declared itself, which nothing else tells anyone of. */
export const holdingOpen = (stores: readonly UnreachedStore[]): UnreachedStore[] => stores.filter((s) => !keepsAttachments(s));

const named = (stores: readonly UnreachedStore[]): string => stores.map((s) => `${s.binding} of ${s.vertical}`).join(', ');

/** `text` with what it leaves out of the attachment buckets, which keep nothing open; unchanged with none. */
export const withKeptFiles = (text: string, stores: readonly UnreachedStore[]): string => {
  const kept = stores.filter(keepsAttachments);
  if (kept.length === 0) return text;
  const files = `iles are kept in ${named(kept)}: an erasure deletes no file`;
  return text.endsWith('.') ? `${text} F${files}.` : `${text}; f${files}`;
};

/** Why an erasure owed at a removed install stays owed: the app's own stores there, or null with none. */
export const removedInstallReasonOf = (scopeId: string, stores: readonly UnreachedStore[]): string | null => {
  const open = holdingOpen(stores);
  return open.length > 0
    ? `scope ${scopeId} is gone, but the tenant's ${named(open)} is still there and may hold the person; no erasure reaches it, and this stays owed until it is deleted`
    : null;
};

/** The two fields a receipt and a status carry. A ledger that cannot be read is said so, never nothing. */
export async function unreachedStoresSeen(
  ...of: Parameters<typeof unreachedStoresOf>
): Promise<{ stores: UnreachedStore[]; unreachedStoresUnread?: string }> {
  try {
    return { stores: await unreachedStoresOf(...of) };
  } catch (err) {
    return { stores: [], unreachedStoresUnread: `the stores kept for the tenant could not be read (${mapError(err).status}), so whether one may still hold the person is not known` };
  }
}
