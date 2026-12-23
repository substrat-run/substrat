import { describe, expect, it } from 'vitest';
import { permissionKey, platformActorId, principalId, provesNothingChanged, scopeId, tenantId } from '@substrat-run/contracts';
import { auditedScopePermissionWrite, ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-api';
import { entityGrantDelegationOver } from '../src/worker.js';

/**
 * #4586: staff's revoke of a per-entity grant reaches the deployment serving the scope. The
 * delegation's body over a fake ladder: resolved as the operator from the served record; what
 * reaches the app's client is the wire input; a scope no deployment serves is a 501 with nothing sent.
 */
describe('entityGrantDelegationOver (#4586)', () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const actor = platformActorId.parse(ulid());
  const served = { vertical: 'desk', verticalVersionId: 'v-7', servingRef: null };
  const wire = { tenantId: t, scopeId: s, principalId: principalId.parse(ulid()), permission: permissionKey.parse('crate:read'), entity: { entityType: 'crate', entityId: 'c1' }, actor };

  it('resolves the deployment as the operator and revokes there', async () => {
    const asked: unknown[] = [];
    const sent: unknown[] = [];
    const delegation = entityGrantDelegationOver(async (who, scope) => {
      asked.push([who, scope]);
      return { revokeEntityGrant: async (input) => (sent.push(input), { changed: true }) };
    });
    await expect(delegation.revoke({ ...wire, served })).resolves.toEqual({ changed: true });
    expect(asked).toEqual([[actor, { tenantId: t, id: s, ...served }]]);
    expect(sent).toEqual([wire]);
  });

  it('a scope no deployment serves is a 501, audited refused, never an open intent', async () => {
    const phases: string[] = [];
    const err = await auditedScopePermissionWrite({
      action: 'revokeEntityGrant',
      request: { ...wire },
      record: (after) => void phases.push(after.phase as string),
      write: () => entityGrantDelegationOver(async () => undefined).revoke({ ...wire, served }),
      logError: () => undefined,
    }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ControlPlaneError);
    expect(provesNothingChanged(err)).toBe(true);
    expect((err as Error).message).toMatch(/no deployment serving scope .*'desk'.* not revoked/);
    expect(phases).toEqual(['intent', 'refused']);
  });
});
