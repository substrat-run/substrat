import type { ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from './scope-host.js';

declare const setTimeout: (fn: () => void, ms: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

/** A held scope that is active again: unsuspended, unarchived, or active under a tenant that is active again. */
export interface ReturnedScope {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/**
 * A host option: work to do once a held scope is active again. The platform runs the scope's waiting
 * intents, which nothing asks for while it is held. A host calls it last in `unsuspendScope` and
 * `unarchiveScope`, and in a `setTenantStatus` that makes a tenant active again for each of its active scopes,
 * when the directory says `active` and the scope has been told, through {@link afterScopeReturns}: bounded in
 * time, and never able to fail or undo the return. Not called by an activation, which starts a scope that held
 * nothing back.
 */
export type AfterScopeReturns = (scope: ReturnedScope, host: ScopeHost) => Promise<void>;

/** The longest a return waits for {@link AfterScopeReturns}, a tenant's for all its scopes together. */
export const AFTER_SCOPE_RETURNS_MS = 15_000;

/** How many scopes of a returning tenant the hook runs for at once. */
const RETURNED_SCOPES_AT_ONCE = 10;

/**
 * Run `hook` for what returned, waiting at most `ms`: one scope, or the scopes a tenant's return lists, a few at a
 * time. A throw is swallowed, a failed listing's included (a hook says its own failures), and one past `ms`
 * finishes on its own.
 */
export async function afterScopeReturns(
  hook: AfterScopeReturns | undefined,
  returned: ReturnedScope | (() => readonly ReturnedScope[] | Promise<readonly ReturnedScope[]>),
  host: ScopeHost,
  ms: number = AFTER_SCOPE_RETURNS_MS,
): Promise<void> {
  if (!hook) return;
  let timer: unknown;
  try {
    await Promise.race([
      (async () => {
        const scopes = typeof returned === 'function' ? await returned() : [returned];
        for (let i = 0; i < scopes.length; i += RETURNED_SCOPES_AT_ONCE) {
          await Promise.allSettled(scopes.slice(i, i + RETURNED_SCOPES_AT_ONCE).map(async (scope) => hook(scope, host)));
        }
      })().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
