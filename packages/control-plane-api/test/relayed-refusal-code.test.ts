import { describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { VerticalClient } from '../src/index.js';
import { mapError } from '../src/errors.js';

/**
 * The console's "Refused" on a staff revoke of a per-entity grant (#4586) rests on one fact: only the
 * control plane's own refusal carries a problem code. A refusal an app answered, with a code of its own,
 * reaches staff as the app's status alone (`about:blank`), so the console reads it as "Not confirmed".
 */
describe('an app’s problem document relayed to staff never carries a code', () => {
  const request = {
    tenantId: tenantId.parse(ulid()),
    scopeId: scopeId.parse(ulid()),
    principalId: principalId.parse(ulid()),
    actor: platformActorId.parse(ulid()),
    permission: 'todo:read',
    entity: { entityType: 'list', entityId: ulid() },
  } as never;

  it.each([
    ['forbidden', 403],
    ['validation_failed', 422],
    ['unavailable', 503],
    ['not_found', 404],
  ])('%s from the app', async (code, status) => {
    const client = new VerticalClient({
      platformSecret: 'secret',
      fetch: async () => new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, detail: 'the app said so' }), { status, headers: { 'content-type': 'application/problem+json' } }),
    });
    const error = await client.revokeEntityGrant(request).catch((e: unknown) => e);
    const relayed = mapError(error);
    expect(relayed.status).toBe(status === 404 ? 501 : status);
    expect(relayed.body).not.toHaveProperty('code');
    expect(relayed.body).toMatchObject({ type: 'about:blank' });
  });
});
