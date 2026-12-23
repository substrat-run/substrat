import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * An app that takes its people from another (K-63) has no owner seat of its own: its directory can
 * still read `unclaimed`, and its door refuses a claim link with a 409. The seat the control plane
 * relays says where its people come from, off the running version's `people` declaration, so the
 * dashboard shows that instead of a claim link that can only be refused, and whether the tenant
 * still owes a choice of master (`peopleChoice`).
 */
let dir: string;
let host: SqliteScopeHost;
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
let todo: ScopeId;
let notes: ScopeId;

const install = async (vertical: string, manifest: object): Promise<ScopeId> => {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await host.admin.activateScope(staff, t, s);
  const id = ulid();
  await host.admin.publishVersion(staff, {
    id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `${vertical}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
  });
  await host.admin.admitVersion(staff, id).catch(() => undefined);
  await host.admin.bindScopeVersion(staff, t, s, id);
  return s;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-owner-seat-dependent-'));
  host = new SqliteScopeHost({ dir });
  await host.admin.createTenant(staff, { id: t, slug: `seat-${t.toLowerCase()}`, name: 'Seat' });
  for (const slug of ['todo', 'notes']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
  todo = await install('todo', { calls: ['notes'] });
  notes = await install('notes', { calls: ['todo'], people: { master: 'todo' } });
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it("names the app a dependent's people come from on its seat, and nothing on the master's", async () => {
  const unclaimed = { state: 'unclaimed', owner: null, firstSignIn: { open: false, until: null }, claimLink: null };
  const door = { ownerSeat: async () => unclaimed } as unknown as VerticalClient;
  const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { todo: door, notes: door } });
  const seatOf = async (s: ScopeId) => {
    const res = await api.request(`/tenants/${t}/scopes/${s}/owner-seat`, { headers: { [DEV_ACTOR_HEADER]: staff } });
    expect(res.status, await res.clone().text()).toBe(200);
    return res.json();
  };

  // K-63: no binding records Notes' master yet, which an enforcing directory refuses its calls for.
  // With one Todo the platform may bind it without asking; with two, the tenant chooses.
  expect(await seatOf(notes)).toEqual({ ...unclaimed, peopleFrom: 'todo', peopleChoice: 'unbound' });
  expect(await seatOf(todo)).toEqual(unclaimed);
  await install('todo', { calls: ['notes'] });
  expect(await seatOf(notes)).toEqual({ ...unclaimed, peopleFrom: 'todo', peopleChoice: 'ambiguous' });
  await host.admin.setPeerBinding(staff, t, notes, 'todo', todo, undefined, { people: true });
  expect(await seatOf(notes)).toEqual({ ...unclaimed, peopleFrom: 'todo' });
});
