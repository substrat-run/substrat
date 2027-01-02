/**
 * #3466 (broker RFC §6.2): the supervisor checks the envelope of a message another app's broker
 * relays here. In local workerd, through the platform's own `CloudflareScopeHost`, against a
 * supervised scope with the switch on (`SignedRelayScopeDO`, fixture/worker.ts), signed as the router
 * signs a relay (`handleBrokerRelay`: a call naming the receiving instance and the caller).
 *
 * What it holds:
 *   - exactly the tenant, app, scope and environment the supervisor serves is admitted, and its
 *     broker takes the message once;
 *   - any other tenant, app, scope, audience or environment, a body whose caller or target is not
 *     the signed one, a signature by another key and a replay are refused, finally, spending no
 *     nonce on a refusal it can see first; so is a body changed after signing, and the second of two
 *     overlapping uses of one proof;
 *   - a call with no signature is refused for now: it throws, so the sending broker retries (a
 *     rollout out of order, the router not signing yet), never settles;
 *   - off by default, and a scope whose tenant no platform call has pinned refuses for now.
 *
 * And a peer call's envelope, checked at the supervisor before the facet runs it (the same scope,
 * its peer switch on), signed as the router signs one (`invokeVertical`):
 *   - exactly its own tenant, app, scope and production, from the signed caller, is admitted once,
 *     and the facet runs the signed body's operation and input, whatever input the script passed;
 *   - another tenant, scope or environment, a caller or a call (operation, caller, idempotency key)
 *     other than the signed one, and a replay are refused, `forbidden`, each for its own reason;
 *   - the call the control plane delivers from a queue is admitted the same way, on the platform's key
 *     at the marked target, and only as a queued one; forged, unmarked or made otherwise, it is refused;
 *   - no signature, one no longer current, and an unpinned scope are refused for now, `unavailable`;
 *   - with the switch off, a peer call runs as it always did, whatever proof it carries.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  BROKER_RELAY_PATH,
  QUEUED_PEER_CALL_TARGET,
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
import { brokerName, ulid, type InvokeOptions } from '@substrat-run/kernel';
import type { CloudflareScopeHost } from '../src/host.js';
import { admitSignedPeer, admitSignedRelay, SIGNED_PEER_PATH, type PeerCallAsked } from '../src/supervisor-identity.js';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import { PEER_APP, PLATFORM_ROLES } from './fixture/platform-module.js';
import { PLATFORM_APP, platformHost, SIGNED_RELAY_AUDIENCE, type SignedRelayEnv } from './fixture/worker.js';

const e = env as unknown as SignedRelayEnv;
const owner = principalId.parse(ulid());
const host = platformHost(e.SIGNED_RELAY_SCOPE);
const CALLER_APP = 'relay-sender';

interface Signing {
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
  const issued = await signWireEnvelope(await importWireSigningKey(change.privateKey ?? e.SIGNED_RELAY_ROUTER_PRIVATE), {
    iss: 'router',
    kind: 'call',
    aud: change.aud ?? SIGNED_RELAY_AUDIENCE,
    ...signed,
    callerApp: CALLER_APP,
    callerScope,
    actor: 'app' as const,
    method: 'POST',
    target: BROKER_RELAY_PATH,
    body,
  });
  return { proof: { envelope: issued.header, signature: issued.signature, body }, envelope };
}

/** A provisioned scope whose tenant the platform's own call has pinned: its first invoke. */
async function pinnedScope(on: CloudflareScopeHost = host): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await on.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await on.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'first' });
  return { t, s };
}

const relayed = (t: TenantId) =>
  (e.SIGNED_RELAY_BROKER.get(e.SIGNED_RELAY_BROKER.idFromName(brokerName(t, PLATFORM_APP))) as unknown as {
    relayed(): Promise<RelayEnvelope[]>;
  }).relayed();

const FORBIDDEN = { outcome: 'refused', reason: 'forbidden', message: 'the relay was not signed for this scope' };

/**
 * Whether the supervisor's `broker_guard` row still stands (#3937): a scope with no environment
 * confirmed answers a person's erasure empty only while it does.
 */
