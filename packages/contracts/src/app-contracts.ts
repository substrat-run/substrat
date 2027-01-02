import { z } from 'zod';
import {
  CONTRACT_ENTITY_HANDLES,
  contractEntityFits,
  contractEventFits,
  contractOperationFits,
  contractSchemaOutsideSubset,
  type ContractMisfit,
} from './contract-shape.js';

/**
 * An app's CONTRACTS as its `model.json` carries them (app-contracts.md §3–§4, D-84, D-89): the
 * contracts it defines, the ones it offers, the ones it uses, and whether it is a plugin.
 *
 * - **A contract** is a named set of members, each with a shape: an operation the offering app
 *   serves (the JSON Schema of its input and its output), an event it emits (its payload's) and an
 *   entity it lets other apps keep copies of (K-75): the list a copy starts from and the events
 *   that carry it on.
 * - **A definition** (`contracts`) is the owner's statement of a contract, written beside its
 *   model and versioned with that code. A match never reads it (§3): it is what a use is copied
 *   from.
 * - **An offer** names, for each member, the declared operation that serves it or the event type
 *   that carries it, and its shapes are taken from those declarations, so an offer cannot state a
 *   shape the app does not serve.
 * - **A use** states the shape of what the app relies on, usually a subset of the definition.
 * - **`plugin: true`** marks a plugin (C8). Its host is the one app its uses bind to, so a plugin
 *   uses at least one contract.
 *
 * The declaration is rendered by `appContractsOf` (operations.ts); this module is its emitted form
 * and the refusals a reader applies to it. `emittedModel` carries these fields, so `substrat push`'s
 * pre-flight and the control plane's deploy parse both refuse a malformed one, and every schema in
 * it must lie inside the comparable subset of §4, with the keyword that takes it out named.
 *
 * Nothing binds, admits or refuses an install on these yet: that is app-contracts §11 steps 3–5.
 */

const SLUG = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const NAME = '[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?';
const MAJOR = '(?:0|[1-9][0-9]*)';
const QUALIFIED = new RegExp(`^@((?:${SLUG}/)?${SLUG})/(${NAME})@(${MAJOR})$`);
const BARE = new RegExp(`^(${NAME})@(${MAJOR})$`);

/** The owner of the platform's own contracts (§3): `identity.person@1` is `@substrat/identity.person@1`. */
export const PLATFORM_CONTRACT_OWNER = 'substrat';

/** A contract's name, split: who defines it, what they call it, and the major line of its definition. */
export interface ContractName {
  /** The registry slug of the app or plugin that defines it, workspace prefix included, or `substrat`. */
  readonly owner: string;
  readonly name: string;
  readonly major: number;
  /** `@<owner>/<name>@<major>`: the one spelling `model.json` carries, so a match compares strings. */
  readonly canonical: string;
}

/**
 * Parse `@<owner>/<name>@<major>` (§3), or the bare `<name>@<major>` that names a platform contract.
 * The owner is a registry slug (`todo`, `t-abc/crm`) and the name is the last segment. Null for
 * anything else, a major with a leading zero included, so one contract has one canonical spelling.
 */
export function parseContractName(text: string): ContractName | null {
  const qualified = QUALIFIED.exec(text);
  const [owner, name, major] = qualified
    ? [qualified[1]!, qualified[2]!, qualified[3]!]
    : ((m) => (m ? [PLATFORM_CONTRACT_OWNER, m[1]!, m[2]!] : []))(BARE.exec(text));
  if (owner === undefined || name === undefined || major === undefined) return null;
  return { owner, name, major: Number(major), canonical: `@${owner}/${name}@${major}` };
}

/**
 * The platform's PROTOCOL contracts (D-89, row 14 step 4): a contract the platform defines that names
 * a protocol rather than members. `@substrat/oidc-issuer@1` promises OpenID Connect discovery, sign-in
 * and token endpoints, which an issuer serves as routes and the platform checks itself, so it has no
 * operation, event or entity to declare, and an app that serves it may have no model at all.
 *
 * Such a contract is therefore offered and used in package.json, `substrat.offers` and
 * `substrat.uses`, beside the deploy facts the capabilities lived with. That departs from
 * app-contracts C1 (offers and uses are declared in the model) for member-less platform contracts
 * only; a contract with members is declared in the model, and naming one here is refused. A push
 * folds each into the capability it stands for ({@link foldProtocolContracts}), so every reader of
 * `provides` and `requires` keeps its answer.
 */
