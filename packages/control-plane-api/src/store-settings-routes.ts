/**
 * The control plane's half of a store's settings (D-100): which store a settings route addresses,
 * what it refuses before anything is signed, and how a store's answer to a write becomes the
 * route's answer and its admin-log outcome. The three routes are mounted in `api.ts`, beside the
 * other scope routes; this module holds what they judge.
 *
 * - `GET /tenants/:t/scopes/:s/stores/:binding/settings` lists the namespaces the store's release
 *   takes, each with its document, after one check of the place (`substrat.read-settings` per
 *   namespace);
 * - `GET …/settings/:namespace` reads one document (`substrat.read-settings`);
 * - `PUT …/settings/:namespace` writes one (`substrat.write-settings`), and every write the plane
 *   signs leaves one `setStoreSettings` row on the admin log, whatever came of it. A call the
 *   platform's caller refused before it signed (`storeCallNotSent`) leaves none.
 *
 * Before anything is signed: the scope is the tenant's and not reaped, the binding is one the version
 * the scope runs declares (`runningVersionStoresOf`, as a restore reads it), and the namespace is one
 * every release the driver's scripts may run takes (`runningStoreSettingsOf`, the read the restore's
 * drop rule makes, so the routes and the restore agree on which release runs). A release with no
 * settings fact takes none, so it is never sent either operation.
 *
 * The store's own answer is read from the `StoreError` the platform's caller threw, never from the
 * plane's sentence about it: the route needs its code, the conflict's revision and the refusal's
 * sentence.
 */
