/**
 * #3161: the vocabulary of a delegation on the `peer` channel. The default is the property that
 * matters most: a grant delivered before `peer` existed names no channel, and must keep meaning
 * `mcp` alone, never gain the wider channel by being re-read.
 */
import { describe, expect, it } from 'vitest';
import { channelsOf, delegationGrant } from '../src/delegations.js';
import { moduleManifest } from '../src/manifest.js';
import { contractBindingFor, peerCallRequest } from '../src/peer-transport.js';
import { peerInvokePayload } from '../src/platform-request.js';

const actor = '01JA0000000000000000000000';

describe('delegation channels', () => {
  it('a grant naming no channel admits mcp alone', () => {
    const grant = delegationGrant.parse({ actor, permissions: ['notes:read'] });
    expect(channelsOf(grant)).toEqual(['mcp']);
    expect(channelsOf(delegationGrant.parse({ ...grant, channels: ['peer'] }))).toEqual(['peer']);
  });

  it('refuses a channel named twice, and one that does not exist', () => {
    expect(delegationGrant.safeParse({ actor, permissions: ['notes:read'], channels: ['peer', 'peer'] }).success).toBe(false);
    expect(delegationGrant.safeParse({ actor, permissions: ['notes:read'], channels: ['email'] }).success).toBe(false);
  });
});

describe("the person's own keys (#3360)", () => {
  it('is its own grant form beside the key list, and no other word stands for it', () => {
    expect(delegationGrant.parse({ actor, permissions: 'own' }).permissions).toBe('own');
    expect(delegationGrant.safeParse({ actor, permissions: 'all' }).success).toBe(false);
  });
});

describe('peer call on behalf of a person', () => {
  it('onBehalf carries a token and nothing else: a principal named beside it is refused', () => {
    const call = { vertical: 'notes', operation: 'notes/list' };
    expect(peerCallRequest.safeParse({ ...call, onBehalf: { token: 'eyJ.x.y' } }).success).toBe(true);
    expect(peerCallRequest.safeParse({ ...call, onBehalf: { token: 'eyJ.x.y', sub: 'ada' } }).success).toBe(false);
  });
});

describe('peer call naming a contract', () => {
  it('names exactly one target: an app or a contract in its canonical spelling', () => {
    const call = { operation: 'list' };
    expect(peerCallRequest.safeParse({ ...call, contract: '@notes/notepad@1' }).success).toBe(true);
    expect(peerCallRequest.safeParse({ ...call, contract: '@notes/notepad@1', vertical: 'notes' }).success).toBe(false);
    expect(peerCallRequest.safeParse(call).success).toBe(false);
    // A spelling that is not the canonical one is refused, so one contract has one key.
    expect(peerCallRequest.safeParse({ ...call, contract: 'identity.person@1' }).success).toBe(false);
    expect(peerCallRequest.safeParse({ ...call, contract: 'notes' }).success).toBe(false);
  });

  it('a queued call naming a contract is refused in words saying it is not built yet', () => {
    const queued = peerInvokePayload.safeParse({ vertical: '@notes/notepad@1', operation: 'list' });
    expect(queued.success).toBe(false);
    expect(queued.error?.issues.map((i) => i.message)).toEqual([expect.stringContaining('a queued one cannot name a contract yet')]);
    expect(peerInvokePayload.safeParse({ vertical: 'notes', operation: 'notes/list' }).success).toBe(true);
  });
});

describe('the binding a contract call goes through (D-89)', () => {
  const C = '@x/y@1';
  // An archived install keeps its row, invalidated, with the contract still on it; the use is then bound to
  // another app. Whichever app sorts first, the live one is reached.
  it.each([
    ['archived a, rebound to b', [{ vertical: 'a', targetScopeId: 's1', contracts: [C], invalidated: true }, { vertical: 'b', targetScopeId: 's2', contracts: [C] }], { outcome: 'bound', vertical: 'b', targetScopeId: 's2' }],
    ['archived b, rebound to a', [{ vertical: 'b', targetScopeId: 's1', contracts: [C], invalidated: true }, { vertical: 'a', targetScopeId: 's2', contracts: [C] }], { outcome: 'bound', vertical: 'a', targetScopeId: 's2' }],
    ['only an invalidated row', [{ vertical: 'a', targetScopeId: 's1', contracts: [C], invalidated: true }], { outcome: 'invalidated', vertical: 'a' }],
    ['a row made for another contract', [{ vertical: 'a', targetScopeId: 's1', contracts: ['@x/z@1'] }], { outcome: 'unbound' }],
    ['two live rows', [{ vertical: 'b', targetScopeId: 's2', contracts: [C] }, { vertical: 'a', targetScopeId: 's1', contracts: [C] }],
      { outcome: 'ambiguous', bound: [{ vertical: 'a', targetScopeId: 's1' }, { vertical: 'b', targetScopeId: 's2' }] }],
    // Two installs of one app bound to the same install (a named environment reads its app's installs) are one binding.
    ['one binding read twice', [{ vertical: 'a', contracts: [C] }, { vertical: 'a', targetScopeId: null, contracts: [C] }], { outcome: 'bound', vertical: 'a', targetScopeId: null }],
  ] as const)('%s', (_, rows, expected) => {
    expect(contractBindingFor(rows, C)).toEqual(expected);
  });
});

describe('manifest delegations', () => {
  const manifest = (delegations: unknown) =>
    moduleManifest.safeParse({
      id: '@acme/notes',
      version: '0.1.0',
      kernelContract: '^0.1.0',
      permissions: [{ key: 'notes:read', description: 'read' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: 'm', compatibleFrom: '0.0.0' },
      attachmentTargets: [],
      entitlementKey: 'x',
      delegations,
    });

  it('refuses an actor declared twice, a key listed twice and a channel listed twice', () => {
    expect(manifest([{ actor: 'todo', permissions: ['notes:read'], channels: ['peer'] }]).success).toBe(true);
    expect(manifest([{ actor: 'todo', permissions: ['notes:read'] }, { actor: 'todo', permissions: ['notes:read'] }]).success).toBe(false);
    expect(manifest([{ actor: 'todo', permissions: ['notes:read', 'notes:read'] }]).success).toBe(false);
    expect(manifest([{ actor: 'todo', permissions: ['notes:read'], channels: ['peer', 'peer'] }]).success).toBe(false);
  });
});