export const PLATFORM_PROTOCOL_CONTRACTS: Readonly<Record<string, { readonly capability: string }>> = {
  '@substrat/oidc-issuer@1': { capability: 'oidc-issuer' },
};

/** package.json's offers, uses and the capabilities they stand for, as written: raw JSON, so unchecked. */
export interface ProtocolContractFoldInput {
  readonly offers?: unknown;
  readonly uses?: unknown;
  readonly provides?: unknown;
  readonly requires?: unknown;
}

export interface ProtocolContractFold {
  readonly provides: unknown;
  readonly requires: unknown;
  /** Why the declaration cannot be carried, each naming the entry. Empty when it can. */
  readonly problems: readonly string[];
  /** The capabilities written in `provides`/`requires` that a protocol contract replaces: old spellings. */
  readonly replaceable: { readonly offers: readonly string[]; readonly uses: readonly string[] };
}

/**
 * `substrat.offers` and `substrat.uses` folded into `provides` and `requires`: each protocol contract
 * named joins the list of the capability it stands for, after what is declared there already, once.
 * With neither declared the capabilities come back as they were, so an app that writes none pushes
 * what it did. A name that is not a platform protocol contract is a problem, not dropped.
 */
export function foldProtocolContracts(input: ProtocolContractFoldInput): ProtocolContractFold {
  const problems: string[] = [];
  const side = (field: 'offers' | 'uses', declared: unknown, capabilities: unknown) => {
    const already = Array.isArray(capabilities) ? capabilities.filter((c): c is string => typeof c === 'string') : [];
    const replaceable = already.filter((c) => Object.values(PLATFORM_PROTOCOL_CONTRACTS).some((p) => p.capability === c));
    if (declared === undefined) return { list: capabilities, replaceable };
    if (!Array.isArray(declared)) {
      problems.push(`substrat.${field}: a list of platform contracts, such as ["@substrat/oidc-issuer@1"]`);
      return { list: capabilities, replaceable };
    }
    // Folding must not turn a malformed legacy declaration into a valid, shorter list.
    if (capabilities !== undefined && (!Array.isArray(capabilities) || capabilities.length !== already.length)) {
      problems.push(`substrat.${field === 'offers' ? 'provides' : 'requires'}: expected a list of capability names`);
      return { list: capabilities, replaceable };
    }
    const list = [...already];
    for (const [i, raw] of declared.entries()) {
      const name = typeof raw === 'string' ? parseContractName(raw)?.canonical : undefined;
      const protocol = name ? PLATFORM_PROTOCOL_CONTRACTS[name] : undefined;
      if (!protocol) {
        problems.push(
          `substrat.${field}.${i}: '${String(raw)}' is not a platform protocol contract (${Object.keys(PLATFORM_PROTOCOL_CONTRACTS).join(', ')}); ` +
            `a contract with operations, events or entities is ${field === 'offers' ? 'offered' : 'used'} in spec/model.ts`,
        );
        continue;
      }
      if (!list.includes(protocol.capability)) list.push(protocol.capability);
    }
    return { list, replaceable };
  };
  const offered = side('offers', input.offers, input.provides);
  const used = side('uses', input.uses, input.requires);
  return { provides: offered.list, requires: used.list, problems, replaceable: { offers: offered.replaceable, uses: used.replaceable } };
}

/** A member's name within its contract: `resolve`, `profile`, `customer-created`. */
export const contractMemberName = z.string().regex(/^[a-z][a-zA-Z0-9.-]*$/, 'a member is named in lower camel or kebab case');
const memberName = contractMemberName;

/** One JSON Schema of a contract, held to the comparable subset (§4) with the keyword named. */
export const contractSchema = z.record(z.string(), z.unknown()).superRefine((schema, ctx) => {
  const problem = contractSchemaOutsideSubset(schema);
  if (problem) {
    ctx.addIssue({
      code: 'custom',
      message: `outside the comparable subset at ${problem.path || '(the schema)'}: '${problem.keyword}' ${problem.reason}`,
    });
  }
});

const definedOperation = z.object({ input: contractSchema, output: contractSchema });
const definedEvent = z.object({ payload: contractSchema });

/** One schema per kind of lifecycle event (K-75). */
const perEntityEvent = <T extends z.ZodType>(of: T) =>
  z.object({ created: of.optional(), changed: of.optional(), deleted: of.optional(), merged: of.optional(), absorbed: of.optional() });

