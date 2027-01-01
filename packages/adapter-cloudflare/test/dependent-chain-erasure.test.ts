/**
 * K-63 on the Durable Object host: an erasure at the master follows `people.master` to the end of the chain. An app that
 * takes its people from an app that takes them from the master holds the person under the same id, so its door is asked
 * and its own data erased after it, on a receipt line naming the app between (`via`). Two apps naming each other end the
 * walk where it began; a middle app that is down hides none behind it; an app further down whose door knows no one under
 * the id is not reported erased; and an archived or uninstalled middle app is passed through.
 */
import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId, type ScopeId, type SubjectShredReceipt, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, erasePersonAtScope, UNSAFE_devPlatformActorAuth, type VerticalClient } from '@substrat-run/control-plane-api';
import { erasureMod, heldVersion } from '@substrat-run/contract-tests';
import { retryOwedDependentErasures, UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

const staff = platformActorId.parse(ulid());
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(9));
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const suffix = ulid().toLowerCase().slice(-6);
const FAR = '9999-01-01T00:00:00.000Z';

let dir: CloudflareScopeHost;
/** The deployments' side: the same scope objects, reached as a vertical's script reaches them. */
let script: CloudflareScopeHost;
const versions = new Map<string, string>();
/** Every door ask, as `<scope>:<person>`. */
const asks: string[] = [];
/** Every redaction a deployment was asked for, by scope. */
const redacted: string[] = [];
/** Scopes whose deployment is down: neither its door nor its redaction answers. */
const down = new Set<string>();
/** Scopes whose door answers that it removed nothing. */
const knowsNoOne = new Set<string>();

const deployment = {
  // An app that keeps nobody's sign-in.
  signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
  erasePerson: async (input: { scopeId: string; principal: string }) => {
    asks.push(`${input.scopeId}:${input.principal}`);
    if (down.has(input.scopeId)) throw new ControlPlaneError(503, 'the deployment is down');
    return knowsNoOne.has(input.scopeId) ? { logins: 0, seats: 0 } : { logins: 1, seats: 1 };
  },
  redactSubject: async (s: ScopeId, subject: string) => {
    if (down.has(s)) throw new ControlPlaneError(503, 'the deployment is down');
    redacted.push(s);
    return script.redactSubjectLocal(s, subject);
  },
} as unknown as VerticalClient;

const app = (name: string) => `ch-${name}-${suffix}`;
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
const tenant = async (): Promise<TenantId> => {
  const t = tenantId.parse(ulid());
  await dir.admin.createTenant(staff, { id: t, slug: `ch-${t.toLowerCase()}`, name: 'Chain' });
  await dir.admin.grantEntitlement(staff, t, 'erasure');
  return t;
};
const install = async (t: TenantId, vertical: string): Promise<ScopeId> => {
  const s = scopeId.parse(ulid());
  await dir.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await dir.admin.activateScope(staff, t, s);
  await dir.admin.bindScopeVersion(staff, t, s, versions.get(vertical)!);
  return s;
};
const put = async (t: TenantId, s: ScopeId, who: string) => {
  const scope = await dir.getScope(principalId.parse(ulid()), t, s);
  await scope.invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
  await scope.invoke('erasure/emit', { subject: who, secret: `said about Pat in ${s}` });
};
const emailOf = async (t: TenantId, s: ScopeId, who: string) =>
  (await (await dir.getScope(principalId.parse(ulid()), t, s)).invoke<{ email: string | null }[]>('erasure/read', { sql: 'SELECT email FROM er_people WHERE id = ?', params: [who] }))[0]?.email;
const payloadKept = async (s: ScopeId) => JSON.stringify(await script.exportScopeLocal(s)).includes(`said about Pat in ${s}`);
const tombstoned = async (t: TenantId, s: ScopeId, who: string) => (await dir.admin.listShreddedSubjects(staff, t, s)).subjects.includes(who);

