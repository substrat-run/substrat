import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  PEER_INVOKE_KIND,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  type PlatformRequest,
  type ScopeId,
} from '@substrat-run/contracts';
import { peerInvokeHandler } from '../src/platform-drain.js';
import type { VerticalClient } from '../src/vertical-client.js';

/**
 * K-63: a call a module queues to its people master (`ctx.requestPlatform` of a peer call) never reaches
 * the router, which is where `PEOPLE_MASTER_BINDING=enforce` refuses an unbound master. The drain places
 * it, so the drain refuses it by the same rule: until the tenant binds the master as one, the call is not
 * placed; once it does, it is; and with the switch off, nothing changes.
 */
describe('a queued call to the people master (K-63)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const notes = scopeId.parse(ulid());
  const todo = scopeId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let versionId: string;
  const delivered: ScopeId[] = [];
  const client = {
    verticalInvoke: async (input: { scopeId: ScopeId }) => {
      delivered.push(input.scopeId);
      return { ok: true };
    },
  } as unknown as VerticalClient;

  const intent = (): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind: PEER_INVOKE_KIND,
    payload: { vertical: 'todo', operation: 'todo/resolve-person' },
    requestedBy: principalId.parse(ulid()),
    status: 'pending',
    attempts: 0,
    lastError: null,
    result: null,
    requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'],
    settledAt: null,
  });
  const drain = (enforce: boolean) =>
    peerInvokeHandler({
      host,
      actor: staff,
      resolveVerticalForScope: async () => client,
      ...(enforce ? { peopleMasterBinding: 'enforce' as const } : {}),
    })({ tenantId: t, scopeId: notes, vertical: 'notes', versionId }, intent());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-people-master-drain-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    for (const [s, vertical] of [[notes, 'notes'], [todo, 'todo']] as const) {
      await host.admin.registerVertical(staff, { slug: vertical, name: vertical, source: 'cli' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
    }
    versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: 'notes', version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `notes-${versionId.toLowerCase()}`,
      manifestJson: JSON.stringify({ calls: ['todo'], people: { master: 'todo' } }),
    });
    await host.admin.admitVersion(staff, versionId).catch(() => undefined);
    await host.admin.bindScopeVersion(staff, t, notes, versionId);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is refused while the tenant has not bound the master as one, and placed once it has, under the switch alone', async () => {
    // Off: placed as it always was, the master reached by name.
    expect(await drain(false)).toMatchObject({ status: 'done' });
    // Enforced: no binding, and a binding that does not record the master, are both refused, and nothing is placed.
    const before = delivered.length;
    expect(await drain(true)).toMatchObject({ status: 'failed', error: expect.stringMatching(/people master/) });
    await host.admin.setPeerBinding(staff, t, notes, 'todo', todo);
    expect(await drain(true)).toMatchObject({ status: 'failed', error: expect.stringMatching(/people master/) });
    expect(delivered).toHaveLength(before);
    // The tenant binds it as the master: placed.
    await host.admin.setPeerBinding(staff, t, notes, 'todo', todo, undefined, { people: true });
    expect(await drain(true)).toMatchObject({ status: 'done' });
    expect(delivered.at(-1)).toBe(todo);
  });
});
