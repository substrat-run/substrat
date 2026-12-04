/**
 * #3466 (broker RFC §6.2): the supervisor checks the envelope of a message another app's broker
 * relays here. In local workerd, through the platform's own `CloudflareScopeHost`, against a
 * supervised scope with the switch on (`SignedRelayScopeDO`, fixture/worker.ts), signed as the router
 * signs a relay (`handleBrokerRelay`: a version 2 call naming the receiving instance and the caller).
 *
 * What it holds:
 *   - exactly the tenant, app, scope and environment the supervisor serves is admitted, and its
 *     broker takes the message once;
 *   - any other tenant, app, scope, audience or environment, a body whose caller or target is not
 *     the signed one, a signature by another key and a replay are refused, finally, spending no
 *     nonce on a refusal it can see first; so is a body changed after signing, and the second of two
 *     overlapping uses of one proof;
 *   - a call with no signature or only a version 1 one is refused for now: it throws, so the sending
 *     broker retries (a rollout out of order, the router not signing version 2 yet), never settles;
 *   - off by default, and a scope whose tenant no platform call has pinned refuses for now.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  BROKER_RELAY_PATH,
  principalId,
  scopeId,
  tenantId,
  type RelayEnvelope,
  type ScopeId,
  type SignedRelayProof,
  type TenantId,
} from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { importWireSigningKey, signWireEnvelope, wireVerificationKeys, type WireNonceCache } from '@substrat-run/contracts/wire-signing';
import { brokerName, ulid } from '@substrat-run/kernel';
import { admitSignedRelay } from '../src/supervisor-identity.js';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import { PLATFORM_APP, platformHost, SIGNED_RELAY_AUDIENCE, type SignedRelayEnv } from './fixture/worker.js';

const e = env as unknown as SignedRelayEnv;
const owner = principalId.parse(ulid());
const host = platformHost(e.SIGNED_RELAY_SCOPE);
const CALLER_APP = 'relay-sender';

interface Signing {
  readonly v?: 1 | 2;
  readonly tenantId?: string;
  readonly scopeId?: string;
  readonly vertical?: string;
  readonly aud?: string;
  readonly privateKey?: string;
  /** What the body says, where it should differ from what is signed. */
  readonly body?: (envelope: RelayEnvelope) => RelayEnvelope;
}

/** A relay to scope `s` of tenant `t`, signed as the router signs one, with any one fact changed. */
async function relayTo(t: string, s: string, change: Signing = {}): Promise<{ proof: SignedRelayProof; envelope: RelayEnvelope }> {
  const callerScope = scopeId.parse(ulid());
  const signed = { tenantId: change.tenantId ?? t, scopeId: change.scopeId ?? s, vertical: change.vertical ?? PLATFORM_APP };
  const envelope: RelayEnvelope = {
    tenantId: tenantId.parse(signed.tenantId),
    caller: { app: CALLER_APP, scopeId: callerScope, actor: 'app' },
    target: { app: signed.vertical, scopeId: scopeId.parse(signed.scopeId) },
    message: { id: ulid(), kind: 'event', scopeId: callerScope, type: 'relay.probe', body: {}, committedAt: new Date().toISOString() },
  };
  const body = JSON.stringify(change.body ? change.body(envelope) : envelope);
  const v = change.v ?? 2;
  const issued = await signWireEnvelope(await importWireSigningKey(change.privateKey ?? e.SIGNED_RELAY_ROUTER_PRIVATE), {
    v,
    iss: 'router',
    kind: 'call',
    aud: change.aud ?? SIGNED_RELAY_AUDIENCE,
    ...signed,
    ...(v === 2 ? { callerApp: CALLER_APP, callerScope, actor: 'app' as const } : {}),
    method: 'POST',
    target: BROKER_RELAY_PATH,
    body,
  });
  return { proof: { envelope: issued.header, signature: issued.signature, body }, envelope };
}

/** A provisioned scope whose tenant the platform's own call has pinned: its first invoke. */
async function pinnedScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'first' });
  return { t, s };
}

const relayed = (t: TenantId) =>
  (e.SIGNED_RELAY_BROKER.get(e.SIGNED_RELAY_BROKER.idFromName(brokerName(t, PLATFORM_APP))) as unknown as {
    relayed(): Promise<RelayEnvelope[]>;
  }).relayed();

const FORBIDDEN = { outcome: 'refused', reason: 'forbidden', message: 'the relay was not signed for this scope' };

