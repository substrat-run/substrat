import { describe, expect, it } from 'vitest';
import { connectionGrantRecord, type ConnectionGrantRecord } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { connectionEntityGrantsForScope, connectionGrantsForScope } from '../src/vertical-client.js';

/**
 * #4857: a connection grant narrowed to one entity is delivered apart from the scope-wide ones. A
 * deployment built before `connectionEntityGrants` reads only `connectionGrants`, and its parse drops
 * an unknown `entity`: carried there, the key would be seated on the whole scope.
 */
describe('connection grant delivery keeps a narrowed grant out of connectionGrants (#4857)', () => {
  const s1 = ulid();
  const s2 = ulid();
  const folder = { entityType: 'folder', entityId: 'inbox' };
  const record = (over: Partial<ConnectionGrantRecord>): ConnectionGrantRecord =>
    connectionGrantRecord.parse({
      connectionId: ulid(),
      tenantId: ulid(),
      vertical: 'drive',
      permission: 'drive:land',
      scopeId: s1,
      expiresAt: null,
      grantedBy: ulid(),
      grantedAt: '2026-12-01T00:00:00.000Z',
      revokedAt: null,
      ...over,
    });
  const wide = record({});
  const tenantWide = record({ scopeId: null });
  const narrowed = record({ entity: folder });
  const elsewhere = record({ entity: folder, scopeId: s2 });
  const grants = [wide, tenantWide, narrowed, elsewhere];

  it('hands each grant to exactly one field, and a narrowed one only to its own scope, with its entity', () => {
    expect(connectionGrantsForScope(grants, 'drive', s1 as never).map((g) => g.connectionId)).toEqual([wide.connectionId, tenantWide.connectionId]);
    expect(connectionEntityGrantsForScope(grants, 'drive', s1 as never)).toEqual([
      { connectionId: narrowed.connectionId, permission: 'drive:land', entity: folder },
    ]);
  });
});