const guarded = (s: ScopeId) =>
  runInDurableObject(e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)), (_instance, state) =>
    state.storage.sql.exec(`SELECT 1 FROM _substrat_supervisor WHERE key = 'broker_guard'`).toArray().length > 0,
  );

describe('the supervisor checks a relayed message’s signed identity (#3466)', () => {
  it('admits exactly its own tenant, app, scope and environment, once, and its broker takes the message', async () => {
    const { t, s } = await pinnedScope();
    const { proof, envelope } = await relayTo(t, s);
    expect(await guarded(s)).toBe(true);
    expect(await host.relaySignedLocal(s, proof)).toEqual({ outcome: 'accepted', duplicate: false });
    expect(await relayed(t)).toEqual([envelope]);
    // The broker now holds a message naming this scope's people, so an erasure may no longer answer empty.
    expect(await guarded(s)).toBe(false);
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
    // Nothing reached the broker, so the guard stands.
    expect(await guarded(s)).toBe(true);
  });

  it('refuses a relay with no signature for now, so the sender retries', async () => {
    const { t, s } = await pinnedScope();
    const unsigned = { ...(await relayTo(t, s)).proof, signature: '' };
    await expect(() => host.relaySignedLocal(s, unsigned)).rejects.toThrow(/no router signature/);
    expect(await relayed(t)).toEqual([]);
  });

  it('is off by default, and refuses for now until the platform has pinned the scope’s tenant', async () => {
    const { t, s } = await pinnedScope();
    const { proof } = await relayTo(t, s);
    // `PlatformScopeDO`: the same supervised scope with no switch.
    const unswitched = platformHost(e.PLATFORM_SCOPE);
    await expect(() => unswitched.relaySignedLocal(s, proof)).rejects.toThrow(/does not take relays at the supervisor/);
    const fresh = scopeId.parse(ulid());
    const unpinned = (await relayTo(t, fresh)).proof;
    await expect(() => host.relaySignedLocal(fresh, unpinned)).rejects.toThrow(/no tenant is pinned/);
    expect(await relayed(t)).toEqual([]);
  });
});

describe('admitSignedRelay (#3466)', () => {
  it('refuses a supervisor serving a named environment, and a relay naming one, and spends no nonce on any refusal it can see first', async () => {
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
    // D-83 (#3530): a relay between two environments' brokers names an environment, which no supervisor addresses yet.
    const between = await relayTo(t, s, { body: (envelope) => ({ ...envelope, target: { ...envelope.target, environment: 'staging' } }) });
    expect(await admit(between.proof, null)).toEqual({ ok: false, reason: 'environment' });
    expect(claimed).toEqual([]);
    const { proof, envelope } = await relayTo(t, s);
    expect(await admit(proof, null)).toEqual({ ok: true, envelope });
    expect(claimed).toHaveLength(1);
  });
});

/** `/internal/vertical-invoke`'s body, as the router writes it for a peer call. */
interface PeerBody {
  caller: { vertical: string; scope: string; tenantSlug?: string };
  tenantId: string;
  scopeId: string;
  operation: string;
  input?: unknown;
  idempotencyKey?: string;
  onBehalf?: { token: string };
  asks?: 'person';
}

interface PeerSigning extends Omit<Signing, 'body'> {
  readonly iss?: 'router' | 'platform';
  /** Who the router signed the call for: the calling app, unless a test names a person. */
  readonly actor?: 'app' | `person:${string}`;
  /** What the body says, where it should differ from what is signed. */
  readonly body?: (body: PeerBody) => PeerBody;
  /** The bin the call adds: a fresh one unless a test re-signs the same work. */
  readonly binId?: string;
  /** The request target signed, where it should differ from the issuer's own. */
  readonly target?: string;
  /** When it was signed, in epoch seconds: now, unless a test signs an old one. */
  readonly iat?: number;
}

/**
 * A peer call from `PEER_APP` to scope `s` of tenant `t` adding one bin, signed as the router signs one,
 * or, with `iss: 'platform'`, as the control plane signs the one it delivers from the caller's queue
 * (`verticalInvoke`): on its own key, at the marked target, the caller named by the signed body alone.
 */