const api = () => createControlPlaneApi({
  host: dir,
  authenticate: UNSAFE_devPlatformActorAuth(),
  resolveVerticalRef: async () => deployment,
  resolveVerticalVersion: async () => deployment,
});
const shred = async (t: TenantId, at: ScopeId, who: string): Promise<SubjectShredReceipt> => {
  const res = await api().request(`/tenants/${t}/scopes/${at}/subjects/${who}/shred`, { method: 'POST', headers: auth });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as SubjectShredReceipt;
};
/** One scheduled run, as the worker makes it: the dependents' doors first, then the owed erasures. */
const pass = async () => {
  await retryOwedDependentErasures({
    admin: dir.admin, actor: staff, now: FAR,
    erase: erasePersonAtScope({ admin: dir.admin, actor: staff, deploymentOf: async () => deployment }),
  });
  await api().retryOwedErasures({ actor: staff, now: FAR });
};
const owedFor = async (who: string) => ({
  ownData: (await dir.admin.dueOwedErasures!(staff, FAR, 100)).filter((o) => o.subjectId === who).map((o) => o.scopeId).sort(),
  doors: (await dir.admin.dueDependentErasures!(staff, FAR, 100)).filter((o) => o.subjectId === who).map((o) => o.scopeId).sort(),
});
const asksOf = (who: string) => asks.filter((a) => a.endsWith(`:${who}`)).map((a) => a.split(':')[0]);

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  dir = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox, checker: UNSAFE_allowAllChecker });
  dir.registerModule(erasureMod);
  script = new CloudflareScopeHost({ scope: env.SCOPE });
  // A <- B <- C, and a loop: X takes its people from Y, Y from X.
  await publish(app('a'));
  await publish(app('b'), { master: app('a') });
  await publish(app('c'), { master: app('b') });
  await publish(app('x'), { master: app('y') });
  await publish(app('y'), { master: app('x') });
});

it("erases the person's own data in every app of a three-app chain, each line naming the app between", async () => {
  const t = await tenant();
  const a = await install(t, app('a'));
  const b = await install(t, app('b'));
  const c = await install(t, app('c'));
  const who = dataSubjectId.parse(ulid());
  await put(t, b, who);
  await put(t, c, who);

  const receipt = await shred(t, a, who);
  expect(receipt.dependents).toEqual([
    expect.objectContaining({ scopeId: b, outcome: 'erased', ownData: expect.objectContaining({ outcome: 'erased', eventsRedacted: 1, rowsErased: 1 }) }),
    expect.objectContaining({ scopeId: c, via: app('b'), outcome: 'erased', ownData: expect.objectContaining({ outcome: 'erased', eventsRedacted: 1, rowsErased: 1 }) }),
  ]);
  expect(receipt.dependents[0]).not.toHaveProperty('via');
  expect(asksOf(who)).toEqual([b, c]);
  for (const s of [b, c]) {
    expect(await emailOf(t, s, who)).toBeNull();
    expect(await payloadKept(s)).toBe(false);
    expect(await tombstoned(t, s, who)).toBe(true);
  }
  expect(await owedFor(who)).toEqual({ ownData: [], doors: [] });
  // A repeat run changes nothing: no door asked again, the last app's store as the erasure left it.
  const after = JSON.stringify(await script.exportScopeLocal(c));
  await pass();
  expect(asksOf(who)).toEqual([b, c]);
  expect(JSON.stringify(await script.exportScopeLocal(c))).toBe(after);
}, 30_000);

it('ends the walk where it began when two apps name each other, inline and in the pass', async () => {
  const t = await tenant();
  const x = await install(t, app('x'));
  const y = await install(t, app('y'));
  const who = dataSubjectId.parse(ulid());
  await put(t, y, who);
  down.add(y);
  try {
    const receipt = await shred(t, x, who);
    expect(receipt.dependents.map((d) => d.scopeId)).toEqual([y]);
    expect(await owedFor(who)).toEqual({ ownData: [y], doors: [y] });
  } finally {
    down.delete(y);
  }
  // Y is erased from the pass, and walking from Y finds X erased already: nothing is held for X, and further runs ask nothing.
  await pass();
  expect(await emailOf(t, y, who)).toBeNull();
  expect(await owedFor(who)).toEqual({ ownData: [], doors: [] });
  await pass();
  await pass();
  expect(asksOf(who)).toEqual([y, y]);
  expect(redacted.filter((s) => s === x)).toHaveLength(1);
}, 30_000);

