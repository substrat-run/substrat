/**
 * Track B, the end form (`scope-end-form.ts`): the hold of one script against a change of what it binds as
 * `SCOPE`, and who takes it. A change holds the script alone; everything that could make its judgement untrue
 * shares it: a facet move or rollback, a restore, a rewind, a load of a scope, a first provision, an upload,
 * and every write of the script's settings, which sends back the bindings it read before.
 */
import { substratError, type PlatformActorId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';

/** Why an upload or a door was refused for what the script binds as `SCOPE`. */
export const SCOPE_END_FORM_REASON = 'scope_end_form';
/** A hold of a script outlives one request; one left by a run that stopped lapses. */
export const SCRIPT_FORM_HOLD_MS = 15 * 60_000;
export const scriptFormHoldKey = (ref: string): string => `scope-form:${ref}`;
export const scopeFormRefusal = (text: string) => substratError('conflict', text, { reason: SCOPE_END_FORM_REASON });

/** What the hold needs of the directory. One without the record keeps no script's form, so there is nothing to hold. */
export type ScriptFormAdmin = Partial<Pick<HostAdmin, 'scriptScopeForm' | 'holdStoreDriver' | 'releaseStoreDriverHold'>>;

/**
 * Run `work` with the script held against a change of its form. Refused while one is under way. `settled`
 * refuses a turned script too: no scope moves between forms where only one is bound.
 */
export async function withScriptForm<T>(
  { admin, actor }: { readonly admin: ScriptFormAdmin; readonly actor: PlatformActorId },
  ref: string | null | undefined,
  what: string,
  settled: boolean,
  work: () => Promise<T>,
): Promise<T> {
  if (!ref || !admin.scriptScopeForm || !admin.holdStoreDriver) return work();
  const hold = { driver: scriptFormHoldKey(ref), holder: ulid() };
  const changing = () => scopeFormRefusal(`${what} was refused: what the script '${ref}' binds as SCOPE is being changed. Nothing was asked; try again once that has finished`);
  if (!(await admin.holdStoreDriver(actor, { ...hold, mode: 'shared', ttlMs: SCRIPT_FORM_HOLD_MS }))) throw changing();
  try {
    // Read once it is held: a change that ended, or stopped half way, before the hold is on record by now.
    const form = await admin.scriptScopeForm(actor, ref);
    if (form && form.state !== 'supervised') throw changing();
    if (form && settled) throw scopeFormRefusal(`${what} was refused: every scope on '${ref}' is in a facet and the script binds no other form. Staff take the script back first. Nothing was asked`);
    return await work();
  } finally {
    await admin.releaseStoreDriverHold?.(actor, hold).catch(() => undefined);
  }
}
