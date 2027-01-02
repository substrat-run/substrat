/**
 * #3466, Track B row 25: what an object of the platform's in front of a facet does with the control plane's signed
 * calls: its own nonce store, and the verification of one. Shared by the scope supervisor and by the object in
 * front of a plugin's facet (`plugin-scope.ts`), so the two never part.
 */
import { claimCarryingWireNonceIn, WIRE_NONCE_DDL, WIRE_NONCE_FULL, type WireNonceMemo } from '@substrat-run/kernel';
import type { WireNonceCache } from '@substrat-run/contracts/wire-signing';
import { REWIND_REFUSED } from './rewind-refusal.js';
import { switchSqlOver } from './scope-do.js';
import { admitSignedPlatform, supervisorPlatformKeys } from './supervisor-identity.js';

/** An object's own nonce store: the kernel's, in the object's storage, never in the facet's. `memo` is the object's. */
export function wireNoncesOf(storage: DurableObjectStorage, memo: WireNonceMemo): WireNonceCache {
  return {
    claim: (nonce, until) => {
      // #5385: a store from before the ledger is carried into it by the first claim this object makes.
      const answer = claimCarryingWireNonceIn(
        switchSqlOver(storage.sql),
        (fn) => storage.transactionSync(fn),
        () => storage.sql.exec(WIRE_NONCE_DDL),
        nonce,
        until,
        Math.floor(Date.now() / 1000),
        memo,
      );
      if (answer === 'full') throw new Error(WIRE_NONCE_FULL);
      return answer;
    },
  };
}

/**
 * The arguments a held method runs with: those of the control plane's signed call, verified here. Refused, it
 * throws, before anything is spent on what it can see first: only an error's message crosses the hop.
 */
export async function signedPlatformArgs(input: {
  readonly env: { readonly SUBSTRAT_WIRE_PLATFORM_KEYS?: string; readonly SUBSTRAT_WIRE_AUDIENCE?: string };
  readonly scopeId: string | undefined;
  readonly tenantId: string | null;
  readonly nonces: WireNonceCache;
  readonly method: string;
  readonly args: readonly unknown[];
  readonly proof: unknown;
}): Promise<readonly unknown[]> {
  const { scopeId, method } = input;
  if (!scopeId) throw new Error("scope supervisor: a control plane's call refused: this object has no scope name");
  const now = () => Math.floor(Date.now() / 1000);
  const verdict = await admitSignedPlatform({
    proof: input.proof,
    method,
    args: input.args,
    keys: await supervisorPlatformKeys(input.env.SUBSTRAT_WIRE_PLATFORM_KEYS),
    audience: input.env.SUBSTRAT_WIRE_AUDIENCE,
    serves: { tenantId: input.tenantId, scopeId },
    nonces: input.nonces,
    nowSeconds: now(),
    clockSeconds: now,
  });
  if (verdict.ok) return verdict.args;
  // Refused before anything changed: a rewind says so (`REWIND_REFUSED`), or the host's rewind
  // reads the throw as ambiguous and arms the switch-hold claim it wrote for it (#1819).
  const definite = method === 'rewindToBookmark' ? REWIND_REFUSED : '';
  if (verdict.reason === 'missing') {
    throw new Error(
      `${definite}scope supervisor: '${method}' refused for now: it carries no version 2 signature of the control plane, which this scope holds it to`,
    );
  }
  console.warn(JSON.stringify({ supervisor: 'signed-platform-refused', method, reason: verdict.reason, wire: verdict.wire ?? null, scopeId }));
  // Two packages of the app update apart, so the routes in front may leave out a field this supervisor compares.
  const older = verdict.reason === 'call'
    ? ". What the app's routes handed on is not what was signed: where the app runs an older @substrat-run/vertical-host than its @substrat-run/adapter-cloudflare, update both to the same release and push the app again"
    : '';
  throw new Error(`${definite}scope supervisor: '${method}' refused: the control plane's call was not signed for it at this scope${older}`);
}