it('lists the apps behind a middle app that is down as reached, and finishes the middle one when it is back', async () => {
  const t = await tenant();
  const a = await install(t, app('a'));
  const b = await install(t, app('b'));
  const c = await install(t, app('c'));
  const who = dataSubjectId.parse(ulid());
  await put(t, b, who);
  await put(t, c, who);
  down.add(b);
  try {
    const receipt = await shred(t, a, who);
    expect(receipt.dependents).toEqual([
      expect.objectContaining({ scopeId: b, outcome: 'outstanding', ownData: expect.objectContaining({ outcome: 'owed', kind: 'door-down' }) }),
      expect.objectContaining({ scopeId: c, via: app('b'), outcome: 'erased', ownData: expect.objectContaining({ outcome: 'erased', rowsErased: 1 }) }),
    ]);
    expect(await emailOf(t, c, who)).toBeNull();
    expect(await emailOf(t, b, who)).toBe('p@example.test');
    expect(await owedFor(who)).toEqual({ ownData: [b], doors: [b] });
    await pass();
    expect(await owedFor(who)).toEqual({ ownData: [b], doors: [b] });
  } finally {
    down.delete(b);
  }
  await pass();
  expect(await emailOf(t, b, who)).toBeNull();
  expect(await payloadKept(b)).toBe(false);
  expect(await owedFor(who)).toEqual({ ownData: [], doors: [] });
  // C was asked once in all: the pass found it erased and did not walk into it again.
  expect(asksOf(who).filter((s) => s === c)).toHaveLength(1);
}, 30_000);

it('does not say erased for an app further down whose door knows no one under the id', async () => {
  const t = await tenant();
  const a = await install(t, app('a'));
  const b = await install(t, app('b'));
  const c = await install(t, app('c'));
  const who = dataSubjectId.parse(ulid());
  await put(t, b, who);
  // C let the person in under the id B gave them, which is not the master's: nothing of theirs is under this id.
  await put(t, c, ulid());
  knowsNoOne.add(c);
  try {
    const receipt = await shred(t, a, who);
    expect(receipt.dependents.find((d) => d.scopeId === c)).toMatchObject({
      via: app('b'),
      ownData: { outcome: 'not-found', reason: expect.stringContaining(`takes its people from '${app('b')}', which may know the person by an id of its own`) },
    });
    expect(receipt.dependents.find((d) => d.scopeId === b)).toMatchObject({ ownData: { outcome: 'erased' } });
    expect(await owedFor(who)).toEqual({ ownData: [], doors: [] });
    // The status says the same, and never calls the erasure done while a line is unconfirmed, though nothing is owed.
    const status = await (await api().request(`/tenants/${t}/scopes/${a}/subjects/${who}/shred`, { headers: auth })).json() as { state: string; receipt: SubjectShredReceipt; stillOwed: unknown };
    expect(status.receipt.dependents.find((d) => d.scopeId === c)).toMatchObject({ via: app('b'), ownData: { outcome: 'not-found' } });
    expect(status).toMatchObject({ state: 'done-here', stillOwed: { forks: [], dependents: [], unconfirmed: [c] } });
  } finally {
    knowsNoOne.delete(c);
  }
}, 30_000);

// Two tenants of three scopes each, and a reap: about 2.7 s in workerd, over the 2 s budget, which one world per case would only double.
it('walks through an archived middle app, erasing it, and through an uninstalled one, which holds nothing', async () => {
  const archived = await tenant();
  const a1 = await install(archived, app('a'));
  const b1 = await install(archived, app('b'));
  const c1 = await install(archived, app('c'));
  const uninstalled = await tenant();
  const a2 = await install(uninstalled, app('a'));
  const b2 = await install(uninstalled, app('b'));
  const c2 = await install(uninstalled, app('c'));
  const who = dataSubjectId.parse(ulid());
  for (const [t, s] of [[archived, b1], [archived, c1], [uninstalled, c2]] as const) await put(t, s, who);
  await dir.admin.archiveScope(staff, archived, b1);
  await dir.admin.archiveScope(staff, uninstalled, b2);
  await dir.admin.reapScope(staff, uninstalled, b2, { force: true });

  const one = await shred(archived, a1, who);
  expect(one.dependents.map((d) => [d.scopeId, d.via ?? null, d.ownData?.outcome])).toEqual([[b1, null, 'erased'], [c1, app('b'), 'erased']]);
  expect(await emailOf(archived, c1, who)).toBeNull();

  const two = await shred(uninstalled, a2, who);
  expect(two.dependents.map((d) => [d.scopeId, d.via ?? null, d.ownData?.outcome])).toEqual([[c2, app('b'), 'erased']]);
  expect(await emailOf(uninstalled, c2, who)).toBeNull();
}, 30_000);