import {
  isPlatformStoreCode,
  STORE_FENCED_CODE,
  STORE_SETTINGS_REFUSAL,
  StoreError,
  storeSettingsConflictBody,
  storeSettingsNamespace,
  type ErrorCode,
  type PlatformActorId,
  type ScopeId,
  type StoreDriverRegistration,
  type StoreSettingsWriteOutcome,
  type TenantId,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import { runningVersionStoresOf, type PlatformScopeStoreTarget } from './platform-scope-stores.js';
import { runningStoreSettingsOf } from './store-releases.js';

/**
 * A settings route's refusal, decided by the plane or relayed from the store, answered as a problem
 * document: by its taxonomy `code` when the catalog's status is the one meant, else by `status`
 * alone. `carried` rides beside it: the store's `storeCode`, and a conflict's `revision`.
 */
export class StoreSettingsRefusal extends Error {
  constructor(
    readonly answer: { readonly code: ErrorCode } | { readonly status: number },
    message: string,
    readonly carried?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'StoreSettingsRefusal';
  }
}

/** The store a settings route addresses, and the namespaces the release it runs takes. */
export interface StoreSettingsPlace {
  readonly target: PlatformScopeStoreTarget;
  readonly namespaces: readonly string[];
}

/**
 * The store `binding` of a tenant's scope, as the version the scope runs declares it, with the
 * namespaces its driver's running releases take (`[]` when any of them records no settings fact).
 * Refused (404) for a scope that is not the tenant's or a binding the version does not declare, and
 * (409) for a reaped scope. A read the plane cannot make refuses as `ControlPlaneError` (503).
 */
export async function storeSettingsPlaceOf(
  admin: HostAdmin,
  actor: PlatformActorId,
  where: { readonly tenantId: TenantId; readonly scopeId: ScopeId; readonly binding: string },
  drivers?: readonly StoreDriverRegistration[],
): Promise<StoreSettingsPlace> {
  const { tenantId, scopeId, binding } = where;
  const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (!scope) throw new StoreSettingsRefusal({ code: 'not_found' }, `unknown scope for tenant: (${tenantId}, ${scopeId})`);
  // A reaped scope's stores are gone, and a call would wake an empty object.
  if (scope.status === 'reaped') {
    throw new StoreSettingsRefusal({ code: 'conflict' }, `scope ${scopeId} is reaped; its stores are gone`);
  }
  const store = scope.vertical ? (await runningVersionStoresOf(admin, actor, scope, drivers)).find((s) => s.binding === binding) : undefined;
  if (!store || !scope.vertical) {
    throw new StoreSettingsRefusal({ code: 'not_found' }, `the version scope ${scopeId} runs declares no store '${binding}'`);
  }
  const namespaces = (await runningStoreSettingsOf(admin, actor, store.driver)) ?? [];
  return { target: { vertical: scope.vertical, driver: store.driver, tenantId, scopeId, binding }, namespaces };
}

/** `raw`, when it is a namespace the place's release takes; refused (404 `settings_unknown`) before anything is signed otherwise. */
export function takenNamespace(place: StoreSettingsPlace, raw: string): string {
  const parsed = storeSettingsNamespace.safeParse(raw);
  if (!parsed.success) {
    throw new StoreSettingsRefusal({ code: 'not_found' }, 'a settings namespace is a label [a-z][a-z0-9-]{0,31}', {
      storeCode: STORE_SETTINGS_REFUSAL.unknown.code,
    });
  }
  if (!place.namespaces.includes(parsed.data)) {
    throw new StoreSettingsRefusal(
      { code: 'not_found' },
      `the release store '${place.target.binding}' runs takes no settings namespace '${parsed.data}'; nothing was sent`,
      { storeCode: STORE_SETTINGS_REFUSAL.unknown.code },
    );
  }
  return parsed.data;
}

/**
 * The store's own error behind a failed call: the platform's caller throws it, or the plane's
 * `ControlPlaneError` carrying it as its cause. Undefined for anything else, a transport failure
 * included.
 */
export function storeErrorOf(error: unknown): StoreError | undefined {
  if (error instanceof StoreError) return error;
  if (error instanceof ControlPlaneError && error.cause instanceof StoreError) return error.cause;
  return undefined;
}

/** A refusal the driver or the store entry answered: a 4xx whose code is not the platform's own. */
function storeRefusal(error: unknown): StoreError | undefined {
  const store = storeErrorOf(error);
  if (!store || isPlatformStoreCode(store.storeCode) || store.storeStatus < 400 || store.storeStatus > 499) return undefined;
  return store;
}

/**
 * How a failed write ends on the admin log, and the revision the store said it holds when it said
 * one: `conflict` (with it), `fenced`, `refused` for any other refusal the store answered (the
 * document, or a namespace a release rolled out meanwhile no longer takes), and `unanswered` for the
 * rest: a call that failed on the way, a 5xx, or an answer the platform's caller judged malformed. An
 * unanswered write may have landed; the team's next read shows what the store holds.
 */
export function failedWriteOutcome(error: unknown): { outcome: StoreSettingsWriteOutcome; revisionAfter?: string | null } {
  const store = storeRefusal(error);
  if (!store) return { outcome: 'unanswered' };
  if (store.storeCode === STORE_SETTINGS_REFUSAL.conflict.code && store.storeStatus === STORE_SETTINGS_REFUSAL.conflict.status) {
    // The platform's caller checked the body before it threw this.
    const body = storeSettingsConflictBody.safeParse(store.storeBody);
    return body.success ? { outcome: 'conflict', revisionAfter: body.data.revision } : { outcome: 'conflict' };
  }
  if (store.storeCode === STORE_FENCED_CODE && store.storeStatus === 410) return { outcome: 'fenced' };
  return { outcome: 'refused' };
}

/**
 * A store's refusal as the route answers it, with the store's code beside it: a conflict carries the
 * revision stored now, and a refused document the driver's sentence, shown to the team as it is. Any
 * other 4xx of the driver's is 422.
 * Undefined for a failure that is no refusal of the store's; the route relays that one as it came.
 */
export function storeSettingsRefusalOf(error: unknown, place: StoreSettingsPlace, namespace: string): StoreSettingsRefusal | undefined {
  const store = storeRefusal(error);
  if (!store) return undefined;
  const carried = { storeCode: store.storeCode };
  const { binding } = place.target;
  if (store.storeCode === STORE_SETTINGS_REFUSAL.conflict.code && store.storeStatus === STORE_SETTINGS_REFUSAL.conflict.status) {
    const body = storeSettingsConflictBody.safeParse(store.storeBody);
    return new StoreSettingsRefusal(
      { code: 'conflict' },
      `another write of '${namespace}' in store '${binding}' came first; read it again`,
      body.success ? { ...carried, revision: body.data.revision } : carried,
    );
  }
  if (store.storeCode === STORE_SETTINGS_REFUSAL.unknown.code && store.storeStatus === STORE_SETTINGS_REFUSAL.unknown.status) {
    return new StoreSettingsRefusal({ code: 'not_found' }, `store '${binding}' takes no settings namespace '${namespace}'`, carried);
  }
  if (store.storeCode === STORE_SETTINGS_REFUSAL.refused.code && store.storeStatus === STORE_SETTINGS_REFUSAL.refused.status) {
    const message = (store.storeBody as { message?: unknown } | undefined)?.message;
    const sentence = typeof message === 'string' && message.trim() !== '' ? message : `store '${binding}' did not take the document for '${namespace}'`;
    return new StoreSettingsRefusal({ status: STORE_SETTINGS_REFUSAL.refused.status }, sentence, carried);
  }
  if (store.storeCode === STORE_FENCED_CODE && store.storeStatus === 410) {
    return new StoreSettingsRefusal({ status: 410 }, `store '${binding}' is fenced for the scope's deletion and takes no write`, carried);
  }
  // Any other refusal is the driver's, answered 422 with its code: relayed at its own status, a 401
  // or a 403 would read as the caller's own credential failing.
  return new StoreSettingsRefusal(
    { status: STORE_SETTINGS_REFUSAL.refused.status },
    `store '${binding}' refused the settings call for '${namespace}' (${store.storeCode})`,
    carried,
  );
}

/**
 * What a failed settings call answers: the store's refusal (`storeSettingsRefusalOf`), the plane's own
 * refusal as it came (a call refused before it was signed among them), a store failure at its status,
 * and a call that failed on the way as 502.
 */
export function storeSettingsCallFailure(error: unknown, place: StoreSettingsPlace, namespace: string): StoreSettingsRefusal | ControlPlaneError {
  const refusal = storeSettingsRefusalOf(error, place, namespace);
  if (refusal) return refusal;
  if (error instanceof ControlPlaneError) return error;
  const store = storeErrorOf(error);
  if (store) return new ControlPlaneError(store.storeStatus, store.message, undefined, { cause: store });
  return new ControlPlaneError(502, `store '${place.target.binding}' did not answer the settings call`, undefined, { cause: error });
}
