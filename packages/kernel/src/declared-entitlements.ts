/**
 * K-82, #1343 phase 2b: a host's entitlements, declared in its code, answered by the §4.3 gate in
 * place of the stored grants while `active()` answers true.
 *
 * The dashboard's `dashboard` and `invites` entitlements say what its own two modules may do in the
 * team's dashboard scope. As stored rows of the shared tenant they would entitle the invites module in
 * every app of the team that composes it (constraint 2 of the brief), so the dashboard holds them as a
 * constant of its host instead, and no stored grant is read.
 *
 * Fail closed, in both directions:
 *
 * - While active, the declared set is the WHOLE answer. A key it does not name is not held, whatever
 *   the stored rows say: the stored grants are never consulted as a fallback, so a stray or forged row
 *   widens nothing.
 * - A switch that cannot be read throws, and the gate's caller is refused, never admitted.
 *
 * Off, the gate reads the stored grants exactly as before, so turning it off needs no copy: nothing
 * was written while it was on.
 *
 * For the platform's own apps only. A host that declares a key is entitled to it on every tenant it
 * serves, so an app passing it would entitle itself to a module its tenant has not paid for. It is not
 * a supported option for a pushed app: a generated entry never emits it, and `renderEntry` refuses a
 * config carrying it (`PLATFORM_ONLY_HOST_OPTIONS` in model-emit).
 */
export interface DeclaredEntitlementSource {
  /** Read on every gate, as `declaredRoles`' switch is: turning it off needs no redeploy of the scopes. */
  active(): boolean;
  /** The declared keys, sorted: what the denial's server-side line names as held while active. */
  readonly keys: readonly string[];
}

/** Why a declared entitlement set cannot be a host's constant, or null. */
export function declaredEntitlementsRefusal(keys: readonly unknown[]): string | null {
  if (keys.length === 0) return 'declared entitlements: none declared (a host declaring none would refuse every gated operation)';
  const seen = new Set<string>();
  for (const key of keys) {
    if (typeof key !== 'string' || key.trim() === '' || key.trim() !== key) {
      return `declared entitlements: ${JSON.stringify(key)} is not an entitlement key`;
    }
    if (seen.has(key)) return `declared entitlements: '${key}' is declared twice`;
    seen.add(key);
  }
  return null;
}

/** A declared entitlement set as the gate reads it, refused at construction when `declaredEntitlementsRefusal` says so. */
export function declaredEntitlementSource(keys: readonly string[], active: () => boolean): DeclaredEntitlementSource {
  const refusal = declaredEntitlementsRefusal(keys);
  if (refusal) throw new Error(refusal);
  return { active, keys: Object.freeze([...keys].sort()) };
}

/**
 * What the gate reads for `key`: `undefined` while the source is absent or off (read the stored grants,
 * as before), otherwise whether the declared set names it. Never consults the stored grants while on.
 */
export function declaredEntitlementHeld(source: DeclaredEntitlementSource | undefined, key: string): boolean | undefined {
  if (source === undefined || !source.active()) return undefined;
  return source.keys.includes(key);
}
