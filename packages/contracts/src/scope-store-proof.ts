import { z } from 'zod';
import { storeCatalogOperation } from './deploy.js';
import { scopeId } from './ids.js';

/**
 * Store calls under K-64 (#2996): a permission key per store operation, and a proof an operation
 * minted after checking it.
 *
 * A module operation does not call its store inside its transaction. It calls
 * `ctx.storeProof(binding, operation)`, which checks the key the vertical declared for that store
 * operation and records a proof in the scope's own spine, in the operation's transaction. Host code
 * then makes the store call with the proof, between two transactions, and a second operation records
 * the result. The store's door redeems the proof before it calls the store, and refuses a call
 * without one.
 *
 * This file is the declaration, its rules and the proof's shape. The mint and the redemption are the
 * kernel's (`store-proof.ts`), written once for both adapters.
 */

/** What a proof's secret starts with, so a secret scanner can flag a leaked one. */
export const STORE_PROOF_PREFIX = 'sbsp_';

/** The prefix, then 32 random bytes as unpadded base64url. */
export const STORE_PROOF_SHAPE = /^sbsp_[A-Za-z0-9_-]{43}$/;

/** Could `proof` be one the kernel minted? Says nothing about whether it names a live proof. */
export const isStoreProofShape = (proof: unknown): proof is string =>
  typeof proof === 'string' && STORE_PROOF_SHAPE.test(proof);

/** A proof's secret on the wire: its shape, and nothing about whether it is live. */
export const storeProofSecret = z.string().regex(STORE_PROOF_SHAPE, { message: 'not a store proof' });

/**
 * How long a proof is good for. It covers one hop from host code to the store, made right after the
 * operation that minted it commits, so it is short: a proof that leaks is worth a minute at most.
 */
export const STORE_PROOF_TTL_SECONDS = 60;

/** The `reason` every refused redemption carries, whichever check refused it. */
export const STORE_PROOF_REFUSED = 'store_proof_refused';

/**
 * What `ctx.storeProof` returns. `proof` is the secret; the rest says what it is good for, so host
 * code can see it without asking. The secret is stored nowhere: the scope keeps its SHA-256.
 */
export interface StoreProof {
  readonly proof: string;
  readonly binding: string;
  readonly operation: string;
  /** ISO 8601. After it, the store's door refuses the proof. */
  readonly expiresAt: string;
}

/**
 * B5 (owner decision 2026-12-08): the router asks the scope a store call names whether its proof is
 * one that scope's door spent, before it signs the call to the store. The host's door runs in the
 * app's own worker, so an app that skipped it could send the router a proof it made up, or one it
 * already used. The router cannot read the scope's record, so it asks the scope, through the
 * deployment it dispatched, with the platform credential it already presents on every `/internal`
 * call: one round trip, and no new key.
 *
 * The ask does not spend the proof: the door did that, on the scope's queue, before the call left.
 * It confirms a spent proof once, for the binding and operation the call names, inside the proof's
 * minute, and takes its row with it, so the same proof cannot be sent through the router twice.
 * Every refusal is the door's `store_proof_refused`, so a caller learns nothing about which part was
 * wrong.
 *
 * The router trusts the deployment's answer. The route runs in the app's own worker, behind the
 * platform entry, so an app that answers it itself rather than through the supplied host route is
 * believed: the ask holds an app that skips its door by mistake, not one that means to. The stronger
 * guarantee needs a verifier the platform controls, a platform signer the router checks without
 * asking, once the supervisor runs scope code (§7).
 */
export const STORE_PROOF_CONFIRM_PATH = '/internal/store-proof-confirm';

/** What the router sends the scope's deployment at {@link STORE_PROOF_CONFIRM_PATH}. */
export const storeProofConfirmBody = z
  .object({
    scopeId,
    proof: storeProofSecret,
    binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    operation: z.string().min(1).max(128),
  })
  .strict();
export type StoreProofConfirmBody = z.infer<typeof storeProofConfirmBody>;

/** What the deployment answers a confirmed proof. A refusal is a 403 problem document. */
export const storeProofConfirmAnswer = z.object({ confirmed: z.literal(true) });

/**
 * The router's setting for the ask above. Exactly `on` (around whitespace) asks the scope before
 * every store call it signs; unset or anything else keeps today's check that a proof is present.
 * Off by default, and off on every environment until a person turns it on: every deployment that
 * makes store calls must serve {@link STORE_PROOF_CONFIRM_PATH} first, since a call whose scope
 * cannot be asked is refused rather than sent unconfirmed.
 */
export const STORE_PROOF_CONFIRM_SETTING = 'STORE_PROOF_CONFIRM';

