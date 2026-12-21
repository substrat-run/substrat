/**
 * The contract bindings of a local run (app-contracts §5, §6): which served app each contract a
 * served app USES is bound to, as the provision of the offering app carries them.
 *
 * Hosted, a tenant's admin binds an install to the install that offers what it uses, and the control
 * plane delivers the offering install's bindings on its provision, which is what admits the caller at
 * its door. A local run has one copy of each app and nobody to ask, so `serve` binds by the same rule
 * over the apps it serves: an app's use to the first one served that offers the contract with a
 * fitting shape, a plugin to the first one, not itself a plugin, that fits every use. A use nothing
 * served fits is no refusal here, only said: the app starts, and a call to it is refused at the door.
 * A use the app's `dependencies` name for one app (D-89 Q2) is bound to that app alone, as hosted.
 *
 * Declarations are read off each project's checked-in `model.json`, as a push reads them, once per
 * run: after re-emitting one, restart `serve`.
 */
import { contractUseMisfits, type contractBindingTo, type EmittedAppContracts, type z } from '@substrat-run/contracts';

/** One served app, as far as contracts go. */
export interface ServedContracts {
  slug: string;
  contracts: EmittedAppContracts;
  /** The app each use its `dependencies` entries name is for (`usedWithOf`); absent, none is named. */
  usedWith?: Readonly<Record<string, string>>;
}

/** A binding as the offering app's provision takes it. */
export type LocalContractBinding = z.infer<typeof contractBindingTo>;

export interface LocalContractBindings {
  /** By offering app, every served one present: an empty list takes back what an earlier run bound. */
  to: ReadonlyMap<string, LocalContractBinding[]>;
  /** A line for each use left unbound, and for each binding that had more than one served app to choose from. */
  notes: string[];
}

/** Bind every use among `served`, in the order they are served. Every app runs at `scopeId`, the dev node's. */
export function localContractBindings(served: readonly ServedContracts[], scopeId: LocalContractBinding['callerScopeId']): LocalContractBindings {
  const to = new Map<string, LocalContractBinding[]>(served.map((s) => [s.slug, []]));
  const notes: string[] = [];
  for (const caller of served) {
    const uses = Object.entries(caller.contracts.uses ?? {}).sort(([a], [b]) => a.localeCompare(b));
    if (uses.length === 0) continue;
    const plugin = caller.contracts.plugin === true;
    // A plugin depends on an app, never on another plugin (D-84).
    const others = served.filter((s) => s !== caller && !(plugin && s.contracts.plugin));
    const namedFor = (contract: string) => (caller.usedWith && Object.hasOwn(caller.usedWith, contract) ? caller.usedWith[contract] : undefined);
    const misfitsOf = (contract: string, offering: ServedContracts) => {
      const named = namedFor(contract);
      const offer = named === undefined || named === offering.slug ? offering.contracts.offers?.[contract] : undefined;
      return offer && contractUseMisfits(caller.contracts.uses![contract]!, offer);
    };
    const fits = (contract: string, offering: ServedContracts) => misfitsOf(contract, offering)?.length === 0;

    const bound = new Map<string, string[]>();
    const choose = (contracts: string[], candidates: ServedContracts[]) => {
      const target = candidates[0]!;
      bound.set(target.slug, [...(bound.get(target.slug) ?? []), ...contracts]);
      if (candidates.length > 1) {
        notes.push(`${caller.slug}: ${contracts.join(', ')} could be bound to ${candidates.map((c) => c.slug).join(' or ')}; bound to ${target.slug}, served first`);
      }
    };
    const hosts = plugin ? others.filter((o) => uses.every(([contract]) => fits(contract, o))) : [];
    if (hosts.length > 0) {
      choose(uses.map(([contract]) => contract), hosts);
    } else {
      for (const [contract] of uses) {
        const candidates = others.filter((o) => fits(contract, o));
        // A plugin has one host. With none that fits every use, it is bound to nothing.
        if (!plugin && candidates.length > 0) choose([contract], candidates);
        else if (candidates.length === 0) {
          const near = others.flatMap((o) => (misfitsOf(contract, o) ?? []).map((m) => `${o.slug}: ${m.path}: ${m.reason}`));
          notes.push(
            `${caller.slug}: not bound for ${contract}: ` +
              (near.length > 0 ? `its shape does not fit (${near.join('; ')})` : namedFor(contract) !== undefined
                  ? `its dependency uses it with ${namedFor(contract)}, which is not served here or does not offer it`
                  : `no ${plugin ? 'app that can be its host' : 'other app'} served here offers it`),
          );
        }
      }
      if (plugin && uses.every(([contract]) => others.some((o) => fits(contract, o)))) {
        notes.push(`${caller.slug}: a plugin has one host, and no app served here offers everything it uses; not bound`);
      }
    }
    // D-89 (row 14 step 3-3): the uses that take personal data, as a hosted binding carries them.
    const personalOf = (contracts: string[]) => contracts.filter((c) => caller.contracts.uses![c]!.personalData === true);
    // D-89 part C: the uses that act as the person, whose offered keys the caller holds only for one.
    const personOf = (contracts: string[]) => contracts.filter((c) => caller.contracts.uses![c]!.as === 'person');
    for (const [app, contracts] of bound) {
      const personal = personalOf(contracts);
      const person = personOf(contracts);
      to.get(app)!.push({
        callerScopeId: scopeId, vertical: caller.slug, contracts,
        ...(personal.length > 0 ? { personal } : {}),
        ...(person.length > 0 ? { person } : {}),
      });
    }
  }
  return { to, notes };
}
