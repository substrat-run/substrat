import { describe, expect, it } from 'vitest';
import { scopeId, scopeStatus, tenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid } from '@substrat-run/kernel';
import { establishedInstallRefusal } from '../src/established-install.js';
import type { VerticalClient } from '../src/index.js';

const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };

/** What the app answers about the seat, and what a scope in use makes of it. */
const ANSWERS = [
  ['claimed', 'runs'],
  ['unclaimed', 'runs'],
  ['unknown', 'refused'],
  ['501', 'runs'],
  ['404', 'thrown'],
  ['503', 'thrown'],
] as const;

describe('establishedInstallRefusal: a scope status against the app’s answer about its owner seat', () => {
  it.each(scopeStatus.options)('%s', async (status) => {
    for (const [answer, inUse] of ANSWERS) {
      let asked = 0;
      const vertical = {
        ownerSeat: async () => {
          asked += 1;
          if (/^\d+$/.test(answer)) throw new ControlPlaneError(Number(answer), 'the app answered');
          return { state: answer, owner: null, firstSignIn: null, claimLink: null };
        },
      } as unknown as VerticalClient;
      const got = await establishedInstallRefusal(vertical, { ...at, status }).then(
        (refusal) => (refusal === null ? 'runs' : 'refused'),
        () => 'thrown',
      );
      // Never activated: a first install, or its retry, which asks nothing.
      expect({ answer, got, asked }).toEqual(
        status === 'provisioning' ? { answer, got: 'runs', asked: 0 } : { answer, got: inUse, asked: 1 },
      );
    }
  });
});
