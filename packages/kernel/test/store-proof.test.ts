import { describe, expect, it } from 'vitest';
import { errorCodeOf, instant, permissionKey, principalId, type CheckSubject } from '@substrat-run/contracts';
import { appStoreProofMinter, mintStoreProof, type StoreProofVerbDeps } from '../src/store-proof.js';
import { ulid } from '../src/ulid.js';

/**
 * #2996 (K-64): who may not mint a store proof. The shared suite drives a principal's operation on
 * both hosts, and the child suite a module's system door (#2995); a consumer, a capability and a peer
 * are judged here, before any check or write.
 */
describe('ctx.storeProof refuses a caller with no host code behind it', () => {
  const deps = (over: Partial<StoreProofVerbDeps>): { deps: StoreProofVerbDeps; touched: string[] } => {
    const touched: string[] = [];
    return {
      touched,
      deps: {
        sql: {
          query: () => [],
          exec: (q) => {
            touched.push(q);
            return { changes: 1 };
          },
        },
        subject: { kind: 'principal', id: principalId.parse(ulid()) },
        consumer: false,
        now: instant.parse('2026-11-30T12:00:00.000Z'),
        check: async (permission) => {
          touched.push(`check ${permission}`);
          return { allowed: true, proof: [] };
        },
        assertWrites: () => undefined,
        minted: [],
        keyOf: () => permissionKey.parse('sp:call'),
        ...over,
      },
    };
  };

  it.each<[string, Partial<StoreProofVerbDeps>]>([
    ['a consumer, whose checks allow unconditionally', { consumer: true }],
    ['a peer app', { subject: { kind: 'vertical', id: 'peer-app', scope: ulid() } as unknown as CheckSubject }],
    ['a capability session', { subject: { kind: 'capability', id: ulid() } as unknown as CheckSubject }],
  ])('%s', async (_name, over) => {
    const { deps: d, touched } = deps(over);
    const refused = await mintStoreProof(d, 'GRAPH', 'read').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(errorCodeOf(refused)).toBe('forbidden');
    expect(touched).toEqual([]);
    expect(d.minted).toEqual([]);
  });

  it("records a module's system door as the app through that module, never as a person (#2995)", async () => {
    const written: unknown[][] = [];
    const { deps: d } = deps({ subject: { kind: 'system', id: 'mod' } as unknown as CheckSubject });
    const proof = await mintStoreProof(
      { ...d, sql: { query: () => [], exec: (_q, params) => (written.push([...(params ?? [])]), { changes: 1 }) } },
      'GRAPH',
      'read',
    );
    expect(proof.binding).toBe('GRAPH');
    expect(written.at(-1)?.[4]).toBe(appStoreProofMinter('mod'));
    expect(appStoreProofMinter('mod')).toBe('app:mod');
  });
});
