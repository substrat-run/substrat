/**
 * K-63 on the Durable Object host: an erasure at the master erases the person's own data in each dependent app of the
 * same tenant, after its people door, through the control plane's route over a real directory and real scope objects.
 * The person is the same id at the master and at the dependent (K-63), and that id reaches nothing else: a neighbour
 * app of the tenant that takes no people from the master, and an install of the same dependent app in another tenant,
 * both holding a row under that id, are left as they were.
 */
import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId, type ScopeId, type SubjectShredReceipt, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '@substrat-run/control-plane-api';
import { erasureMod, heldVersion } from '@substrat-run/contract-tests';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

const staff = platformActorId.parse(ulid());
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(9));
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const suffix = ulid().toLowerCase().slice(-6);
const MASTER = `om-todo-${suffix}`;
const DEPENDENT = `om-notes-${suffix}`;
const NEIGHBOUR = `om-crm-${suffix}`;

let dir: CloudflareScopeHost;
/** The deployments' side: the same scope objects, reached as a vertical's script reaches them. */
let script: CloudflareScopeHost;
const doors: string[] = [];
const versions = new Map<string, string>();

const publish = async (vertical: string, people?: { master: string }) => {
  const id = ulid();
  await dir.admin.registerVertical(staff, { slug: vertical, name: vertical, source: 'cli' });
  await dir.admin.publishVersion(staff, await heldVersion({
    id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `${vertical}-${id.toLowerCase()}`,
    manifestJson: JSON.stringify({
      version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      digests: { manifest: 'm', permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
      ...(people ? { calls: [people.master], people } : {}),
    }),
  }));
  await dir.admin.admitVersion(staff, id).catch(() => undefined);
  versions.set(vertical, id);
};
const install = async (t: TenantId, vertical: string): Promise<ScopeId> => {
  const s = scopeId.parse(ulid());
  await dir.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await dir.admin.activateScope(staff, t, s);
  await dir.admin.bindScopeVersion(staff, t, s, versions.get(vertical)!);
  return s;
};
const tenant = async (): Promise<TenantId> => {
  const t = tenantId.parse(ulid());
  await dir.admin.createTenant(staff, { id: t, slug: `own-${t.toLowerCase()}`, name: 'Own' });
  await dir.admin.grantEntitlement(staff, t, 'erasure');
  return t;
};
const put = async (t: TenantId, s: ScopeId, who: string) => {
  const scope = await dir.getScope(principalId.parse(ulid()), t, s);
  await scope.invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
  await scope.invoke('erasure/emit', { subject: who, secret: `said about Pat in ${s}` });
};
const emailOf = async (t: TenantId, s: ScopeId, who: string) =>
  (await (await dir.getScope(principalId.parse(ulid()), t, s)).invoke<{ email: string | null }[]>('erasure/read', { sql: 'SELECT email FROM er_people WHERE id = ?', params: [who] }))[0]?.email;
const payloadKept = async (s: ScopeId) => JSON.stringify(await script.exportScopeLocal(s)).includes(`said about Pat in ${s}`);

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  dir = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox, checker: UNSAFE_allowAllChecker });
  dir.registerModule(erasureMod);
  script = new CloudflareScopeHost({ scope: env.SCOPE });
  await publish(MASTER);
  await publish(DEPENDENT, { master: MASTER });
  await publish(NEIGHBOUR);
});

it("erases the person's own data in the tenant's dependent app, after its door, and nowhere else", async () => {
  const t = await tenant();
  const other = await tenant();
  const master = await install(t, MASTER);
  const dependent = await install(t, DEPENDENT);
  const neighbour = await install(t, NEIGHBOUR);
  const elsewhere = await install(other, DEPENDENT);
  await install(other, MASTER);
  const who = dataSubjectId.parse(ulid());
  for (const [tt, s] of [[t, dependent], [t, neighbour], [other, elsewhere]] as const) await put(tt, s, who);

  const deployment = {
    // An app that keeps nobody's sign-in.
    signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
    erasePerson: async (input: { scopeId: string }) => {
      doors.push(input.scopeId);
      return { logins: 1, seats: 1 };
    },
    redactSubject: async (s: ScopeId, subject: string) => {
      // The door has answered before the dependent's own data is reached.
      if (s === dependent) expect(doors).toContain(dependent);
      return script.redactSubjectLocal(s, subject);
    },
  } as unknown as VerticalClient;
  const api = createControlPlaneApi({
    host: dir,
    authenticate: UNSAFE_devPlatformActorAuth(),
    resolveVerticalRef: async () => deployment,
    resolveVerticalVersion: async () => deployment,
  });

  const res = await api.request(`/tenants/${t}/scopes/${master}/subjects/${who}/shred`, { method: 'POST', headers: auth });
  expect(res.status, await res.clone().text()).toBe(200);
  const receipt = (await res.json()) as SubjectShredReceipt;
  expect(receipt.dependents).toEqual([
    expect.objectContaining({ scopeId: dependent, outcome: 'erased', ownData: expect.objectContaining({ outcome: 'erased', eventsRedacted: 1, rowsErased: 1 }) }),
  ]);
  expect(doors).toEqual([dependent]);
  // The dependent's own row and payload are gone; the neighbour's and the other tenant's are as they were.
  expect(await emailOf(t, dependent, who)).toBeNull();
  expect(await payloadKept(dependent)).toBe(false);
  expect(await emailOf(t, neighbour, who)).toBe('p@example.test');
  expect(await payloadKept(neighbour)).toBe(true);
  expect(await emailOf(other, elsewhere, who)).toBe('p@example.test');
  expect(await payloadKept(elsewhere)).toBe(true);
  // The dependent's key for the person is a tombstone, so a later restore erases them again.
  expect((await dir.admin.listShreddedSubjects(staff, t, dependent)).subjects).toContain(who);
  expect((await dir.admin.listShreddedSubjects(staff, t, neighbour)).subjects).not.toContain(who);
  // Nothing is left owed for the person: the dependent's own-data row and its door row are settled.
  const owedFor = async () => (await dir.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === who);
  expect(await owedFor()).toEqual([]);
  expect((await dir.admin.dueDependentErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === who)).toEqual([]);
  // A repeat pass changes nothing: no door asked again, the dependent's store as the erasure left it.
  const after = JSON.stringify(await script.exportScopeLocal(dependent));
  await api.retryOwedErasures({ actor: staff, now: '9999-01-01T00:00:00.000Z' });
  expect(doors).toEqual([dependent]);
  expect(JSON.stringify(await script.exportScopeLocal(dependent))).toBe(after);
  expect(await owedFor()).toEqual([]);
}, 30_000);
