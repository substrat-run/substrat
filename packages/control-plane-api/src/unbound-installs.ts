/**
 * `GET /unbound-installs` (contracts' `unbound-installs.ts`): the installs with no version bound, and what each
 * one serves. It reads and writes nothing: no bind, no adopt, no reconcile, and no call into an app.
 *
 * Bounded per page, with `limit` at most `UNBOUND_INSTALLS_PAGE_MAX`: one page of the directory's scopes, one
 * listing of the dispatch namespace, one resolution per (tenant, app) on the page, and at most three log reads
 * and one environment read for each install it answers, `AT_ONCE` installs at a time.
 */
import type { PlatformActorId, Scope, UnboundInstall, UnboundInstallBySlug, UnboundInstallProvision, UnboundInstallServes, UnboundInstallsPage, UnboundInstallsQuery } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { namedEnvironmentOf } from './environment-reconcile.js';

/** The failure rows that name a scope and say its provision did not complete. */
export const SCOPE_PROVISION_FAILED_OPERATION = 'scope.provision.reconcile';
export const SWEEP_PROVISION_FAILED_OPERATION = 'sweep.provision-reconcile';
const FAILED_OPERATIONS = [SCOPE_PROVISION_FAILED_OPERATION, SWEEP_PROVISION_FAILED_OPERATION];

const AT_ONCE = 10;
/** Receipt rows read back for the newest that names a version: a cleared receipt is written as one naming none. */
const RECEIPT_ROWS = 5;

export interface UnboundInstallsDeps {
  admin: Pick<HostAdmin, 'listScopes' | 'listEnvironments' | 'auditLog' | 'listOpsFailures'>;
  actor: PlatformActorId;
  /** The script on the scope's record, as every other reader asks it. */
  routeOf(scope: Scope): Promise<string | null>;
  /**
   * The script the app's name resolves to for this scope, by the ladder every platform call climbs; null where it
   * resolves to none. Throws where that cannot be told.
   */
  slugScript(scope: Scope): Promise<string | null>;
  listScripts?: () => Promise<readonly string[]>;
}

export async function readUnboundInstalls(deps: UnboundInstallsDeps, query: UnboundInstallsQuery): Promise<UnboundInstallsPage> {
  const { admin, actor } = deps;
  const { vertical, status, cursor, limit } = query;
  const listed = await admin.listScopes(actor, {
    ...(vertical ? { vertical } : {}), ...(status ? { status } : {}), ...(cursor ? { cursor } : {}),
    limit, unsettled: 'unbound installs',
  });
  const unbound = listed.filter((s) => s.vertical !== null && s.verticalVersionId === null);

  let names: Promise<ReadonlySet<string> | null> | undefined;
  /** Null: not known. A listing that fails, or names nothing at all, says nothing of any script. */
  const exists = async (script: string): Promise<boolean | null> => {
    names ??= (async () => {
      try {
        const all = await deps.listScripts?.();
        return all?.length ? new Set(all) : null;
      } catch (e) {
        console.warn('unbound installs: the dispatch namespace could not be listed', { err: e instanceof Error ? e.message : String(e) });
        return null;
      }
    })();
    const all = await names;
    return all ? all.has(script) : null;
  };

  const resolutions = new Map<string, Promise<{ script: string | null } | null>>();
  const resolve = (scope: Scope): Promise<{ script: string | null } | null> => {
    const key = `${scope.tenantId} ${scope.vertical}`;
    let found = resolutions.get(key);
    if (!found) {
      found = deps.slugScript(scope).then((script) => ({ script }), () => null);
      resolutions.set(key, found);
    }
    return found;
  };

  const describe = async (scope: Scope): Promise<UnboundInstall> => {
    const [record, named, environment, provision] = await Promise.all([
      deps.routeOf(scope).then((script) => ({ script }), () => null),
      resolve(scope),
      namedEnvironmentOf(admin, actor, scope).then((name) => ({ name }), () => null),
      provisionOf(deps, scope),
    ]);
    const bySlug: UnboundInstallBySlug = !named
      ? { resolved: 'not known' }
      : named.script === null
        ? { resolved: 'nothing' }
        : { resolved: 'script', script: named.script, exists: await exists(named.script) };
    let serves: UnboundInstallServes;
    if (!record) serves = 'not known';
    else if (record.script !== null) {
      const there = await exists(record.script);
      serves = there === null ? 'not known' : there ? 'its own script' : 'nothing';
    } else if (bySlug.resolved === 'script') {
      serves = bySlug.exists === null ? 'not known' : bySlug.exists ? "the app's serving script by name" : 'nothing';
    } else serves = bySlug.resolved;
    return {
      vertical: scope.vertical!,
      tenantId: scope.tenantId,
      scopeId: scope.id,
      status: scope.status,
      kind: isPrimaryScope(scope) ? 'production'
        : !environment ? 'not known'
          : environment.name !== null ? 'environment'
            : scope.kind === 'preview' ? 'preview' : 'fork',
      environment: environment?.name ?? null,
      createdAt: scope.createdAt,
      scriptOnRecord: record?.script ?? null,
      bySlug,
      provision,
      serves,
    };
  };

  const entries: UnboundInstall[] = [];
  for (let i = 0; i < unbound.length; i += AT_ONCE) {
    entries.push(...await Promise.all(unbound.slice(i, i + AT_ONCE).map(describe)));
  }
  const last = listed.at(-1);
  return { entries, nextCursor: listed.length === limit && last ? last.id : null };
}

/** The newest of the scope's receipt and its failure rows. A read that fails leaves the whole answer not known. */
async function provisionOf({ admin, actor }: UnboundInstallsDeps, scope: Scope): Promise<UnboundInstallProvision> {
  try {
    const [receipts, ...failures] = await Promise.all([
      admin.auditLog(actor, { tenantId: scope.tenantId, scopeId: scope.id, action: 'markScopeProvisioned', order: 'desc', limit: RECEIPT_ROWS }),
      ...FAILED_OPERATIONS.map((operation) => admin.listOpsFailures(actor, { scopeId: scope.id, operation, limit: 1 })),
    ]);
    const succeededAt = receipts.find((r) => typeof (r.after as { versionId?: unknown } | null)?.versionId === 'string')?.at ?? null;
    const failedAt = failures.flatMap((rows) => rows.map((r) => r.at)).sort().at(-1) ?? null;
    if (failedAt !== null && (succeededAt === null || failedAt > succeededAt)) return { recorded: true, lastOutcome: 'failed', at: failedAt };
    // A receipt on the row with no log row left to date it is still a success.
    const succeeded = succeededAt !== null || scope.provisionedVersionId !== null;
    return { recorded: succeeded, lastOutcome: succeeded ? 'succeeded' : null, at: succeededAt };
  } catch (e) {
    console.warn('unbound installs: the provision records could not be read', { scopeId: scope.id, err: e instanceof Error ? e.message : String(e) });
    return { recorded: null, lastOutcome: null, at: null };
  }
}