describe('the supervisor checks a relayed message’s signed identity (#3466)', () => {
  it('admits exactly its own tenant, app, scope and environment, once, and its broker takes the message', async () => {
    const { t, s } = await pinnedScope();
    const { proof, envelope } = await relayTo(t, s);
    expect(await host.relaySignedLocal(s, proof)).toEqual({ outcome: 'accepted', duplicate: false });
    expect(await relayed(t)).toEqual([envelope]);
    // The same proof again is a replay, spent in the supervisor's own store.
    expect(await host.relaySignedLocal(s, proof)).toEqual(FORBIDDEN);
    expect(await relayed(t)).toHaveLength(1);
    // Two overlapping uses of one fresh proof: the nonce claim admits exactly one of them.
    const fresh = await relayTo(t, s);
    const answers = await Promise.all([host.relaySignedLocal(s, fresh.proof), host.relaySignedLocal(s, fresh.proof)]);
    expect(answers).toEqual(expect.arrayContaining([{ outcome: 'accepted', duplicate: false }, FORBIDDEN]));
    expect(await relayed(t)).toEqual([envelope, fresh.envelope]);
  });

  it('refuses another tenant, app, scope or audience, and a body whose caller or target is not the signed one', async () => {
    const { t, s } = await pinnedScope();
    const otherKey = await generateScopeStoreKeyPair();
    const changes: Signing[] = [
      { tenantId: tenantId.parse(ulid()) },
      { vertical: 'another-app' },
      { scopeId: scopeId.parse(ulid()) },
      { aud: 'dispatch-another-deployment' },
      { body: (en) => ({ ...en, caller: { ...en.caller, app: 'someone-else' } }) },
      { body: (en) => ({ ...en, target: { ...en.target, scopeId: scopeId.parse(ulid()) } }) },
      // Another key is no router's.
      { privateKey: otherKey.privateKey },
    ];
    for (const change of changes) {
      expect(await host.relaySignedLocal(s, (await relayTo(t, s, change)).proof), JSON.stringify(Object.keys(change))).toEqual(FORBIDDEN);
    }
    // A signed proof whose message content is changed afterwards, its signature kept: the
    // signature binds the body, so the lines still matching is not enough.
    const { proof } = await relayTo(t, s);
    const tampered = { ...proof, body: proof.body.replace('"relay.probe"', '"relay.tampered"') };
    expect(tampered.body).not.toBe(proof.body);
    expect(await host.relaySignedLocal(s, tampered)).toEqual(FORBIDDEN);
    expect(await relayed(t)).toEqual([]);
  });

  it('refuses a relay with no signature, or only a version 1 one, for now, so the sender retries', async () => {
    const { t, s } = await pinnedScope();
    const unsigned = { ...(await relayTo(t, s)).proof, signature: '' };
    const v1 = (await relayTo(t, s, { v: 1 })).proof;
    for (const proof of [unsigned, v1]) {
      await expect(() => host.relaySignedLocal(s, proof)).rejects.toThrow(/no version 2 router signature/);
    }
    expect(await relayed(t)).toEqual([]);
  });

  it('is off by default, and refuses for now until the platform has pinned the scope’s tenant', async () => {
    const { t, s } = await pinnedScope();
    const { proof } = await relayTo(t, s);
    // `PlatformScopeDO`: the same supervised scope with no switch.
    const unswitched = platformHost(e.PLATFORM_SCOPE);
    await expect(() => unswitched.relaySignedLocal(s, proof)).rejects.toThrow(/does not take relays at the supervisor/);
    const fresh = scopeId.parse(ulid());
    await host.provisionScopeLocal({ tenantId: t, scopeId: fresh, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const unpinned = (await relayTo(t, fresh)).proof;
    await expect(() => host.relaySignedLocal(fresh, unpinned)).rejects.toThrow(/no tenant is pinned/);
    expect(await relayed(t)).toEqual([]);
  });
});

describe('admitSignedRelay (#3466)', () => {
  it('refuses a supervisor serving a named environment, and spends no nonce on any refusal it can see first', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const keys = await wireVerificationKeys({ router: e.SIGNED_RELAY_ROUTER_PUBLIC });
    const claimed: string[] = [];
    const nonces: WireNonceCache = { claim: (nonce) => (claimed.push(nonce), true) };
    const now = () => Math.floor(Date.now() / 1000);
    const admit = async (proof: SignedRelayProof, environment: string | null) =>
      admitSignedRelay({ proof, keys, audience: SIGNED_RELAY_AUDIENCE, serves: { tenantId: t, app: PLATFORM_APP, scopeId: s, environment }, nonces, nowSeconds: now(), clockSeconds: now });

    expect(await admit((await relayTo(t, s)).proof, 'staging')).toEqual({ ok: false, reason: 'environment' });
    expect(await admit((await relayTo(t, s, { scopeId: scopeId.parse(ulid()) })).proof, null)).toEqual({ ok: false, reason: 'scope' });
    expect(await admit((await relayTo(t, s, { v: 1 })).proof, null)).toEqual({ ok: false, reason: 'version' });
    expect(claimed).toEqual([]);
    const { proof, envelope } = await relayTo(t, s);
    expect(await admit(proof, null)).toEqual({ ok: true, envelope });
    expect(claimed).toHaveLength(1);
  });
});
