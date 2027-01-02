/**
 * D-89 (Q5): which of the spellings the one dependency replaces a stored manifest still writes, and the
 * `dependencies` that stands for them. Read off the manifest a push records, so a version pushed before the
 * dependency existed answers the same way as one pushed by hand.
 */
import { describe, expect, it } from 'vitest';
import { OLD_SPELLINGS_NOT_COVERED, oldSpellingsOf, oldSpellingsUnreadOf, peopleOutsideCalls, replacementDependenciesOf } from '../src/index.js';

describe('oldSpellingsOf', () => {
  it('says nothing of a version that writes the dependency, or depends on nothing', () => {
    expect(oldSpellingsOf({})).toEqual([]);
    expect(oldSpellingsOf({ calls: ['todo'], people: { master: 'todo', ttlSeconds: 30 }, dependencies: [{ app: 'todo', people: { ttlSeconds: 30 } }] })).toEqual([]);
  });

  it('names a call and a people declaration no dependency entry stands for', () => {
    const found = oldSpellingsOf({ calls: ['todo', 'crm'], people: { master: 'todo' }, dependencies: [{ app: 'crm' }] });
    expect(found.map((s) => s.spelling)).toEqual(['calls', 'people']);
    expect(found[0]).toMatchObject({ detail: "'todo'" });
    expect(found[1]).toMatchObject({ detail: "'todo'" });
  });

  it('names an event imported by its sender, and none of an import the version does not have', () => {
    const found = oldSpellingsOf({ registry: { imports: [{ from: 'todo', type: 'todo.item-added' }, { from: 'todo', type: 'todo.item-done' }] } });
    expect(found).toEqual([expect.objectContaining({ spelling: 'imports', detail: "'todo.item-added' from 'todo', 'todo.item-done' from 'todo'" })]);
  });

  it('reads a version pushed before the dependency existed as writing the old spelling', () => {
    expect(oldSpellingsOf({ calls: ['todo'] }).map((s) => s.spelling)).toEqual(['calls']);
  });
});

describe('replacementDependenciesOf', () => {
  it('works out the entries from the fold, keeping what the version already wrote', () => {
    expect(
      replacementDependenciesOf({
        calls: ['todo', 'crm'],
        people: { master: 'todo', ttlSeconds: 30 },
        dependencies: [{ app: 'crm', uses: ['@crm/leads@1'] }],
      }),
    ).toEqual([{ app: 'todo', people: { ttlSeconds: 30 } }, { app: 'crm', uses: ['@crm/leads@1'] }]);
  });

  it('gives a master with no kept time an empty people entry, and the dependencies as written when they stand for everything', () => {
    expect(replacementDependenciesOf({ calls: ['todo'], people: { master: 'todo' } })).toEqual([{ app: 'todo', people: {} }]);
    const written = [{ app: 'todo' }];
    expect(replacementDependenciesOf({ calls: ['todo'], dependencies: written })).toEqual(written);
  });
});

describe('what the reading means and does not', () => {
  it('names a delegation that names an app on the peer channel, and not one that names a contract or serves mcp alone', () => {
    const peer = { actor: 'todo', channels: ['mcp', 'peer'] as const };
    expect(oldSpellingsOf({ registry: { delegations: [peer, peer, { actor: 'crm' }, { contract: '@todo/lists@1', channels: ['peer'] }] } })).toEqual([
      { spelling: 'delegations', detail: "'todo'" },
    ]);
    // Absent channels are `mcp` alone, where the schema refuses a contract: nothing could replace either.
    expect(oldSpellingsOf({ registry: { delegations: [{ actor: 'todo' }, { actor: 'crm', channels: ['mcp'] }] } })).toEqual([]);
  });

  it('suggests no dependency for a people master no call names, which would add a call', () => {
    const m = { calls: ['crm'], people: { master: 'todo', ttlSeconds: 30 } };
    expect(peopleOutsideCalls(m)).toBe('todo');
    expect(replacementDependenciesOf(m)).toEqual([{ app: 'crm' }]);
    expect(peopleOutsideCalls({ calls: ['todo'], people: { master: 'todo' } })).toBeUndefined();
  });

  it("names the apps a module's peers name, and a protocol capability no contract as written stands for", () => {
    const current = { modules: [{ peerApps: ['todo', 'crm'] }, { peerApps: ['todo'] }], requires: ['oidc-issuer', 'scrive'], platformContracts: {} };
    expect(oldSpellingsOf(current)).toEqual([
      { spelling: 'peers', detail: "'todo', 'crm'" },
      { spelling: 'capabilities', detail: "'oidc-issuer' in requires" },
    ]);
    expect(oldSpellingsUnreadOf(current)).toEqual([]);
    // The same capability written as the contract, and modules naming no peer: nothing.
    expect(oldSpellingsOf({ modules: [{ peerApps: [] }], provides: ['oidc-issuer'], platformContracts: { offers: ['@substrat/oidc-issuer@1'] } })).toEqual([]);
  });

  it('says, per version, what a CLI from before the record did not send, and covers everything else', () => {
    expect(OLD_SPELLINGS_NOT_COVERED).toEqual([]);
    const older = { modules: [{}], provides: ['oidc-issuer'] };
    expect(oldSpellingsOf(older)).toEqual([]);
    expect(oldSpellingsUnreadOf(older)).toEqual(['peers', 'capabilities']);
    expect(oldSpellingsUnreadOf({})).toEqual(['peers']);
    expect(oldSpellingsUnreadOf({ modules: [] })).toEqual([]);
  });
});
