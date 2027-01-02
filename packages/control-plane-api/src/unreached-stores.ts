import { ATTACHMENT_BLOB_BINDING, unreachedStore, unreachedStoreName, type PlatformActorId, type SaidToHoldNoPeople, type Scope, type ScopeId, type TenantId, type UnreachedStore } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { mapError } from './errors.js';
import { unaskedStorageOf } from './unasked-storage.js';

/**
 * #37: the databases and file buckets a tenant's apps keep outside their scopes, which no subject erasure reaches.
 * Read from the ledger, never from what the running version declares: a store an earlier version declared is still there.
 */

const KEPT_FILES_REASON = "the files attached to the app's records are kept: an erasure deletes no file";
const APP_STORE_REASON = 'an erasure does not reach a store the app keeps for the tenant, so the person may still be in it';

/** A store of the ledger recorded under `vertical`'s registered name, or under its bare name on either side. */
const isOf = (store: string, vertical: string): boolean => {
  const bare = (slug: string) => slug.slice(slug.indexOf('/') + 1);
  return store === vertical || ((!store.includes('/') || !vertical.includes('/')) && bare(store) === bare(vertical));
};

/**
 * The stores `tenantId` has for any of `verticals`, by app and binding: never an id, never what one holds. One read of
 * each ledger, however many apps are asked about.
 */
export async function unreachedStoresOf(
  admin: Pick<HostAdmin, 'listTenantStores' | 'listBlobStores'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  verticals: readonly (string | null | undefined)[],
): Promise<UnreachedStore[]> {
  const apps = verticals.filter((v): v is string => Boolean(v));
  if (apps.length === 0) return [];
  const [databases, buckets] = await Promise.all([admin.listTenantStores(actor, { tenantId }), admin.listBlobStores(actor, { tenantId })]);
  const key = (s: { vertical: string; binding: string }) => `${s.vertical} ${s.binding}`;
  return [...databases, ...buckets]
    .filter((s) => apps.some((v) => isOf(s.vertical, v)))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
    .map(({ vertical, binding, kind }) => unreachedStore.parse({ vertical, binding, kind, reason: keepsAttachments({ binding, kind }) ? KEPT_FILES_REASON : APP_STORE_REASON }));
}

/** The bucket the platform itself declares for attachments. A receipt already counts the files kept there. */
const keepsAttachments = (s: { readonly kind: string; readonly binding?: string }): boolean => s.kind === 'blob' && s.binding === ATTACHMENT_BLOB_BINDING;

/** The stores an erasure stays open for: each one the app declared itself, which nothing else tells anyone of. */
export const holdingOpen = (stores: readonly UnreachedStore[]): UnreachedStore[] => stores.filter((s) => !keepsAttachments(s));

const named = (stores: readonly UnreachedStore[]): string => stores.map((s) => `${unreachedStoreName(s)} of ${s.vertical}`).join(', ');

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

/** `reason`, of an erasure settled at a removed install, with what is left of the app's own storage and was never asked. */
export const withUnasked = (reason: string, unasked: Awaited<ReturnType<typeof unaskedStorageOf>> | null): string => [
  reason,
  ...(unasked?.stores.length ? [`no erasure asks ${named(unasked.stores)}, which may still hold the person`] : []),
  ...(unasked?.unread ?? []),
].join('; ');

/** What an erasure did not reach of a scope's storage, and what it leaves unread. */
export interface StoresSeen {
  readonly stores: UnreachedStore[];
  readonly unreachedStoresUnread?: string;
  readonly saidToHoldNoPeople?: SaidToHoldNoPeople[];
}

/**
 * The fields a receipt and a status carry for `scopes`, the erased one, the apps that take their people from it and the forks of each: the
 * tenant's stores by app (`verticals`, an uninstalled one's included), and each scope's own classes and shared stores. A
 * read that fails is said so, never nothing, and takes nothing away from what the others found.
 */
export async function unreachedStoresSeen(
  admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId,
  verticals: readonly (string | null | undefined)[], scopes: readonly (Scope | { readonly scopeId: string; readonly vertical: string })[],
  gone: readonly string[] = [],
  /** What the caller could not read of `scopes` itself. */
  unlisted: readonly string[] = [],
): Promise<StoresSeen> {
  const stores = new Map<string, UnreachedStore>();
  const said = new Map<string, SaidToHoldNoPeople>();
  const unread: string[] = [...unlisted];
  const add = (found: readonly UnreachedStore[]) => { for (const s of found) stores.set(`${s.vertical} ${unreachedStoreName(s)} ${s.kind}`, s); };
  try {
    add(await unreachedStoresOf(admin, actor, tenantId, verticals));
  } catch (err) {
    unread.push(`the stores kept for the tenant could not be read (${mapError(err).status})`);
  }
  for (const at of scopes) {
    try {
      // A scope the directory has no record of ran where its app is served, as far as anyone can tell now.
      const scope = 'id' in at ? at : await admin.getScopeRecord(actor, tenantId, at.scopeId as ScopeId)
        ?? { tenantId, id: at.scopeId as ScopeId, vertical: at.vertical, verticalVersionId: null, servingRef: (await admin.verticalServing(actor, at.vertical))?.ref ?? null };
      const own = await unaskedStorageOf(admin, actor, scope, gone);
      add(own.stores);
      for (const s of own.said) said.set(`${s.vertical} ${s.name}`, s);
      unread.push(...own.unread);
    } catch (err) {
      unread.push(`the storage '${at.vertical}' declares could not be read (${mapError(err).status})`);
    }
  }
  return {
    stores: [...stores.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, s]) => s),
    ...(unread.length > 0 ? { unreachedStoresUnread: `${[...new Set(unread)].join('; ')}, so whether the person may still be there is not known` } : {}),
    ...(said.size > 0 ? { saidToHoldNoPeople: [...said.values()] } : {}),
  };
}