/** Whether the router's {@link STORE_PROOF_CONFIRM_SETTING} value turns the ask on. */
export const storeProofConfirmOn = (value: unknown): boolean => typeof value === 'string' && value.trim() === 'on';

/** A scope-store binding, as `runtimeNeeds.scopeStores[].binding` spells it. */
const STORE_BINDING = /^[A-Z][A-Z0-9_]*$/;

/**
 * One scope store's permission keys, as a vertical declares them on its permission surface
 * (`definePermissions({ stores })`), beside the scope types that name the same bindings.
 * `operations` maps each store operation the vertical calls to the key an operation checks before it
 * mints a proof for it. A store operation with no key here cannot be called: no proof can name it.
 */
export interface StoreOperationKeys {
  /** The binding, as `runtimeNeeds.scopeStores[].binding` declares it. */
  readonly binding: string;
  /** Store operation → the permission key that proves a caller may make it. */
  readonly operations: Readonly<Record<string, string>>;
}

/** What {@link storeOperationKeyOffences} reads: the modules' keys and the declared store keys. */
export interface StoreOperationKeySurface {
  readonly modules: readonly { manifest: { permissions?: readonly { key: string }[] } }[];
  readonly stores?: readonly StoreOperationKeys[];
}

/**
 * Why a declaration of store keys does not hold together, one line each, or none. A binding named
 * twice, a binding or an operation name the store grammar refuses, a binding with no operation, and a
 * key no module declares are each refused: a key nothing declares is a permission nothing can grant,
 * so the store operation would compile and never be callable.
 */
export function storeOperationKeyOffences(surface: StoreOperationKeySurface): string[] {
  const offences: string[] = [];
  const declared = new Set<string>();
  for (const m of surface.modules) for (const p of m.manifest.permissions ?? []) declared.add(p.key);
  const seen = new Set<string>();
  for (const store of surface.stores ?? []) {
    if (!STORE_BINDING.test(store.binding)) {
      offences.push(`store binding '${store.binding}' is not a binding name (SCREAMING_SNAKE)`);
      continue;
    }
    if (seen.has(store.binding)) offences.push(`store binding '${store.binding}' is declared twice`);
    seen.add(store.binding);
    const operations = Object.entries(store.operations ?? {});
    if (operations.length === 0) {
      offences.push(`store binding '${store.binding}' declares no operation, so nothing can call it`);
    }
    for (const [operation, key] of operations) {
      if (!storeCatalogOperation.safeParse(operation).success) {
        offences.push(`store '${store.binding}': '${operation}' is not a store operation an app may call`);
      }
      if (typeof key !== 'string' || !declared.has(key)) {
        offences.push(`store '${store.binding}' operation '${operation}': key '${String(key)}' is declared by no module`);
      }
    }
  }
  return offences;
}

/** The one message every reader throws for the offences above. */
export function storeOperationKeyMessage(offences: readonly string[]): string {
  return `the store keys (definePermissions \`stores\`, K-64) do not hold together: ${offences.join('; ')}.`;
}

/** The key a store operation is called under, or `undefined` when the vertical declares none for it. */
export function storeOperationKeyOf(
  stores: readonly StoreOperationKeys[] | undefined,
  binding: string,
  operation: string,
): string | undefined {
  const store = stores?.find((s) => s.binding === binding);
  if (!store || !Object.prototype.hasOwnProperty.call(store.operations, operation)) return undefined;
  return store.operations[operation];
}

/**
 * A declared scope store (`runtimeNeeds.scopeStores`) with no keys on the permission surface, or keys
 * for a binding the vertical does not declare. What `substrat push` refuses before it uploads: a store
 * with no keyed operation can never be called, and keys for an undeclared binding open nothing.
 */
export function unkeyedScopeStoreOffences(
  scopeStores: readonly { binding: string }[],
  stores: readonly StoreOperationKeys[] | undefined,
): string[] {
  const offences: string[] = [];
  const keyed = new Set((stores ?? []).map((s) => s.binding));
  const bound = new Set(scopeStores.map((s) => s.binding));
  for (const binding of [...bound].sort()) {
    if (!keyed.has(binding)) {
      offences.push(
        `scope store '${binding}' has no permission key for any operation. Declare \`stores: [{ binding: '${binding}', ` +
          `operations: { <operation>: '<key>' } }]\` on definePermissions: a store operation is called only with a ` +
          `proof an operation minted after checking its key (K-64)`,
      );
    }
  }
  for (const binding of [...keyed].sort()) {
    if (!bound.has(binding)) offences.push(`definePermissions \`stores\` names '${binding}', which runtimeNeeds.scopeStores does not declare`);
  }
  return offences;
}
