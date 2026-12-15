import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { dependentsOf } from '../src/index.js';

/**
 * K-63: an erasure at the master reaches every dependent, including apps a tenant pushed itself. A
 * push pinned to a tenant registers `<tenantSlug>/<slug>`, while `substrat.people` names its master
 * by the bare slug, as `substrat.calls` does; the peer rule (`samePeerVertical`) reads the two as
 * one app, and so must the fan-out, or the person's rows stay in every such dependent.
 */
let dir: string;
let host: SqliteScopeHost;
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());

const install = async (vertical: string, manifest: object): Promise<ScopeId> => {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await host.admin.activateScope(staff, t, s);
  const id = ulid();
  await host.admin.publishVersion(staff, {
    id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `${vertical.replace('/', '-')}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
  });
  await host.admin.admitVersion(staff, id).catch(() => undefined);
  await host.admin.bindScopeVersion(staff, t, s, id);
  return s;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-dependents-pinned-'));
  host = new SqliteScopeHost({ dir });
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  for (const slug of ['acme/todo', 'acme/notes', 'other/notes']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it("finds the dependents of a tenant-pinned master, which name it by its bare slug, and not another tenant's spelling", async () => {
  const todo = await install('acme/todo', { calls: ['notes'] });
  const notes = await install('acme/notes', { calls: ['todo'], people: { master: 'todo' } });
  // `other/todo` is another tenant's pinned app: never this tenant's master, whatever it is registered as here.
  await install('other/notes', { calls: ['other/todo'], people: { master: 'other/todo' } });
  const master = (await host.admin.getScopeRecord(staff, t, todo))!;
  expect(await dependentsOf(host.admin, staff, master)).toEqual([{ vertical: 'acme/notes', scopeId: notes }]);
});
