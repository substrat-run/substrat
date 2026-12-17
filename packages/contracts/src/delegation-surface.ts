/**
 * A vertical's declared delegations (#3161) judged against its permission surface: the one
 * reading `lint:permissions` (`tools/permission-diff.mts`), `buildPermissionRegistry` and so
 * `substrat push` all apply, so none of them can admit a delegated key another refuses.
 *
 * A delegation's keys are a ceiling over what the PERSON holds here. A key no module declares can
 * never be held, and a key declared `holder: 'system'` is never a person's, so either one is a
 * ceiling that admits nothing while reading as one that works.
 *
 * The person's own keys (`permissions: 'own'`, #3360) list none, so they are never an offence:
 * whatever the person holds here is a key some module declares and no system principal's.
 *
 * Pure and dependency-free, so `tools/` can load it from source.
 */

/** `OWN_KEYS` in `delegations.ts`, spelled here so this file imports nothing. */
const OWN = 'own';

/** The part of a module a delegation is read from: its manifest's id and `delegations`. */
export interface DelegationSource {
  manifest: {
    id: string;
    /** `actor` names an app; `contract` (D-89, row 14) a contract this vertical offers, instead. */
    delegations?: readonly { actor?: string; contract?: string; permissions: readonly string[] | 'own'; channels?: readonly string[] }[];
  };
}

export interface DelegationOffence {
  module: string;
  /** The app the delegation names, or the contract it names instead. */
  actor: string;
  key: string;
  /** `undeclared`: no module declares the key. `reserved`: a module declares it `holder: 'system'`. */
  reason: 'undeclared' | 'reserved';
}

/** Every delegated key that is undeclared or reserved, in module, delegation and key order. */
export function delegationOffences(
  modules: readonly DelegationSource[],
  declared: { has(key: string): boolean },
  reserved: { has(key: string): boolean },
): DelegationOffence[] {
  const out: DelegationOffence[] = [];
  for (const m of modules) {
    for (const d of m.manifest.delegations ?? []) {
      const actor = d.actor ?? d.contract ?? '';
      for (const key of d.permissions === OWN ? [] : d.permissions) {
        if (!declared.has(key)) out.push({ module: m.manifest.id, actor, key, reason: 'undeclared' });
        else if (reserved.has(key)) out.push({ module: m.manifest.id, actor, key, reason: 'reserved' });
      }
    }
  }
  return out;
}

/** One offence as `lint:permissions` lists it: ``delegation `todo` → `notes:read` ``. */
export function delegationOffenceLine(o: Pick<DelegationOffence, 'actor' | 'key'>): string {
  return `delegation \`${o.actor}\` → \`${o.key}\``;
}

/** The refusal for delegated keys reserved to a system principal, naming the vertical (`where`) and each one. */
export function reservedDelegationMessage(where: string, offences: readonly Pick<DelegationOffence, 'actor' | 'key'>[]): string {
  return (
    `${where} delegates ${offences.length} key(s) reserved to a system principal:\n` +
    offences.map((o) => `    ${delegationOffenceLine(o)}`).join('\n') +
    `\n\n  A delegated call runs as the person, and no person holds a key declared\n` +
    `  \`holder: 'system'\`, so the delegation could never use it. Remove it from the delegation.`
  );
}