async function peerCallTo(t: string, s: string, change: PeerSigning = {}): Promise<{ proof: SignedRelayProof; call: PeerBody; binId: string }> {
  const callerScope = scopeId.parse(ulid());
  const signed = { tenantId: change.tenantId ?? t, scopeId: change.scopeId ?? s, vertical: change.vertical ?? PLATFORM_APP };
  const binId = change.binId ?? ulid();
  const call: PeerBody = {
    caller: { vertical: PEER_APP, scope: callerScope },
    tenantId: signed.tenantId,
    scopeId: signed.scopeId,
    operation: 'bins/add',
    input: { binId },
  };
  const body = JSON.stringify(change.body ? change.body(call) : call);
  const iss = change.iss ?? 'router';
  const ownKey = iss === 'platform' ? e.SIGNED_PLATFORM_PRIVATE : e.SIGNED_RELAY_ROUTER_PRIVATE;
  const issued = await signWireEnvelope(await importWireSigningKey(change.privateKey ?? ownKey), {
    iss,
    kind: 'call',
    aud: change.aud ?? SIGNED_RELAY_AUDIENCE,
    tenantId: signed.tenantId,
    scopeId: signed.scopeId,
    // A platform-signed call names no app: the control plane's own peer call.
    ...(iss === 'router' ? { vertical: signed.vertical } : {}),
    ...(iss === 'router' ? { callerApp: PEER_APP, callerScope, actor: change.actor ?? ('app' as const) } : { actor: 'platform' as const }),
    method: 'POST',
    target: change.target ?? (iss === 'platform' ? QUEUED_PEER_CALL_TARGET : SIGNED_PEER_PATH),
    ...(change.iat !== undefined ? { iat: change.iat } : {}),
    body,
  });
  return { proof: { envelope: issued.header, signature: issued.signature, body }, call, binId };
}

/** The call as the peer door hands it to the host: the body's caller, tenant, scope, operation and input. */
const peerInvoke = (on: CloudflareScopeHost, call: PeerBody, proof?: SignedRelayProof, input: unknown = call.input, options?: InvokeOptions) =>
  on.verticalInvokeLocal({ ...call.caller, scope: scopeId.parse(call.caller.scope) }, tenantId.parse(call.tenantId), scopeId.parse(call.scopeId), call.operation, input, options, proof);

/** The same for the call the control plane delivers from a queue, as the door marks it: queued, under the intent's id. */
const queuedInvoke = (on: CloudflareScopeHost, call: PeerBody, proof?: SignedRelayProof, input: unknown = call.input) =>
  peerInvoke(on, call, proof, input, { queued: true, ...(call.idempotencyKey !== undefined ? { idempotencyKey: call.idempotencyKey } : {}) });

const binExists = async (on: CloudflareScopeHost, t: TenantId, s: ScopeId, binId: string) =>
  ((await (await on.getScope(owner, t, s)).invoke('bins/exists', { binId })) as { exists: boolean }).exists;

const NOT_SIGNED_HERE = /a peer call refused: it was not signed for this scope/;
const FOR_NOW = /a peer call refused for now/;

