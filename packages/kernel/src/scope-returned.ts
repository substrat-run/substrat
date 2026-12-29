import type { ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from './scope-host.js';

declare const setTimeout: (fn: () => void, ms: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

/** A held scope that is active again: unsuspended, or unarchived. */
export interface ReturnedScope {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/**
 * A host option: work to do once a held scope is active again. The platform runs the scope's waiting
 * intents, which nothing asks for while it is held. A host calls it last in `unsuspendScope` and
 * `unarchiveScope`, when the directory says `active` and the scope has been told, through
 * {@link afterScopeReturns}: bounded in time, and never able to fail or undo the return. Not called by an
 * activation, which starts a scope that held nothing back.
 */
export type AfterScopeReturns = (scope: ReturnedScope, host: ScopeHost) => Promise<void>;

/** The longest an unsuspend or an unarchive waits for {@link AfterScopeReturns}. */
export const AFTER_SCOPE_RETURNS_MS = 15_000;

/** Run `hook` for `scope`, waiting at most `ms`. A throw is swallowed (a hook says its own failures), and one past `ms` finishes on its own. */
export async function afterScopeReturns(
  hook: AfterScopeReturns | undefined,
  scope: ReturnedScope,
  host: ScopeHost,
  ms: number = AFTER_SCOPE_RETURNS_MS,
): Promise<void> {
  if (!hook) return;
  let timer: unknown;
  try {
    await Promise.race([
      Promise.resolve()
        .then(() => hook(scope, host))
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
