import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import { ownDatabasesLeft, type StateAdmin } from './uncarried-state.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * What a scope moved onto another app would not have there: its files, in the tenant's bucket, and the tenant's
 * database. The directory's ledger holds both under the app's name, so a move within the app finds them where they
 * are, and one onto another app is given that app's own. The same goes for a database the app names by id in its
 * own configuration, unless the other app names that one too. Each is named as a person reads it, with its binding.
 */
export async function storesNotMoved(
  admin: Pick<HostAdmin, 'listTenantStores' | 'listBlobStores'> & StateAdmin,
  actor: PlatformActorId,
  scope: Pick<Scope, 'id' | 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>,
  /** The deployment that holds the scope's data now. */
  source: Pick<VerticalClient, 'listScopeTables'>,
  /** The version it would run there. */
  target: { slug: string; versionId: string },
): Promise<string[]> {
  if (!scope.vertical) return [];
  const of = { tenantId: scope.tenantId, vertical: scope.vertical };
  const [databases, buckets, own, tables] = await Promise.all([
    admin.listTenantStores(actor, of), admin.listBlobStores(actor, of), ownDatabasesLeft(admin, actor, scope, target),
    // A client assembled from part of one has no such read, as `sealedMarkOf` allows for.
    typeof source.listScopeTables === 'function' ? source.listScopeTables(scope.id) : [],
  ]);
  const files = tables.find((t) => t.name === '_substrat_attachments')?.rowCount ?? 0;
  const bindings = (rows: readonly { binding: string }[]) => [...new Set(rows.map((r) => r.binding))].sort();
  return [
    ...(files > 0 ? [`${files} attached ${files === 1 ? 'file' : 'files'}${buckets.length > 0 ? ` in ${bindings(buckets).join(', ')}` : ''}`] : []),
    ...bindings(databases).map((binding) => `the tenant's database ${binding}`),
    ...(own?.map((binding) => `the app's own database ${binding}`) ?? ["a database of the app's own, if it has one, which could not be read"]),
  ];
}

/** The refusal of a move onto `target` that would part a scope from `stores`, or undefined where it keeps none. */
export const storesNotMovedRefusal = (scope: Pick<Scope, 'id' | 'vertical'>, target: string, stores: readonly string[]): ControlPlaneError | undefined =>
  stores.length === 0 ? undefined : new ControlPlaneError(
    409,
    `scope ${scope.id} keeps data in '${scope.vertical}' that a move onto another app does not take along: ${stores.join('; ')}. ` +
      `It was not moved onto '${target}', nothing was copied, and it is served as it was`,
  );