describe('the supervisor checks a peer call’s signed identity (#3466)', () => {
  it('admits exactly its own call once, and the facet runs the signed operation and input', async () => {
    const { t, s } = await pinnedScope();
    const { proof, call, binId } = await peerCallTo(t, s);
    // The script hands on another input than the router signed: the signed one is what runs.
    expect(await peerInvoke(host, call, proof, { binId: 'what-the-script-said' })).toEqual({ binId });
    expect(await binExists(host, t, s, binId)).toBe(true);
    expect(await binExists(host, t, s, 'what-the-script-said')).toBe(false);
    // The same proof again is a replay, spent in the supervisor's own store.
    await expect(() => peerInvoke(host, call, proof)).rejects.toThrow(NOT_SIGNED_HERE);
  });

  it('refuses a call signed for another instance or caller, or made other than signed, and runs none of them', async () => {
    const { t, s } = await pinnedScope();
    const refused: { proof: SignedRelayProof; call: PeerBody; binId: string }[] = [
      await peerCallTo(t, s, { tenantId: tenantId.parse(ulid()) }),
      await peerCallTo(t, s, { scopeId: scopeId.parse(ulid()) }),
      await peerCallTo(t, s, { body: (b) => ({ ...b, caller: { ...b.caller, scope: scopeId.parse(ulid()) } }) }),
    ];
    for (const { proof, call } of refused) {
      // The script makes the call against this scope, whatever the router signed.
      await expect(() => peerInvoke(host, { ...call, tenantId: t, scopeId: s }, proof)).rejects.toThrow(NOT_SIGNED_HERE);
    }
    // Signed as it should be, then made as another operation by the script.
    const made = await peerCallTo(t, s);
    await expect(() => peerInvoke(host, { ...made.call, operation: 'bins/exists' }, made.proof)).rejects.toThrow(NOT_SIGNED_HERE);
    for (const { binId } of [...refused, made]) expect(await binExists(host, t, s, binId)).toBe(false);
  });

  it('admits the call the control plane delivers from a queue, once, and a redelivery under its own signature runs nothing twice', async () => {
    const { t, s } = await pinnedScope();
    const idempotencyKey = ulid();
    const queued = await peerCallTo(t, s, { iss: 'platform', body: (b) => ({ ...b, idempotencyKey }) });
    const call = { ...queued.call, idempotencyKey };
    expect(await queuedInvoke(host, call, queued.proof, { binId: 'what-the-script-said' })).toEqual({ binId: queued.binId });
    expect(await binExists(host, t, s, queued.binId)).toBe(true);
    expect(await binExists(host, t, s, 'what-the-script-said')).toBe(false);
    await expect(() => queuedInvoke(host, call, queued.proof)).rejects.toThrow(NOT_SIGNED_HERE);
    // The control plane signs each delivery afresh, under the intent's id: a lost answer is replayed.
    // The same caller scope as the first, as a redelivery's is: the recorded answer is that caller's.
    const again = await peerCallTo(t, s, { iss: 'platform', binId: queued.binId, body: (b) => ({ ...b, caller: call.caller, idempotencyKey }) });
    expect(await queuedInvoke(host, call, again.proof)).toEqual({ binId: queued.binId });
  });

  it('refuses a queued call signed for anything else, by anyone else, or made other than signed, and runs none of them', async () => {
    const { t, s } = await pinnedScope();
    const appsOwnKey = (await generateScopeStoreKeyPair()).privateKey;
    const refused: [what: string, change: PeerSigning][] = [
      ['another tenant', { tenantId: tenantId.parse(ulid()) }],
      ['another scope', { scopeId: scopeId.parse(ulid()) }],
      ['another deployment', { aud: 'dispatch-another-deployment' }],
      ["an app's own key", { privateKey: appsOwnKey }],
      ["the router's key", { privateKey: e.SIGNED_RELAY_ROUTER_PRIVATE }],
      ['the unmarked target', { target: SIGNED_PEER_PATH }],
      ['another route', { target: '/internal/vertical-run-status' }],
    ];
    const bins: string[] = [];
    for (const [what, change] of refused) {
      const { proof, call, binId } = await peerCallTo(t, s, { iss: 'platform', ...change });
      bins.push(binId);
      await expect(() => queuedInvoke(host, { ...call, tenantId: t, scopeId: s }, proof), what).rejects.toThrow(NOT_SIGNED_HERE);
    }
    // Signed as it should be. The caller is in the body alone, so what holds it is the body's digest.
    const made = await peerCallTo(t, s, { iss: 'platform' });
    const otherCaller = { ...made.call.caller, scope: scopeId.parse(ulid()) };
    const attempts: [what: string, run: () => Promise<unknown>][] = [
      ['a caller other than signed', () => queuedInvoke(host, { ...made.call, caller: otherCaller }, made.proof)],
      ['a body changed to name that caller', () => queuedInvoke(host, { ...made.call, caller: otherCaller }, { ...made.proof, body: JSON.stringify({ ...made.call, caller: otherCaller }) })],
      ['another operation', () => queuedInvoke(host, { ...made.call, operation: 'bins/exists' }, made.proof)],
      ['not as queued', () => peerInvoke(host, made.call, made.proof)],
    ];
    // And the other way: the router's own call, which an app presents as a delivery from a queue.
    const routed = await peerCallTo(t, s);
    attempts.push(["the router's call as queued", () => queuedInvoke(host, routed.call, routed.proof)]);
    for (const [what, run] of attempts) await expect(run, what).rejects.toThrow(NOT_SIGNED_HERE);
    // With nothing signed, or signed long ago, it is refused for now: the control plane signs it again.
    await expect(() => queuedInvoke(host, made.call)).rejects.toThrow(/refused for now: it carries no signature/);
    const old = await peerCallTo(t, s, { iss: 'platform', iat: Math.floor(Date.now() / 1000) - 600 });
    await expect(() => queuedInvoke(host, old.call, old.proof)).rejects.toThrow(/refused for now: its signature is no longer current/);
    for (const binId of [...bins, made.binId, routed.binId, old.binId]) expect(await binExists(host, t, s, binId), binId).toBe(false);
  });

  it('refuses for now a call with no signature, and one on an unpinned scope', async () => {
    const { t, s } = await pinnedScope();
    const unsigned = await peerCallTo(t, s);
    await expect(() => peerInvoke(host, unsigned.call)).rejects.toThrow(/refused for now: it carries no signature/);
    const fresh = scopeId.parse(ulid());
    await host.provisionScopeLocal({ tenantId: t, scopeId: fresh, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    // As a scope provisioned before a provision pinned its tenant: its receipt written, no pin held.
    const freshStub = () => e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(fresh));
    await runInDurableObject(freshStub(), (_instance, state) => {
      state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'tenant'`);
    });
    // The supervisor keeps the pin in memory: a reset makes it read storage again.
    await runInDurableObject(freshStub(), (_instance, state) => state.abort('scope-facets test: unpinned')).catch(() => undefined);
    const early = await peerCallTo(t, fresh);
    await expect(() => peerInvoke(host, early.call, early.proof)).rejects.toThrow(/refused for now: no tenant is pinned/);
    expect(await binExists(host, t, s, unsigned.binId)).toBe(false);
  });

  // D-84. The second is to change when the supervisor has a method of its own for it: until then a plugin inside an app
  // whose supervisor wants peer calls signed is shut, not open.
  it('refuses for now a question about a person with no signature, from a peer and from the door of a plugin\'s host', async () => {
    const { t, s } = await pinnedScope();
    const asked = await peerCallTo(t, s);
    await expect(() => peerInvoke(host, { ...asked.call, caller: { ...asked.call.caller, asks: 'person' } } as PeerBody)).rejects.toThrow(/refused for now: it carries no signature/);
    const installed = { plugin: PEER_APP, scopeId: scopeId.parse(ulid()), resolve: 'bins/exists' };
    await expect(() => host.askPersonForPlugin(t, s, installed, { issuer: 'https://id.test', sub: 'ada', verifiedEmail: null })).rejects.toThrow(/refused for now: it carries no signature/);
  });

  it('keeps a moved call\'s proof spent: the re-gated send is told to call again, once, nothing runs, and a freshly signed call runs once', async () => {
    const { t, s } = await pinnedScope();
    const { proof, call, binId } = await peerCallTo(t, s);
    // The door's send with an instance the facet no longer has, as after a restart between the gate
    // and the call: answered as moved before any operation, and nothing runs.
    const scope = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      invoke(...args: unknown[]): Promise<{ systemDoorMoved?: boolean }>;
    };
    const caller = { vertical: call.caller.vertical, scope: call.caller.scope };
    const stale = [call.operation, call.input, principalId.parse(ulid()), t, s, undefined, undefined, undefined, true, undefined, undefined, undefined, caller, 'a-stale-instance', undefined, undefined, proof];
    expect(await scope.invoke(...stale)).toMatchObject({ systemDoorMoved: true });
    // Two re-gated sends of the same proof at once: one is told to make the call again, the other is a
    // replay, and the proof admits neither.
    const outcomes = await Promise.allSettled([peerInvoke(host, call, proof), peerInvoke(host, call, proof)]);
    const reasons = outcomes.map((o) => (o.status === 'rejected' ? String((o.reason as Error).message) : 'ran'));
    expect(reasons.filter((r) => /the scope restarted or moved after its door read it, and nothing ran/.test(r))).toHaveLength(1);
    expect(reasons.filter((r) => NOT_SIGNED_HERE.test(r))).toHaveLength(1);
    // A further send is a replay too, and nothing ever ran.
    await expect(() => peerInvoke(host, call, proof)).rejects.toThrow(NOT_SIGNED_HERE);
    expect(await binExists(host, t, s, binId)).toBe(false);
    // Making the call again is a fresh signature from the router (its retry re-signs, with a fresh
    // nonce: apps/router/test/wire-sign.test.ts): the same work runs once, and its proof is spent.
    const again = await peerCallTo(t, s, { binId });
    expect(await peerInvoke(host, again.call, again.proof)).toEqual({ binId });
    expect(await binExists(host, t, s, binId)).toBe(true);
    await expect(() => peerInvoke(host, again.call, again.proof)).rejects.toThrow(NOT_SIGNED_HERE);
  });

  // The other way a facet says it: a later move overtook the call between the host's read of the scope's
  // record and its arrival (`ServedCall`). The host asks the record once more and sends the same proof again.
  it.each([
    { from: 'the router', sign: {}, send: peerInvoke, options: undefined },
    { from: 'the control plane, queued', sign: { iss: 'platform' }, send: queuedInvoke, options: { queued: true } },
  ] as const)('tells a call from $from that a later move overtook to call again, never that it is refused for good', async ({ sign, send, options }) => {
    const { t, s } = await pinnedScope();
    const { proof, call, binId } = await peerCallTo(t, s, sign);
    const scope = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveCall(method: string, args: unknown[], routedUnder: number): Promise<unknown>;
    };
    const args = [call.operation, call.input, principalId.parse(ulid()), t, s, undefined, undefined, undefined, true, options, undefined, undefined, call.caller, undefined, undefined, undefined, proof];
    expect(await scope.serveCall('invoke', args, 999)).toEqual({ moved: true });
    await expect(() => send(host, call, proof)).rejects.toThrow(FOR_NOW);
    // Its proof stays spent, and nothing ran.
    await expect(() => send(host, call, proof)).rejects.toThrow(NOT_SIGNED_HERE);
    expect(await binExists(host, t, s, binId)).toBe(false);
  });

  /** Two scopes of one tenant: production's install of the target app, and a named environment's pair of it (D-83). */
  async function installAndPair(on: CloudflareScopeHost): Promise<{ t: TenantId; install: ScopeId; pair: ScopeId }> {
    const { t, s: install } = await pinnedScope(on);
    const pair = scopeId.parse(ulid());
    await on.provisionScopeLocal({ tenantId: t, scopeId: pair, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await (await on.getScope(owner, t, pair)).invoke('facets/touch', { noteId: 'first' });
    return { t, install, pair };
  }

  it('with the switch off, a named environment\'s peer call to its pair runs at the pair, as before', async () => {
    const unswitched = platformHost(e.PLATFORM_SCOPE);
    const { t, install, pair } = await installAndPair(unswitched);
    const toPair = await peerCallTo(t, pair);
    expect(await peerInvoke(unswitched, toPair.call)).toEqual({ binId: toPair.binId });
    expect(await binExists(unswitched, t, pair, toPair.binId)).toBe(true);
    expect(await binExists(unswitched, t, install, toPair.binId)).toBe(false);
  });

  it('with the switch on, a named environment\'s peer call is admitted only at the pair it was signed for, never production\'s install', async () => {
    const { t, install, pair } = await installAndPair(host);
    // The router signs the pair's call as it signs production's: its own scope, the router's key.
    const toPair = await peerCallTo(t, pair);
    expect(await peerInvoke(host, toPair.call, toPair.proof)).toEqual({ binId: toPair.binId });
    expect(await binExists(host, t, install, toPair.binId)).toBe(false);
    // That envelope, handed to production's install instead, is refused there, and nothing runs.
    const moved = await peerCallTo(t, pair);
    await expect(() => peerInvoke(host, { ...moved.call, scopeId: install }, moved.proof)).rejects.toThrow(NOT_SIGNED_HERE);
    expect(await binExists(host, t, install, moved.binId)).toBe(false);
    // So is a queued call the control plane signed for the pair: at the pair alone.
    const queued = await peerCallTo(t, pair, { iss: 'platform' });
    await expect(() => queuedInvoke(host, { ...queued.call, scopeId: install }, queued.proof)).rejects.toThrow(NOT_SIGNED_HERE);
    expect(await queuedInvoke(host, queued.call, queued.proof)).toEqual({ binId: queued.binId });
    expect(await binExists(host, t, install, queued.binId)).toBe(false);
  });

  it('with the switch off, runs a peer call as before, whatever proof it carries', async () => {
    // `PlatformScopeDO`: the same supervised scope and modules, no switch.
    const unswitched = platformHost(e.PLATFORM_SCOPE);
    const { t, s } = await pinnedScope(unswitched);
    const plain = await peerCallTo(t, s);
    expect(await peerInvoke(unswitched, plain.call)).toEqual({ binId: plain.binId });
    // A proof signed for another tenant, which a supervisor with the switch on would refuse.
    const elsewhere = await peerCallTo(t, s, { tenantId: tenantId.parse(ulid()) });
    expect(await peerInvoke(unswitched, { ...elsewhere.call, tenantId: t }, elsewhere.proof)).toEqual({ binId: elsewhere.binId });
  });
});

describe('admitSignedPeer (#3466)', () => {
  it('names each refusal, and spends no nonce on any refusal it can see first', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const keys = await wireVerificationKeys({ router: e.SIGNED_RELAY_ROUTER_PUBLIC });
    const platformKeys = () => wireVerificationKeys({ platform: e.SIGNED_PLATFORM_PUBLIC });
    const claimed: string[] = [];
    const nonces: WireNonceCache = { claim: (nonce) => (claimed.includes(nonce) ? false : (claimed.push(nonce), true)) };
    const now = () => Math.floor(Date.now() / 1000);
    const askedOf = (call: PeerBody): PeerCallAsked => ({ tenantId: t, scopeId: s, caller: call.caller, operation: call.operation, idempotencyKey: call.idempotencyKey, queued: undefined });
    const queuedOf = (call: PeerBody): PeerCallAsked => ({ ...askedOf(call), queued: true });
    const admit = (proof: SignedRelayProof | null, asked: PeerCallAsked, environment: string | null = null) =>
      admitSignedPeer({ proof, keys, platformKeys, audience: SIGNED_RELAY_AUDIENCE, serves: { tenantId: t, app: PLATFORM_APP, scopeId: s, environment }, nonces, nowSeconds: now(), clockSeconds: now, asked });
    const reasonOf = async (change: PeerSigning, ask: (call: PeerBody) => PeerCallAsked = askedOf, environment: string | null = null) => {
      const { proof, call } = await peerCallTo(t, s, change);
      return admit(proof, ask(call), environment);
    };

    expect(await admit(null, askedOf((await peerCallTo(t, s)).call))).toEqual({ ok: false, reason: 'missing' });
    expect(await reasonOf({}, askedOf, 'staging')).toEqual({ ok: false, reason: 'environment' });
    expect(await reasonOf({ tenantId: tenantId.parse(ulid()) })).toEqual({ ok: false, reason: 'tenant' });
    expect(await reasonOf({ scopeId: scopeId.parse(ulid()) })).toEqual({ ok: false, reason: 'scope' });
    expect(await reasonOf({ body: (b) => ({ ...b, caller: { ...b.caller, vertical: 'someone-else' } }) })).toEqual({ ok: false, reason: 'caller' });
    expect(await reasonOf({}, (call) => ({ ...askedOf(call), caller: { ...call.caller, scope: scopeId.parse(ulid()) } }))).toEqual({ ok: false, reason: 'call' });
    expect(await reasonOf({}, (call) => ({ ...askedOf(call), operation: 'bins/exists' }))).toEqual({ ok: false, reason: 'call' });
    expect(await reasonOf({}, (call) => ({ ...askedOf(call), idempotencyKey: 'not-signed' }))).toEqual({ ok: false, reason: 'call' });
    expect(await reasonOf({}, (call) => ({ ...askedOf(call), tenantId: tenantId.parse(ulid()) }))).toEqual({ ok: false, reason: 'call' });
    expect(await reasonOf({ body: (b) => ({ ...b, operation: '' }) })).toEqual({ ok: false, reason: 'body' });
    expect(await reasonOf({ body: (b) => ({ ...b, scopeId: scopeId.parse(ulid()) }) })).toEqual({ ok: false, reason: 'body' });
    expect(await reasonOf({ body: (b) => ({ ...b, onBehalf: { token: 'a-person' } }) })).toEqual({ ok: false, reason: 'caller' });
    // Signed for a person, with a body that names none: the envelope's own actor refuses it.
    expect(await reasonOf({ actor: `person:${'a'.repeat(64)}` })).toEqual({ ok: false, reason: 'caller' });
    expect(await reasonOf({ vertical: 'another-app' })).toEqual({ ok: false, reason: 'app' });
    // A person question is one only where the signed body says so (D-96).
    expect(await reasonOf({}, (call) => ({ ...askedOf(call), caller: { ...call.caller, asks: 'person' } }))).toEqual({ ok: false, reason: 'call' });
    expect(await reasonOf({}, queuedOf)).toEqual({ ok: false, reason: 'call' });
    // The control plane's queued call: the same pins, its caller the signed body's, and only as a queued one.
    const platform = { iss: 'platform' } as const;
    expect(await reasonOf({ ...platform, tenantId: tenantId.parse(ulid()) }, queuedOf)).toEqual({ ok: false, reason: 'tenant' });
    expect(await reasonOf({ ...platform, scopeId: scopeId.parse(ulid()) }, queuedOf)).toEqual({ ok: false, reason: 'scope' });
    expect(await reasonOf({ ...platform, body: (b) => ({ ...b, scopeId: scopeId.parse(ulid()) }) }, queuedOf)).toEqual({ ok: false, reason: 'body' });
    expect(await reasonOf({ ...platform, body: (b) => ({ ...b, onBehalf: { token: 'a-person' } }) }, queuedOf)).toEqual({ ok: false, reason: 'caller' });
    expect(await reasonOf({ ...platform, body: (b) => ({ ...b, asks: 'person' }) }, queuedOf)).toEqual({ ok: false, reason: 'caller' });
    expect(await reasonOf(platform)).toEqual({ ok: false, reason: 'call' });
    expect(await reasonOf({ ...platform, target: SIGNED_PEER_PATH }, queuedOf)).toEqual({ ok: false, reason: 'unverified', wire: 'target' });
    expect(claimed).toEqual([]);

    const { proof, call, binId } = await peerCallTo(t, s);
    expect(await admit(proof, askedOf(call))).toEqual({ ok: true, call: { operation: 'bins/add', input: { binId }, caller: call.caller } });
    expect(claimed).toHaveLength(1);
    expect(await admit(proof, askedOf(call))).toEqual({ ok: false, reason: 'unverified', wire: 'replay' });
    const queued = await peerCallTo(t, s, platform);
    expect(await admit(queued.proof, queuedOf(queued.call))).toEqual({ ok: true, call: { operation: 'bins/add', input: { binId: queued.binId }, caller: queued.call.caller } });
    expect(await admit(queued.proof, queuedOf(queued.call))).toEqual({ ok: false, reason: 'unverified', wire: 'replay' });
  });
});