/** An entity as a definition states it and a use relies on it. `handles` is a use's alone. */
const definedEntity = z.object({
  identity: z.string().min(1),
  row: contractSchema,
  events: perEntityEvent(definedEvent).optional(),
  handles: z.array(z.enum(CONTRACT_ENTITY_HANDLES)).optional(),
});

/** An entity as an app offers it: its own name for it, the list, and the types of each kind of event. */
const offeredEntity = z.object({
  entity: z.string().min(1),
  identity: z.string().min(1),
  list: z.object({ operation: z.string().min(1), row: contractSchema }),
  events: perEntityEvent(z.array(z.object({ type: z.string().min(1), payload: contractSchema })).min(1)),
});

/**
 * A contract's members with their shapes, as a definition and a use carry them. Not strict, as the
 * rest of `emittedModel` is not: a later emitter may add a member kind (as entities were added),
 * and a reader pinned before it must not refuse the model for it. That a contract names at least one
 * member is refused where it is declared (`appContractsOf`), for the same reason.
 */
export const emittedContractMembers = z
  .object({
    operations: z.record(memberName, definedOperation).optional(),
    events: z.record(memberName, definedEvent).optional(),
    entities: z.record(memberName, definedEntity).optional(),
  });
export type EmittedContractMembers = z.infer<typeof emittedContractMembers>;

/** An offer's members: which declared operation or emitted event serves each, and its shapes. */
export const emittedContractOffer = z
  .object({
    operations: z
      .record(
        memberName,
        z.object({
          operation: z.string().min(1),
          input: contractSchema,
          output: contractSchema,
          // D-89 (row 14 step 3-3): the output fields withheld from a use without personal data.
          personal: z.array(z.string().min(1)).optional(),
        }),
      )
      .optional(),
    events: z.record(memberName, z.object({ type: z.string().min(1), payload: contractSchema })).optional(),
    entities: z.record(memberName, offeredEntity).optional(),
  });
export type EmittedContractOffer = z.infer<typeof emittedContractOffer>;

/**
 * A use as `model.json` carries it: the members it relies on, (D-89 Q3) whom it acts as and whether
 * personal data reaches it, and (D-89, owner decision 2026-12-17) whether it is optional, each written
 * only when it is not the default.
 */
export const emittedContractUse = emittedContractMembers.extend({
  as: z.literal('person').optional(),
  personalData: z.literal(true).optional(),
  optional: z.literal(true).optional(),
});
export type EmittedContractUse = z.infer<typeof emittedContractUse>;

/** A contract name as `model.json` carries it: parsed, and in its canonical spelling. */
export const canonicalContractName = z.string().superRefine((text, ctx) => {
  const parsed = parseContractName(text);
  if (!parsed) {
    ctx.addIssue({ code: 'custom', message: `'${text}' is not a contract name: write @<owner>/<name>@<major>` });
  } else if (parsed.canonical !== text) {
    ctx.addIssue({ code: 'custom', message: `'${text}' is written '${parsed.canonical}' in model.json` });
  }
});

/** The contract fields of an emitted model, every one optional, so a model declaring none is unchanged. */
export const emittedAppContractFields = {
  contracts: z.record(canonicalContractName, emittedContractMembers).optional(),
  offers: z.record(canonicalContractName, emittedContractOffer).optional(),
  uses: z.record(canonicalContractName, emittedContractUse).optional(),
  plugin: z.literal(true).optional(),
};

/** What `appContractsOf` renders and `emitModel` places at the top of `model.json`. */
export interface EmittedAppContracts {
  readonly contracts?: Readonly<Record<string, EmittedContractMembers>>;
  readonly offers?: Readonly<Record<string, EmittedContractOffer>>;
  readonly uses?: Readonly<Record<string, EmittedContractUse>>;
  readonly plugin?: true;
}

/**
 * The refusals that span fields: a plugin uses at least one contract (§4), or it has no host; and none of
 * its uses is optional, since its host is the one install every use binds to (D-89, 2026-12-17).
 */
export function pluginWithoutUse(model: { readonly plugin?: true; readonly uses?: Readonly<Record<string, unknown>> }): string | null {
  if (!model.plugin) return null;
  const uses = Object.entries(model.uses ?? {});
  if (uses.length === 0) return 'a plugin uses at least one contract: its host is the app its uses bind to (app-contracts §4)';
  const optional = uses.filter(([, u]) => (u as { optional?: unknown } | null)?.optional === true).map(([c]) => c);
  return optional.length > 0
    ? `a plugin's use is never optional: its host is the one install every use binds to (${optional.sort().join(', ')})`
    : null;
}

