/**
 * Track B (scope-facets.md §7 and §9): the platform's own host on a script turned to the end form. The one answer
 * every door asks, and the one place the host's bindings become that script's.
 *
 * What this module exists to exclude: a version with `SCOPE` over `ScopeDO` alone going over scopes that stand in
 * facets of `SupervisedScopeDO`, where each would be looked for in the other class and begun again, empty. Every
 * such version is refused on such a script, with one exception: the platform's host, of a build that is trusted and
 * exports the supervisor under both names. It is taken only where the script's own record says that every scope on
 * it was moved and `SCOPE` binds the supervisor class already, and it is uploaded with that binding.
 */
import { movedAppHostState, PLATFORM_HOST_CLASSES, PLATFORM_HOST_MODULE, SUPERVISED_SCOPE_CLASS, type PlatformHostBuild, type ScriptScopeForm } from '@substrat-run/contracts';
import { turnedBindings, type VerticalBundle } from './deploy.js';
import { platformHostDecision } from './platform-entry.js';

/** `takes`: this host goes onto the script. `refuse`: it is the platform's host, and may not. Null: another version, or a script not turned. */
export type HostOnTurned = { readonly takes: true } | { readonly refuse: string } | null;

/**
 * Judged by the host's digest, never by what its text says: a build that is not trusted may say anything. `again` is
 * an upload of the version the script runs already, for its keys or a store: a build that was revoked, or that a
 * risen floor left behind, passes then, since its code runs there whatever is answered, and a refusal would hold back
 * the keys alone. A build too old to export the supervisor under the name `SCOPE` binds, which only an older control
 * plane could have put there, is left to the runtime to refuse: expected, and not shown.
 */
export async function hostOnTurned(
  form: Pick<ScriptScopeForm, 'state' | 'left' | 'wayBack'> | null,
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
  builds?: readonly PlatformHostBuild[],
  again = false,
): Promise<HostOnTurned> {
  if (form?.state !== 'supervised') return null;
  const host = await platformHostDecision(bundle, builds);
  if ('refuse' in host) return { refuse: host.refuse };
  if (!host.supply) return null;
  const state = movedAppHostState(host.digest, builds);
  if (state === 'trusted' || (again && state !== 'unknown')) {
    // Under the host an old object answers nothing, and one of these holds rows that are still to be cleared.
    const left = form.left?.length ?? 0;
    return left === 0 ? { takes: true } : { refuse: `${left} scope${left === 1 ? ' has' : 's have'} a second copy in an old object there, from a way back that did not finish, which the host could not reach. Staff have to clear it first` };
  }
  const on = `Update @substrat-run/platform-host and push again${form.wayBack ? `, or promote version ${form.wayBack}, which has both scope classes` : ''}`;
  const why = {
    'too-old': `its build of the host is from before the host could serve an app whose scopes were moved into facets. ${on}`,
    revoked: `its build of the host was revoked. ${on}`,
    unknown: 'its build of the host is not one this platform trusts',
  }[state];
  return { refuse: why };
}

/** The classes a version has on the script it is judged for: what it declares and, for a host that script takes, the supervisor's. */
export function classesOnScript(declared: readonly string[] | null, host: HostOnTurned): readonly string[] | null {
  return host && 'takes' in host ? [...(declared ?? []), SUPERVISED_SCOPE_CLASS] : declared;
}

/**
 * The host's bundle as a turned script takes it. `SCOPE` binds the supervisor under the name the script's facets have
 * it by. `ScopeDO`, where the script's old objects are, is the platform's kept class there and never the host's own:
 * a late alarm on one of them would otherwise begin a supervisor over it (`withPlatformEntry`).
 */
export function hostAsEndForm(bundle: VerticalBundle): VerticalBundle | null {
  const bindings = bundle.supplyScopeFacet === true ? turnedBindings(bundle.bindings, bundle.entry) : null;
  if (!bindings) return null;
  const { keepSupervisorClass: _kept, ...rest } = bundle;
  return { ...rest, doClasses: [...new Set([...bundle.doClasses, SUPERVISED_SCOPE_CLASS])], bindings, supervisorAsScope: true };
}

/**
 * Why the platform's host cannot be served from a script that has run `ran`, or null: a class of the app's own among
 * them, which the host does not export. Its objects hold what the app keeps there, and the runtime refuses the upload.
 * `supplied` are the classes the platform puts beside the version's entry.
 */
export function classesHostLacks(entry: string, ran: readonly string[] | undefined, supplied: readonly string[]): string | null {
  if (entry !== PLATFORM_HOST_MODULE || !ran) return null;
  const lost = ran.filter((cls) => !PLATFORM_HOST_CLASSES.includes(cls) && !supplied.includes(cls));
  if (lost.length === 0) return null;
  return `the script has run ${lost.join(', ')}, and the platform's host exports no such class: what the app keeps there would be out of reach. ` +
    'An app with a data class of its own stays on its own entry. Nothing was moved or changed';
}
