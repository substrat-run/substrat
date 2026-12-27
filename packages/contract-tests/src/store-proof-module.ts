/**
 * The fixture behind store proofs (#2996, K-64): a module whose operations mint a proof, and the keys
 * a host is given for the bindings the scope-store suites call.
 *
 * `sp/mint` is deliberately UNGUARDED, like `upl/mint`: the check under test is the one inside
 * `ctx.storeProof`, and an operation-level check in front of it would only prove that check.
 * `sp/mint-then-fail` mints and then throws, so its transaction rolls back with the proof in it.
 *
 * Every operation the scope-store suites call on `GRAPH`, `A` and `B` is keyed `sp:call`, except
 * `guarded`, which is keyed `sp:other`: a principal holding only `sp:call` cannot mint for it.
 */
import { moduleManifest, permissionKey, platformActorId, type StoreOperationKeys, type StoreProof } from '@substrat-run/contracts';
import { ulid, type ModuleRegistration, type OperationHandler, type ScopeHost, type ScopeStoreStubOptions, type StoreStub } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const SP_CALL = permissionKey.parse('sp:call');
export const SP_OTHER = permissionKey.parse('sp:other');

export const storeProofModManifest = moduleManifest.parse({
  id: '@test/sp',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'sp:call', description: 'call the test store' },
    { key: 'sp:other', description: 'call the test store operation no one holds by default' },
  ],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'sp',
});

type Handler = OperationHandler<never, unknown>;
type Mint = { binding: string; operation: string };

export const storeProofMod: ModuleRegistration = {
  manifest: storeProofModManifest,
  migrations: [],
  ...testOperations({
    'sp/mint': ((ctx, input) => ctx.storeProof((input as Mint).binding, (input as Mint).operation)) as Handler,
    'sp/mint-then-fail': (async (ctx, input) => {
      await ctx.storeProof((input as Mint).binding, (input as Mint).operation);
      throw new Error('the operation failed after it minted');
    }) as Handler,
    // A read of the spine, which module code may make: how many proofs this scope holds.
    'sp/count': ((ctx) => ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM _substrat_store_proofs')[0]!.n) as Handler,
  }),
};

/** The store operations the scope-store suites call on a runner, keyed `sp:call`. */
const SUITE_OPERATIONS = [
  'actor', 'address', 'break-envelope', 'erased', 'fail', 'fail-wipe', 'held', 'increment', 'missing', 'page-calls',
  'plain', 'plant', 'read', 'refuse', 'result-on-500', 'wiped',
] as const;

/** The keys a host in the store suites is given: every suite operation on `GRAPH`, `A` and `B`, and `guarded`. */
export const STORE_PROOF_TEST_KEYS: StoreOperationKeys[] = ['GRAPH', 'A', 'B'].map((binding) => ({
  binding,
  operations: { ...Object.fromEntries(SUITE_OPERATIONS.map((op) => [op, SP_CALL])), guarded: SP_OTHER },
}));

/** What a pure host in the store suites is constructed with, so `ctx.storeProof` knows the keys. */
export const STORE_PROOF_HOST = { permissions: { modules: [storeProofMod], stores: STORE_PROOF_TEST_KEYS } };

const registered = new WeakSet<object>();
const entitled = new WeakMap<object, Set<string>>();
// Made on first use: a module's global scope may not draw random values on workerd.
let staffActor: ReturnType<typeof platformActorId.parse> | undefined;
const staff = () => (staffActor ??= platformActorId.parse(ulid()));

/**
 * The host's store door, with a proof minted for each call by `sp/mint` as the same principal: what
 * host code does after an operation hands it a proof. For the suites whose subject is the store, not
 * the proof. Registers `@test/sp` on the host the first time.
 *
 * `via` is the host that grants and mints, when the host under test cannot: one with no control
 * plane has no admin to grant with. Both must reach the same scope object, which spends the proof.
 */
export function withStoreProofs(host: ScopeHost, options: { via?: ScopeHost } = {}): {
  getScopeStore(
    principal: Parameters<ScopeHost['getScopeStore']>[0],
    tenantId: Parameters<ScopeHost['getScopeStore']>[1],
    scopeId: Parameters<ScopeHost['getScopeStore']>[2],
    binding: string,
    options?: ScopeStoreStubOptions,
  ): Promise<StoreStub & { invoke(operation: string, input?: unknown): Promise<unknown> }>;
} {
  const minter = options.via ?? host;
  if (!registered.has(minter)) {
    minter.registerModule(storeProofMod);
    registered.add(minter);
  }
  return {
    async getScopeStore(principal, tenantId, scopeId, binding, stubOptions) {
      const store = await host.getScopeStore(principal, tenantId, scopeId, binding, stubOptions);
      const tenants = entitled.get(minter) ?? new Set<string>();
      entitled.set(minter, tenants);
      // The tenant takes the module, and the principal holds `sp:call`, once each: a host with the
      // real checker asks for it, and one with the allow-all checker is not changed by it.
      if (!tenants.has(tenantId)) {
        await minter.admin.grantEntitlement(staff(), tenantId, 'sp');
        await minter.admin.defineRole(staff(), tenantId, { key: 'sp-caller', permissions: [SP_CALL], source: 'vertical' });
        tenants.add(tenantId);
      }
      if (!tenants.has(`${tenantId}/${principal}`)) {
        await minter.admin.assignRole(staff(), { principalId: principal, roleKey: 'sp-caller', node: { tenantId, scopeId: null } });
        tenants.add(`${tenantId}/${principal}`);
      }
      const proofFor = async (operation: string): Promise<StoreProof | string> => {
        // A name the stub refuses before any proof is spent is refused there, not here.
        if (operation.startsWith('substrat.') || !/^[^@:\s]{1,64}$/.test(operation)) return '';
        return (await minter.getScope(principal, tenantId, scopeId)).invoke<StoreProof>('sp/mint', { binding, operation });
      };
      return {
        ...store,
        invoke: async (operation: string, input?: unknown, ...extra: unknown[]) =>
          (store.invoke as (...args: unknown[]) => Promise<unknown>)(operation, input, await proofFor(operation), ...extra),
      };
    },
  };
}