const storedContracts = z.object(emittedAppContractFields).superRefine((model, ctx) => {
  const problem = pluginWithoutUse(model);
  if (problem) ctx.addIssue({ code: 'custom', path: ['plugin'], message: problem });
});

/**
 * What {@link appContractsOfManifestJson} reads: the model's contracts, and for each use a dependency
 * entry names (D-89 Q2), the app it is used with.
 */
export interface StoredAppContracts extends EmittedAppContracts {
  /**
   * Contract → the app whose `substrat.dependencies` entry names it. A use named here binds only to an
   * install of that app; a use no entry names binds as before, to any install that fits. Absent when
   * no entry names a contract.
   */
  readonly usedWith?: Readonly<Record<string, string>>;
}

/**
 * The contracts each `dependencies` entry of a stored manifest names, by contract. Read loosely: the
 * push routes held the field to its schema (`appDependencies`) before the manifest was stored, and an
 * entry that is not the shape names nothing here rather than failing the whole read.
 */
export function usedWithOf(dependencies: unknown): Record<string, string> {
  const usedWith: Record<string, string> = {};
  if (!Array.isArray(dependencies)) return usedWith;
  for (const d of dependencies as { app?: unknown; uses?: unknown }[]) {
    if (typeof d?.app !== 'string' || !Array.isArray(d.uses)) continue;
    for (const contract of d.uses) if (typeof contract === 'string' && !Object.hasOwn(usedWith, contract)) usedWith[contract] = d.app;
  }
  return usedWith;
}

/**
 * The contracts a STORED manifest's model declares, or null: no manifest, unparseable, no model, or
 * contract fields that do not parse (a push refuses those, so only a hand-made row has them). An
 * empty object is a model that declares none. What an install's binding reads, for the app being
 * installed and for every live install that might offer it a contract.
 */
export function appContractsOfManifestJson(manifestJson: string | null | undefined): StoredAppContracts | null {
  if (!manifestJson) return null;
  try {
    const manifest = JSON.parse(manifestJson) as { model?: unknown; dependencies?: unknown };
    const model = manifest.model;
    if (model === undefined || model === null) return null;
    const parsed = storedContracts.safeParse(model);
    if (!parsed.success) return null;
    const { contracts, offers, uses, plugin } = parsed.data;
    // Only a contract the model uses: push refuses any other (`dependencyUseProblems`).
    const usedWith = Object.fromEntries(Object.entries(usedWithOf(manifest.dependencies)).filter(([c]) => uses && Object.hasOwn(uses, c)));
    return {
      ...(contracts ? { contracts } : {}),
      ...(offers ? { offers } : {}),
      ...(uses ? { uses } : {}),
      ...(plugin ? { plugin } : {}),
      ...(Object.keys(usedWith).length > 0 ? { usedWith } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Where `offer` does not fit `use`, member by member: a member the use names and the offer lacks,
 * then each misfit of the shapes, with the member's name in front of its path.
 */
export function contractUseMisfits(use: EmittedContractMembers, offer: EmittedContractOffer): ContractMisfit[] {
  const out: ContractMisfit[] = [];
  const under = (member: string, misfits: readonly ContractMisfit[]) =>
    misfits.map((m) => ({ path: `${member}.${m.path}`, reason: m.reason }));
  for (const [member, shape] of Object.entries(use.operations ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const offered = offer.operations?.[member];
    if (!offered) out.push({ path: member, reason: `the offer serves no operation '${member}'` });
    else out.push(...under(member, judged(() => contractOperationFits(shape, offered))));
  }
  for (const [member, shape] of Object.entries(use.events ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const offered = offer.events?.[member];
    if (!offered) out.push({ path: member, reason: `the offer emits no event '${member}'` });
    else out.push(...under(member, judged(() => contractEventFits(shape, offered))));
  }
  for (const [member, shape] of Object.entries(use.entities ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const offered = offer.entities?.[member];
    if (!offered) out.push({ path: member, reason: `the offer has no entity '${member}'` });
    else out.push(...under(member, judged(() => contractEntityFits(shape, offered))));
  }
  return out;
}

/** A schema outside the subset is a misfit, not a crash: a push refuses one, so only an old row has it. */
function judged(compare: () => ContractMisfit[]): ContractMisfit[] {
  try {
    return compare();
  } catch (e) {
    return [{ path: '', reason: e instanceof Error ? e.message : String(e) }];
  }
}
