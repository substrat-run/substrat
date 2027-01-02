import { describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, scopeStatus, tenantId, type ScopeStatus } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid } from '@substrat-run/kernel';
import { establishedInstall, type ProvisionAsker } from '../src/established-install.js';
import type { VerticalClient } from '../src/index.js';

const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const actor = platformActorId.parse(ulid());
const STARTER = principalId.parse(ulid());
const TEAMMATE = principalId.parse(ulid());

const staff: ProvisionAsker = { kind: 'request', principal: { kind: 'staff', actor } };
const team = (principal?: typeof STARTER): ProvisionAsker => ({
  kind: 'request',
  principal: { kind: 'tenant', actor, tenantId: at.tenantId, ...(principal ? { onBehalfOf: { principal, tenantId: at.tenantId } } : {}) },
});
const signedIn = (person: string): ProvisionAsker => ({
  kind: 'request',
  principal: { kind: 'builder', actor, tenantId: at.tenantId, tenantSlug: 'acme', person: { id: person } },
});

const CREATED = '2026-03-01T10:00:00.000Z';

/** `starter`: the person on the oldest provision row; null for a row that records nobody. `rowAt`: when it is stamped. */
const deps = (starter: typeof STARTER | null = STARTER, rowAt = '2026-03-01T10:00:02.000Z') => ({
  actor,
  admin: {
    listVerticals: async () => [{ slug: 'auth-server' }, { slug: 'acme/shop' }],
    auditLog: async () => [{ at: rowAt, actor, onBehalfOf: starter ? { principal: starter, tenantId: at.tenantId } : null }],
    resolveIdentity: async (_t: unknown, _p: string, person: string) => (person === 'starter' ? { principal: STARTER } : null),
  } as unknown as Parameters<typeof establishedInstall>[3]['admin'],
});

const seat = (answer: string) => {
  const asked = { count: 0 };
  const vertical = {
    ownerSeat: async () => {
      asked.count += 1;
      if (/^\d+$/.test(answer)) throw new ControlPlaneError(Number(answer), 'the app answered');
      return { state: answer, owner: null, firstSignIn: null, claimLink: null };
    },
  } as unknown as VerticalClient;
  return { vertical, asked };
};

const run = (answer: string, status: ScopeStatus, asker: ProvisionAsker, app = 'auth-server', intended = app, starter?: typeof STARTER | null, rowAt?: string) => {
  const s = seat(answer);
  const got = establishedInstall(s.vertical, { ...at, status, app, intended, createdAt: CREATED }, asker, deps(starter, rowAt)).then(
    (r) => (r.go ? 'runs' : 'settled' in r ? 'settled' : 'refused'),
    () => 'thrown',
  );
  return got.then((g) => ({ got: g, asked: s.asked.count }));
};

/** What the app answers about the seat, and what a scope in use makes of it, for staff on an issuer app. */
const ANSWERS = [
  ['claimed', 'runs'],
  ['unclaimed', 'runs'],
  ['unknown', 'refused'],
  ['501', 'runs'],
  ['404', 'thrown'],
  ['503', 'thrown'],
] as const;

describe('establishedInstall: a scope status against the app’s answer about its owner seat', () => {
  it.each(scopeStatus.options)('%s', async (status) => {
    for (const [answer, inUse] of ANSWERS) {
      // Never activated: a first install, or its retry, of which the app is asked nothing.
      expect({ answer, ...(await run(answer, status, staff)) }).toEqual(
        status === 'provisioning' ? { answer, got: 'runs', asked: 0 } : { answer, got: inUse, asked: 1 },
      );
    }
  });
});

describe('establishedInstall: an unfinished install', () => {
  const RESTORED = '2026-03-09T10:00:00.000Z';
  const elsewhere: ProvisionAsker = { kind: 'request', principal: { kind: 'tenant', actor: platformActorId.parse(ulid()), tenantId: at.tenantId } };
  it.each([
    ['a person’s: the starter, by a team credential', team(STARTER), STARTER, CREATED, 'runs'],
    ['a person’s: the starter, signed in', signedIn('starter'), STARTER, CREATED, 'runs'],
    ['a person’s: a teammate', team(TEAMMATE), STARTER, CREATED, 'refused'],
    ['a person’s: a team credential for nobody', team(), STARTER, CREATED, 'refused'],
    ['a person’s: a platform pass', { kind: 'pass' }, STARTER, CREATED, 'refused'],
    ['nobody’s: a platform pass', { kind: 'pass' }, null, CREATED, 'runs'],
    ['nobody’s: the team credential for nobody that started it', team(), null, CREATED, 'runs'],
    ['nobody’s: the same credential of another actor', elsewhere, null, CREATED, 'refused'],
    ['nobody’s: a person', team(STARTER), null, CREATED, 'refused'],
    ['no row from its creation: a platform pass', { kind: 'pass' }, STARTER, RESTORED, 'runs'],
    ['no row from its creation: a person', team(STARTER), STARTER, RESTORED, 'refused'],
  ] as const)('%s', async (_who, asker, starter, rowAt, expected) => {
    expect(await run('claimed', 'provisioning', asker, 'acme/shop', 'acme/shop', starter, rowAt)).toEqual({ got: expected, asked: 0 });
  });
});

describe('establishedInstall: a scope in use whose app keeps no owner seat (501)', () => {
  it.each([
    ['staff', staff, 'runs'],
    ['the starter, by a team credential', team(STARTER), 'runs'],
    ['the starter, signed in', signedIn('starter'), 'runs'],
    ['a teammate', team(TEAMMATE), 'refused'],
    ['a sign-in that is nobody in the tenant', signedIn('stranger'), 'refused'],
    ['a team credential for nobody', team(), 'refused'],
    ['a platform pass', { kind: 'pass' }, 'refused'],
  ] as const)('an issuer app: %s', async (_who, asker, expected) => {
    expect((await run('501', 'active', asker)).got).toBe(expected);
  });

  it('an issuer app whose install records no person: staff only', async () => {
    expect((await run('501', 'active', team(STARTER), 'auth-server', 'auth-server', null)).got).toBe('refused');
    expect((await run('501', 'active', staff, 'auth-server', 'auth-server', null)).got).toBe('runs');
  });

  it('an issuer app whose oldest row is not from the scope’s creation: staff only', async () => {
    const restored = '2026-03-09T10:00:00.000Z';
    expect((await run('501', 'active', team(STARTER), 'auth-server', 'auth-server', STARTER, restored)).got).toBe('refused');
    expect((await run('501', 'active', staff, 'auth-server', 'auth-server', STARTER, restored)).got).toBe('runs');
  });

  it.each([
    ['staff', staff, 'active', 'acme/shop', 'refused'],
    ['the starter', team(STARTER), 'active', 'acme/shop', 'refused'],
    ['a platform pass, the same app and active', { kind: 'pass' }, 'active', 'acme/shop', 'settled'],
    ['a platform pass naming another app', { kind: 'pass' }, 'active', 'acme/desk', 'refused'],
    ['a platform pass on a suspended scope', { kind: 'pass' }, 'suspended', 'acme/shop', 'refused'],
  ] as const)('any other app: %s', async (_who, asker, status, intended, expected) => {
    expect((await run('501', status, asker, 'acme/shop', intended)).got).toBe(expected);
  });
});
