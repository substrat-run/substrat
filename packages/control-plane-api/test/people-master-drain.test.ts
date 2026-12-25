import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
 * the router, which is where an unbound master is refused. The drain places it, so the drain refuses it by
 * the same rule, on whatever host runs it (this one is SQLite): until the tenant binds the master as one,
 * the call is not placed; once it does, it is. No switch turns this on or off.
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
  const drain = (version: string = versionId) =>
    peerInvokeHandler({ host, actor: staff, resolveVerticalForScope: async () => client })(
      { tenantId: t, scopeId: notes, vertical: 'notes', versionId: version },
      intent(),
    );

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

  it('is refused while the tenant has not bound the master as one, and placed once it has', async () => {
    // No binding, and a binding that does not record the master, are both refused, and nothing is placed.
    expect(await drain()).toMatchObject({ status: 'failed', error: expect.stringMatching(/people master/) });
    await host.admin.setPeerBinding(staff, t, notes, 'todo', todo);
    expect(await drain()).toMatchObject({ status: 'failed', error: expect.stringMatching(/people master/) });
    expect(delivered).toHaveLength(0);
    // The tenant binds it as the master: placed.
    await host.admin.setPeerBinding(staff, t, notes, 'todo', todo, undefined, { people: true });
    expect(await drain()).toMatchObject({ status: 'done' });
    expect(delivered).toEqual([todo]);
  });

  it('leaves the call pending, neither refused nor placed, when whether the target is its master cannot be read', async () => {
    await host.admin.setPeerBinding(staff, t, notes, 'todo', todo, undefined, { people: true });
    const read = vi.spyOn(host.admin, 'versionManifest').mockRejectedValueOnce(new Error('directory unreachable'));
    const placed = delivered.length;
    try {
      expect(await drain()).toMatchObject({ status: 'pending', error: expect.stringMatching(/people master: .*directory unreachable/) });
      expect(delivered).toHaveLength(placed);
      // The next attempt reads again and places it.
      expect(await drain()).toMatchObject({ status: 'done' });
      expect(delivered).toHaveLength(placed + 1);
    } finally {
      read.mockRestore();
    }
  });

  it('places a call from a version that takes its people from no one, bound or not', async () => {
    const plain = ulid();
    await host.admin.publishVersion(staff, {
      id: plain, verticalSlug: 'notes', version: `1.0.${plain.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `notes-${plain.toLowerCase()}`, manifestJson: JSON.stringify({ calls: ['todo'] }),
    });
    await host.admin.setPeerBinding(staff, t, notes, 'todo', todo);
    expect(await drain(plain)).toMatchObject({ status: 'done' });
    expect(delivered.at(-1)).toBe(todo);
  });
});
