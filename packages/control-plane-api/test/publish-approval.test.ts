import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type MoveSealCall } from '@substrat-run/kernel';
import {
  platformActorId, principalId, scopeId, tenantId, PLATFORM_IDENTITY_PROVIDER,
  type PrincipalId, type ProjectRepositoryStatus, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi, createR2BackupStore, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, teamsNamed, tenantTokenAuth,
  UNSAFE_devPlatformActorAuth, type BuilderIdentity, type ControlPlaneApiOptions, type PublishPerson, type VerticalClient,
} from '../src/index.js';
import { publishNeeds, type PublishSide } from '../src/publish-approval.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldVersion } from './held-manifest.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * Who publishes a version of an app made in the builder: an owner or admin of the team, for its first
 * version and for one that changes its permissions or data. The dashboard and the builder are fakes that
 * record what they were asked; the directory and the routes are the real ones.
 */
const SECRET = 'publish-approval-secret';
const PROJECT = 'project-1';
const made = (madeInBuilder?: boolean): ProjectRepositoryStatus => ({ state: 'artifacts', projectId: PROJECT, branch: 'main', ...(madeInBuilder === undefined ? {} : { madeInBuilder }) });
const github: ProjectRepositoryStatus = { state: 'github', projectId: PROJECT, owner: 'acme', repo: 'app', branch: 'main', directory: '.' };

type As = 'admin' | 'member' | 'staff-as-admin' | 'dashboard' | 'cli-admin' | 'cli-member' | 'push-token' | 'staff' | 'service';
interface Version { label?: string; permission?: string; migration?: string; project?: string | null; manifest?: object }

describe('who publishes a version of an app made in the builder', () => {
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const adminPerson = principalId.parse(ulid());
  const memberPerson = principalId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let team: TenantId;
  let slug: string;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** The owners and admins of the team, as the dashboard would answer now. */
  let admins: Set<string>;
  let repository: ProjectRepositoryStatus;
  const mayApprove = vi.fn<(team: string, person: PublishPerson) => Promise<unknown>>();
  const askBuilder = vi.fn<(team: string, slug: string) => Promise<{ outcome: 'unchanged'; status: ProjectRepositoryStatus }>>();
  const scripts = new Map<string, Map<string, unknown[]>>();
  const at = (ref: string) => scripts.get(ref) ?? (scripts.set(ref, new Map()), scripts.get(ref)!);
  /** Runs as an install's data is copied. */
  let onCopy: () => void;
  const clientFor = (ref: string) => {
    const read = (s: string) => { onCopy(); return at(ref).get(s) ?? []; };
    if (!holds) return marked(ref, { ...older(ref, read) } as unknown as VerticalClient);
    const marker = (s: string) => ({ loadStamp: stamps.get(`${ref} ${s}`) ?? null, revision: JSON.stringify(at(ref).get(s) ?? []), awaits: null });
    return {
      ...older(ref, read),
      exportScopeStamped: async (s: string) => ({ tables: read(s), ...marker(s) }),
      listScopeTables: async () => [],
      loadMarker: async (s: string) => marker(s),
      moveSeal: async (s: string, call: MoveSealCall) => {
        const now = marker(s);
        if ((call.act === 'hold' || call.act === 'seal') && call.expect.loadStamp !== now.loadStamp) return { refused: 'changed' };
        if (call.act === 'seal' && call.expect.revision !== now.revision) return { refused: 'changed' };
        order.push(call.act);
        return { done: true };
      },
      restoreScope: async (_t: string, s: string, tables: unknown[], opts?: { loadStamp?: string }) => {
        at(ref).set(s, tables);
        stamps.set(`${ref} ${s}`, opts?.loadStamp ?? null);
        return { tables: tables.length };
      },
    } as unknown as VerticalClient;
  };
  /** Whether the scripts can be held still by a move, what each load left there, and the order a move took its last steps in. */
  let holds: boolean;
  const stamps = new Map<string, string | null>();
  const order: string[] = [];
  const older = (ref: string, read: (s: string) => unknown[]) => {
    return {
      exportScope: async (s: string) => read(s),
      exportScopeStamped: async (s: string) => ({ tables: read(s), loadStamp: null, revision: null }),
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
      readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
      restoreScope: async (_t: string, s: string, tables: unknown[]) => { at(ref).set(s, tables); return { tables: tables.length }; },
    };
  };

  const start = (over: Partial<ControlPlaneApiOptions> = {}) => createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    humanStaffActor: async (req) => (req.headers.get('x-human') ? staff : null),
    authenticateBuilder: async (req) => {
      const raw = req.headers.get('x-builder');
      if (!raw) return null;
      const { login } = JSON.parse(raw) as { login?: string };
      // As the real reader answers: the login on every route, the `person` on the install routes alone.
      return {
        actor: staff, tenantId: team, tenantSlug: 'acme',
        ...(login ? { signedInAs: { id: login }, ...(new URL(req.url).pathname.includes('/installs') ? { person: { id: login } } : {}) } : {}),
      } satisfies BuilderIdentity;
    },
    authenticateTenantService: tenantTokenAuth(SECRET, service),
    tenantTokenSecret: SECRET,
    appManagement: { allowed: async () => true, mayApprove },
    sourceBuilds: { repository: askBuilder } as never,
    publishApprovalTeams: team,
    publishApprovalTimeoutMs: 40,
    deployVertical: async (ref) => void at(ref),
    fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
    resolveVerticalRef: async (ref) => clientFor(ref),
    resolveVerticalVersion: async (s, v) => clientFor(`${s.replace('/', '-')}-${v.toLowerCase()}`),
    scopeBackups: createR2BackupStore(fakeBucket().bucket),
    ...over,
  });

  const headersFor = async (as: As): Promise<Record<string, string>> => {
    const token = async (principal?: PrincipalId, impersonated = false) => ({
      [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, {
        tenantId: team, ...(principal ? { principal } : {}),
        ...(impersonated ? { impersonation: { session: ulid(), by: staff } as never } : {}),
      }),
    });
    const cli = (login?: string) => ({ 'x-builder': JSON.stringify({ login }) });
    switch (as) {
      case 'admin': return token(adminPerson);
      case 'member': return token(memberPerson);
      case 'staff-as-admin': return token(adminPerson, true);
      case 'dashboard': return token();
      case 'cli-admin': return cli('sub-admin');
      case 'cli-member': return cli('sub-member');
      case 'push-token': return cli();
      case 'staff': return { [DEV_ACTOR_HEADER]: staff, 'x-human': '1' };
      case 'service': return { [DEV_ACTOR_HEADER]: service };
    }
  };
  const post = async (as: As, path: string, body: object) =>
    app.request(path, { method: 'POST', headers: { ...(await headersFor(as)), 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const publish = async (v: Version = {}, of = slug): Promise<string> => {
    const id = ulid();
    const version = v.label ?? `1.0.${id.toLowerCase()}`;
    const project = v.project === undefined ? PROJECT : v.project;
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: of, version, manifestDigest: `m-${id}`, permissionDigest: v.permission ?? 'p', migrationDigest: v.migration ?? 'g',
      deploymentRef: `${of.replace('/', '-')}-${id.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: ['ScopeDO'], calls: [],
        digests: { manifest: `m-${id}`, permission: v.permission ?? 'p', migration: v.migration ?? 'g' },
        ...(project ? { build: { id: 'b', projectId: project, revision: 'a'.repeat(40), toolchain: 't' } } : {}),
        ...v.manifest,
      }),
    }));
    await host.admin.admitVersion(staff, id);
    return id;
  };
  const prodOf = async (of = slug) => (await host.admin.listChannels(staff, of)).find((c) => c.channel === 'prod')?.versionId ?? null;
  /** The acknowledgement a person gives, bound to the review it answers. */
  const acked = async (versionId: string) => {
    const base = await prodOf();
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: await headersFor('staff') });
    return { migrationChange: true, permissionChange: true, review: ((await res.json()) as { review: object }).review };
  };
  const promote = async (as: As, versionId: string, acknowledge?: object) =>
    post(as, `/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId, ...(acknowledge ? { acknowledge } : {}) });
  const approvals = async (action = 'promoteVersion') =>
    (await host.admin.auditLog(staff, {})).filter((e) => e.action === action).flatMap((e) => ((e.after as { approval?: object }).approval ? [e.after as { versionId: string; approval: object }] : []));
  const refusalOf = async (res: Response) => ({ status: res.status, ...(await res.json() as { reason?: string; needed?: string[]; detail?: string }) });
  /** Prod at a first version, put there by the host itself. */
  const live = async (v: Version = {}): Promise<string> => {
    const id = await publish(v);
    await host.admin.promoteVersion(staff, slug, 'prod', id);
    await host.admin.setVerticalServing(staff, slug, { ref: `serving-${slug.replace('/', '-')}`, versionId: id, doClasses: ['ScopeDO'], migrationTag: 't' });
    return id;
  };
  /** Prod at a version that stored no manifest. */
  const liveUnread = async (): Promise<string> => {
    const id = ulid();
    const { manifestJson: _none, ...bare } = await heldVersion({
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `acme-todo-${id.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'] }),
    });
    await host.admin.publishVersion(staff, bare);
    await host.admin.admitVersion(staff, id);
    await host.admin.promoteVersion(staff, slug, 'prod', id);
    return id;
  };
  const install = async (versionId: string, of = slug): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: team, scopeId: s, vertical: of });
    await host.admin.activateScope(staff, team, s);
    await host.admin.bindScopeVersion(staff, team, s, versionId);
    const ref = of.replace('/', '-');
    for (const script of [`serving-${ref}`, `${ref}-${versionId.toLowerCase()}`]) at(script).set(s, [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [['kept']] }]);
    return s;
  };
  const boundTo = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, team, s))!.verticalVersionId;
  const nobodyAsked = () => expect([mayApprove.mock.calls, askBuilder.mock.calls]).toEqual([[], []]);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-publish-approval-'));
    host = new SqliteScopeHost({ dir });
    team = tenantId.parse(ulid());
    slug = 'acme/todo';
    admins = new Set([adminPerson, 'sub-admin']);
    repository = made(true);
    onCopy = () => {};
    holds = false;
    order.length = 0;
    scripts.clear();
    mayApprove.mockReset().mockImplementation(async (_team, person) => {
      const who = 'subject' in person ? person.subject : person.principal;
      return admins.has(who) ? { allowed: true, principal: 'subject' in person ? adminPerson : who } : { allowed: false };
    });
    askBuilder.mockReset().mockImplementation(async () => ({ outcome: 'unchanged', status: repository }));
    await host.admin.createTenant(staff, { id: team, slug: 'acme', name: 'Acme' });
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-member', principal: memberPerson, tenantId: team });
    await host.admin.registerVertical(staff, { slug, name: 'Todo', source: 'cli', ownerTenant: team } as never);
    app = start();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('a promote', () => {
    it('that changes nothing it compares goes out for a member, and asks nobody', async () => {
      await live();
      const next = await publish();
      expect((await promote('member', next)).status).toBe(200);
      expect(await prodOf()).toBe(next);
      nobodyAsked();
      expect(await approvals()).toEqual([]);
    });

    it.each<[string, Version, string[]]>([
      ['permissions', { permission: 'p2' }, ['permissions']],
      ['data', { migration: 'g2' }, ['data']],
      ['what an install gives its owner', { manifest: { ownerGrants: ['todo:edit'] } }, ['permissions']],
      ['what a module gives an owner', { manifest: { modules: [{ id: 'todo', permissions: [], ownerGrants: ['todo:edit'] }] } }, ['permissions']],
      ['a store of the team’s', { manifest: { tenantStores: [{ binding: 'DB', kind: 'relational' }] } }, ['data']],
      ['a database it binds itself', { manifest: { bindings: [{ type: 'd1', name: 'AUTH_DB', id: 'db-2' }] } }, ['data']],
      ['what a schedule runs with', { manifest: { schedules: [{ moduleId: 'todo', operation: 'todo/tidy', cadence: { everyMinutes: 60 }, permissions: ['todo:delete-all'] }] } }, ['permissions']],
      ['the project it was built from', { project: 'project-0' }, ['source']],
      ['both', { permission: 'p2', migration: 'g2' }, ['permissions', 'data']],
    ])('that changes %s needs an owner or admin', async (_what, change, needed) => {
      const before = await live();
      const next = await publish(change);
      const ack = await acked(next);
      expect(await refusalOf(await promote('member', next, ack))).toMatchObject({ status: 403, reason: 'publish_approval_needed', needed });
      expect([await prodOf(), await approvals()]).toEqual([before, []]);
      askBuilder.mockClear();
      expect((await promote('admin', next, ack)).status).toBe(200);
      expect(await approvals()).toMatchObject([{ versionId: next, approval: { needed, by: { principal: adminPerson }, team } }]);
      expect(await prodOf()).toBe(next);
      // An owner or admin passes without the builder being asked anything.
      expect(askBuilder).not.toHaveBeenCalled();
    });

    it('of a first version needs one, and one person alone in a team approves it themself', async () => {
      const first = await publish();
      expect(await refusalOf(await promote('cli-member', first))).toMatchObject({ status: 403, needed: ['first'] });
      expect(await prodOf()).toBeNull();
      expect((await promote('cli-admin', first)).status).toBe(200);
      expect(await approvals()).toMatchObject([{ versionId: first, approval: { needed: ['first'], by: { principal: adminPerson }, team } }]);
    });

    it('back to an older version is compared the same way', async () => {
      const v1 = await live();
      const v2 = await publish({ migration: 'g2' });
      expect((await promote('admin', v2, await acked(v2))).status).toBe(200);
      expect(await refusalOf(await promote('member', v1, await acked(v1)))).toMatchObject({ status: 403, needed: ['data'] });
      expect(await prodOf()).toBe(v2);
      const v3 = await publish({ migration: 'g2' });
      expect((await promote('member', v3)).status).toBe(200);
      expect((await promote('member', v2)).status).toBe(200);
    });

    it('is compared with what is served too, which a failed serve leaves behind prod', async () => {
      const served = await live();
      const named = await publish({ permission: 'p2' });
      await host.admin.promoteVersion(staff, slug, 'prod', named, await acked(named) as never);
      expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(served);
      expect(await refusalOf(await promote('member', await publish({ permission: 'p2' })))).toMatchObject({ status: 403, needed: ['permissions'] });
    });

    it('into an earlier major is compared with what that major runs, not with prod', async () => {
      await host.admin.setVerticalListed(staff, slug, true);
      const one = await live({ label: '1.0.0' });
      const two = await publish({ label: '2.0.0', permission: 'p2' });
      await host.admin.promoteVersion(staff, slug, 'prod', two, await acked(two) as never, { servesMajors: true });
      await host.admin.setVerticalServing(staff, slug, {
        ref: 'serving-acme-todo-2', versionId: two, doClasses: ['ScopeDO'], migrationTag: 't',
      }, await host.admin.verticalServing(staff, slug), { supersede: { major: 1, supersededAt: '2026-12-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' } } as never);
      // Listed only to have a second major: a listed app's version also needs a digest of its bytes.
      await host.admin.setVerticalListed(staff, slug, false);
      const into = (as: As, versionId: string) =>
        post(as, `/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId, earlierMajor: 1 });
      const runs = async () => (await host.admin.listVerticals(staff)).find((v) => v.slug === slug)?.earlierMajors?.map((m) => m.versionId);
      const changes = await publish({ label: '1.1.0', permission: 'p2' });
      expect(await refusalOf(await into('member', changes))).toMatchObject({ status: 403, needed: ['permissions'] });
      expect(await runs()).toEqual([one]);
      const same = await publish({ label: '1.0.1' });
      const out = await into('member', same);
      expect(out.status, await out.clone().text()).toBe(200);
      expect(await runs()).toEqual([same]);
    });

    it('over a version that stored no manifest cannot be compared, and needs one', async () => {
      const id = await liveUnread();
      expect(await refusalOf(await promote('member', await publish()))).toMatchObject({ status: 403, needed: ['data', 'unknown'] });
      expect(await prodOf()).toBe(id);
    });

    it.each<As>(['staff-as-admin', 'dashboard', 'push-token', 'service'])('by %s has no person behind it, and is refused without asking who may', async (as) => {
      const before = await live();
      const next = await publish({ migration: 'g2' });
      expect(await refusalOf(await promote(as, next, await acked(next)))).toMatchObject({ status: 403, reason: 'publish_approval_needed' });
      expect(mayApprove).not.toHaveBeenCalled();
      expect(await prodOf()).toBe(before);
    });

    it('by a person of the staff goes out, and the row names them', async () => {
      await live();
      const next = await publish({ migration: 'g2' });
      expect((await promote('staff', next, await acked(next))).status).toBe(200);
      expect(await approvals()).toMatchObject([{ versionId: next, approval: { needed: ['data'], by: { staff }, team } }]);
      nobodyAsked();
    });

    it('asks again on every call: a member made admin may, and one who no longer is may not', async () => {
      await live();
      const v2 = await publish({ migration: 'g2' });
      expect((await promote('member', v2, await acked(v2))).status).toBe(403);
      admins.add(memberPerson);
      expect((await promote('member', v2, await acked(v2))).status).toBe(200);
      admins.delete(memberPerson);
      const v3 = await publish({ migration: 'g3' });
      expect((await promote('member', v3, await acked(v3))).status).toBe(403);
      expect(await prodOf()).toBe(v2);
    });

    it('asks again after the safety copies, so an admin who stops being one meanwhile publishes nothing', async () => {
      const before = await live();
      const s = await install(before);
      await host.admin.setScopeServingRef(staff, team, s, `serving-${slug.replace('/', '-')}`);
      const next = await publish({ migration: 'g2' });
      onCopy = () => admins.delete(adminPerson);
      expect(await refusalOf(await promote('admin', next, await acked(next)))).toMatchObject({ status: 403, needed: ['data'] });
      expect(mayApprove).toHaveBeenCalledTimes(2);
      expect(await prodOf()).toBe(before);
    });

    it('that another one overtook while it was judged is stale, and only the first is published', async () => {
      await live();
      const [a, b] = [await publish({ migration: 'g2' }), await publish({ migration: 'g2' })];
      const [ackA, ackB] = [await acked(a), await acked(b)];
      // Both are judged before either moves the channel.
      let waiting: () => void = () => {};
      const bothAsked = new Promise<void>((resolve) => { waiting = resolve; });
      let asked = 0;
      mayApprove.mockImplementation(async () => { if (++asked === 2) waiting(); await bothAsked; return { allowed: true, principal: adminPerson }; });
      app = start({ publishApprovalTimeoutMs: 5000 });
      const answers = await Promise.all([promote('admin', a, ackA), promote('admin', b, ackB)]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 412]);
      expect(await approvals()).toHaveLength(1);
      expect(await prodOf()).toBe(answers[0]!.status === 200 ? a : b);
    });

    it('that a code-only release overtook is stale, though nobody had to approve it', async () => {
      await live();
      const [codeOnly, adminOne] = [await publish(), await publish({ migration: 'g2' })];
      const ack = await acked(adminOne);
      // The other release lands after this one was judged and before it moves the channel.
      const real = host.admin.promoteVersion.bind(host.admin);
      vi.spyOn(host.admin, 'promoteVersion').mockImplementationOnce(async (...args) => {
        await real(staff, slug, 'prod', adminOne, ack as never);
        return real(...args);
      });
      expect(await refusalOf(await promote('service', codeOnly))).toMatchObject({ status: 412, reason: 'promote_review_stale' });
      expect(await prodOf()).toBe(adminOne);
    });
  });

  describe('a question that gets no answer publishes nothing', () => {
    it.each<[string, () => void]>([
      ['the dashboard fails', () => void mayApprove.mockRejectedValue(new Error('unreachable'))],
      ['the dashboard does not answer in time', () => void mayApprove.mockImplementation(() => new Promise(() => {}))],
      ['the dashboard answers something else', () => void mayApprove.mockResolvedValue(true)],
      ['the dashboard names no principal', () => void mayApprove.mockResolvedValue({ allowed: true })],
      ['the dashboard is not bound', () => { app = start({ appManagement: undefined }); }],
      ['the dashboard is older than the question', () => { app = start({ appManagement: { allowed: async () => true } }); }],
    ])('when %s', async (_why, breakIt) => {
      const before = await live();
      const next = await publish({ migration: 'g2' });
      const ack = await acked(next);
      breakIt();
      expect(await refusalOf(await promote('admin', next, ack))).toMatchObject({ status: 503, reason: 'publish_approval_unanswered' });
      expect(await prodOf()).toBe(before);
    });

    it.each<[string, () => void]>([
      ['the builder fails', () => void askBuilder.mockRejectedValue(new Error('unreachable'))],
      ['the builder does not answer in time', () => void askBuilder.mockImplementation(() => new Promise(() => {}))],
      ['the builder does not say where it was made', () => { repository = made(); }],
      ['the builder is not configured', () => { app = start({ sourceBuilds: undefined }); }],
    ])('when %s, to a member; an admin still publishes and still goes back', async (_why, breakIt) => {
      const v1 = await live();
      const v2 = await publish({ migration: 'g2' });
      breakIt();
      expect(await refusalOf(await promote('member', v2, await acked(v2)))).toMatchObject({ status: 503, reason: 'publish_approval_unanswered' });
      expect(await prodOf()).toBe(v1);
      expect((await promote('admin', v2, await acked(v2))).status).toBe(200);
      expect((await promote('admin', v1, await acked(v1))).status).toBe(200);
    });
  });

  describe('which apps it is about', () => {
    it.each<[string, ProjectRepositoryStatus, Version, number]>([
      ['a hosted project nobody worked on in the builder', made(false), {}, 200],
      ['the team’s own repository', github, {}, 200],
      ['no project, and none it was built from', { state: 'none' }, { project: null }, 200],
      ['a project that was removed', { state: 'none' }, {}, 403],
      ['no project, after one worked on in the builder', { state: 'none', madeInBuilder: true }, { project: null }, 403],
      ['the team’s own repository, after one worked on in the builder', { ...github, madeInBuilder: true }, {}, 403],
      ['the team’s own repository, after another project', github, { project: 'project-0' }, 403],
    ])('%s: a member is answered %s', async (_what, status, version, expected) => {
      await live(version);
      repository = status;
      const next = await publish({ ...version, migration: 'g2' });
      expect((await promote('member', next, await acked(next))).status).toBe(expected);
      expect(await prodOf()).toBe(expected === 200 ? next : await prodOf());
      expect(askBuilder).toHaveBeenCalledWith(team, slug, undefined, { madeInBuilder: true });
    });

    it('an app of the team’s own repository is published with no answer about the person', async () => {
      await live();
      repository = github;
      mayApprove.mockRejectedValue(new Error('unreachable'));
      const next = await publish({ migration: 'g2' });
      expect((await promote('member', next, await acked(next))).status).toBe(200);
    });

    it('an app with no project and a version that cannot be read is not known to be made elsewhere', async () => {
      const before = await liveUnread();
      repository = { state: 'none' };
      const next = await publish({ project: null });
      expect(await refusalOf(await promote('member', next))).toMatchObject({ status: 503, needed: ['data', 'unknown'] });
      expect(await prodOf()).toBe(before);
    });

    it('nobody but staff says an app is built for one scope: the platform records that from a person’s own sign-in', async () => {
      const place = await install(await live());
      const register = (as: As, name: string, over: object = { builtForScope: place }) =>
        post(as, '/verticals', { slug: name, name: 'Side', source: 'cli', ownerTenant: team, ...over });
      const slugs = async () => (await host.admin.listVerticals(staff)).map((v) => v.slug);
      for (const as of ['cli-member', 'push-token', 'member', 'dashboard'] as const) {
        expect((await register(as, 'acme/side')).status, as).toBe(403);
      }
      expect(await slugs()).toEqual(['acme/todo']);
      expect((await register('cli-member', 'side', {})).status).toBe(201);
      expect((await register('staff', 'acme/for-place')).status).toBe(201);
      // One recorded for a scope is registered again without saying so, and keeps it.
      expect((await register('cli-member', 'for-place', {})).status).toBe(201);
      expect((await host.admin.listVerticals(staff)).map((v) => [v.slug, v.builtForScope ?? null]).sort()).toEqual([
        ['acme/for-place', place], ['acme/side', null], ['acme/todo', null],
      ]);
    });

    it('an app built for one scope, and one of a team that is not named, ask nothing', async () => {
      const place = await install(await live());
      slug = 'acme/for-place';
      await host.admin.registerVertical(staff, { slug, name: 'For a place', source: 'cli', ownerTenant: team, builtForScope: place } as never);
      expect((await host.admin.listVerticals(staff)).find((v) => v.slug === slug)?.builtForScope).toBe(place);
      expect((await promote('dashboard', await publish())).status).toBe(200);
      slug = 'acme/todo';
      app = start({ publishApprovalTeams: ulid() });
      const next = await publish({ migration: 'g2' });
      expect((await promote('member', next, await acked(next))).status).toBe(200);
      nobodyAsked();
    });
  });

  describe('an install’s move', () => {
    const bind = (as: As, s: ScopeId, versionId: string) => post(as, `/tenants/${team}/scopes/${s}/version`, { versionId });

    it('to what prod names is never held, for a first install, an update, and a person’s update from the CLI', async () => {
      const v1 = await live();
      const fresh = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: team, scopeId: fresh, vertical: slug });
      expect((await bind('member', fresh, v1)).status).toBe(200);
      const [updated, fromCli] = [await install(v1), await install(v1)];
      const v2 = await publish({ migration: 'g2', permission: 'p2' });
      await host.admin.promoteVersion(staff, slug, 'prod', v2, await acked(v2) as never);
      expect((await bind('dashboard', updated, v2)).status).toBe(200);
      expect((await post('cli-member', `/tenants/${team}/installs/${fromCli}/update`, {})).status).toBe(200);
      expect(await Promise.all([fresh, updated, fromCli].map(boundTo))).toEqual([v1, v2, v2]);
      nobodyAsked();
    });

    it('to a version prod does not name is compared with what the install runs', async () => {
      const v1 = await live();
      const s = await install(v1);
      const other = await publish({ migration: 'g2' });
      expect(await refusalOf(await bind('member', s, other))).toMatchObject({ status: 403, reason: 'publish_approval_needed', needed: ['data'] });
      expect(await boundTo(s)).toBe(v1);
      expect((await bind('admin', s, other)).status).toBe(200);
      expect(await approvals('bindScopeVersion')).toMatchObject([{ versionId: other, approval: { needed: ['data'], by: { principal: adminPerson }, team } }]);
      expect((await bind('member', await install(v1), await publish())).status).toBe(200);
    });

    it('of a preview or a fork is not a publish', async () => {
      const v1 = await live();
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: team, scopeId: s, vertical: slug, kind: 'preview' } as never);
      await host.admin.activateScope(staff, team, s);
      await host.admin.bindScopeVersion(staff, team, s, v1);
      expect((await bind('member', s, await publish({ migration: 'g2' }))).status).toBe(200);
      nobodyAsked();
    });

    it('onto another app is compared with what it runs, and an admin’s is recorded on the bind', async () => {
      const v1 = await live();
      const s = await install(v1);
      const next = 'acme/next';
      await host.admin.registerVertical(staff, { slug: next, name: 'Next', source: 'cli', ownerTenant: team } as never);
      const target = await publish({ permission: 'p2' }, next);
      await host.admin.promoteVersion(staff, next, 'prod', target);
      await host.admin.setVerticalServing(staff, next, { ref: 'serving-acme-next', versionId: target, doClasses: ['ScopeDO'], migrationTag: 't' });
      const rebind = (as: As) => post(as, `/tenants/${team}/scopes/${s}/rebind-vertical`, { vertical: next });
      const copied = vi.fn();
      onCopy = copied;
      expect(await refusalOf(await rebind('member'))).toMatchObject({ status: 403, needed: ['permissions'] });
      expect([await boundTo(s), copied.mock.calls.length]).toEqual([v1, 0]);
      // Asked again right before the route flips, after the data was copied.
      onCopy = () => { copied(); admins.delete(adminPerson); };
      expect((await rebind('admin')).status).toBe(403);
      expect(copied).toHaveBeenCalled();
      expect(await boundTo(s)).toBe(v1);
      onCopy = () => {};
      admins.add(adminPerson);
      const moved = await rebind('admin');
      expect([moved.status, await boundTo(s)]).toEqual([200, target]);
      expect(await approvals('bindScopeVersion')).toMatchObject([{ versionId: target, approval: { needed: ['permissions'], by: { principal: adminPerson } } }]);
    });

    it('with its data is asked before its source is sealed, so what is written while it is judged goes along', async () => {
      const s = await install(await live());
      const next = 'acme/next';
      await host.admin.registerVertical(staff, { slug: next, name: 'Next', source: 'cli', ownerTenant: team } as never);
      const target = await publish({ permission: 'p2' }, next);
      await host.admin.promoteVersion(staff, next, 'prod', target);
      await host.admin.setVerticalServing(staff, next, { ref: 'serving-acme-next', versionId: target, doClasses: ['ScopeDO'], migrationTag: 't' });
      holds = true;
      const notes = (...bodies: string[]) => [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: bodies.map((b) => [b]) }];
      let asked = 0;
      mayApprove.mockImplementation(async () => {
        order.push('asked');
        // The second question is the one right before the route changes: slow, and the app is in use meanwhile.
        if (++asked === 2) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          for (const [ref, held] of scripts) if (ref !== 'serving-acme-next' && held.has(s)) held.set(s, notes('kept', 'late'));
        }
        return { allowed: true, principal: adminPerson };
      });
      app = start({ publishApprovalTimeoutMs: 5000, moveRetryWaitsMs: [1, 1] });
      const moved = await post('admin', `/tenants/${team}/scopes/${s}/rebind-vertical`, { vertical: next });
      expect(moved.status, await moved.clone().text()).toBe(200);
      expect([await boundTo(s), at('serving-acme-next').get(s)]).toEqual([target, notes('kept', 'late')]);
      // Nothing is asked between the seal and the route change.
      expect(order.slice(order.indexOf('seal'))).toEqual(['seal', 'leave', 'open', 'open']);
    });

    it('onto another app without its data is asked again right before the route flips too', async () => {
      const v1 = await live();
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: team, scopeId: s, vertical: slug });
      await host.admin.bindScopeVersion(staff, team, s, v1);
      const next = 'acme/next';
      await host.admin.registerVertical(staff, { slug: next, name: 'Next', source: 'cli', ownerTenant: team } as never);
      const target = await publish({ permission: 'p2' }, next);
      await host.admin.promoteVersion(staff, next, 'prod', target);
      await host.admin.setVerticalServing(staff, next, { ref: 'serving-acme-next', versionId: target, doClasses: ['ScopeDO'], migrationTag: 't' });
      const rebind = () => post('admin', `/tenants/${team}/scopes/${s}/rebind-vertical`, { vertical: next, abandonData: true });
      // An admin at the first question, and no longer one at the second.
      mayApprove.mockImplementationOnce(async () => { admins.delete(adminPerson); return { allowed: true, principal: adminPerson }; });
      expect(await refusalOf(await rebind())).toMatchObject({ status: 403, needed: ['permissions'] });
      expect((await host.admin.getScopeRecord(staff, team, s))!.servingRef ?? null).not.toBe('serving-acme-next');
      expect(await boundTo(s)).toBe(v1);
      admins.add(adminPerson);
      const moved = await rebind();
      expect(moved.status, await moved.clone().text()).toBe(200);
      expect(await approvals('bindScopeVersion')).toMatchObject([{ versionId: target, approval: { by: { principal: adminPerson } } }]);
    });
  });

  it.each([undefined, '', 'all', 'acme'])('with the switch at %j nobody is asked, nothing more is read, and nothing more is written', async (setting) => {
    /** How often each directory call is made while a release of new permissions and data is promoted. */
    const callsOf = async (teams: string | undefined) => {
      app = start({ publishApprovalTeams: teams });
      const next = await publish({ migration: ulid(), permission: ulid() });
      const ack = await acked(next);
      const calls: Record<string, number> = {};
      const spies = Object.entries(host.admin).filter(([, f]) => typeof f === 'function').map(([name, f]) =>
        vi.spyOn(host.admin, name as never).mockImplementation(((...args: unknown[]) => { calls[name] = (calls[name] ?? 0) + 1; return (f as (...a: unknown[]) => unknown)(...args); }) as never));
      const res = await promote('staff', next, ack);
      const options = vi.mocked(host.admin.promoteVersion).mock.calls.map((args) => Object.keys(args[5] ?? {}));
      for (const spy of spies) spy.mockRestore();
      expect(res.status).toBe(200);
      return { calls, options };
    };
    await live();
    // The first promote here reads what later ones do not.
    await callsOf(setting);
    const off = await callsOf(setting);
    expect(off.options.flat()).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(judgedBase|approval)$/)]));
    nobodyAsked();
    expect(await approvals()).toEqual([]);
    // What a named team's promote reads on top is the whole of the gate, so none of it is left in the count above.
    const on = await callsOf(team);
    const extra = Object.fromEntries(Object.entries(on.calls).map(([name, n]) => [name, n - (off.calls[name] ?? 0)] as const).filter(([, n]) => n !== 0));
    expect(extra).toEqual({ listVerticals: 1, listChannels: 1, verticalServing: 1, getVersion: 2, versionManifest: 2 });

    app = start({ publishApprovalTeams: setting });
    mayApprove.mockClear();
    const s = await install((await prodOf())!);
    expect((await post('member', `/tenants/${team}/scopes/${s}/version`, { versionId: await publish({ migration: 'g9' }) })).status).toBe(200);
    nobodyAsked();
    expect(await approvals('bindScopeVersion')).toEqual([]);
  });
});

describe('the teams the switch names', () => {
  const [a, b] = [ulid(), ulid()];
  it('takes exact team ids and nothing else', () => {
    expect(teamsNamed(` ${a}, ${b} `)).toEqual({ state: 'selected', teams: new Set([a, b]) });
    for (const unset of [undefined, '', '  ']) expect(teamsNamed(unset)).toEqual({ state: 'none' });
    for (const wrong of ['all', 'on', 'acme', `${a},`, `${a},acme`, 7]) expect(teamsNamed(wrong)).toMatchObject({ state: 'refused' });
  });
});

describe('what two versions differ in', () => {
  const side = (manifest: object | null, over: Partial<PublishSide> = {}): PublishSide =>
    ({ id: ulid(), permissionDigest: 'p', migrationDigest: 'g', manifestJson: manifest && JSON.stringify(manifest), ...over });

  it('ignores the order things are declared in, and an absent list against an empty one', () => {
    const [x, y] = [{ binding: 'X', kind: 'relational' }, { kind: 'relational', binding: 'Y' }];
    expect(publishNeeds([side({ ownerGrants: ['a:b', 'a:c'], tenantStores: [x, y] })], side({ ownerGrants: ['a:c', 'a:b'], tenantStores: [y, x], blobStores: [] }))).toEqual([]);
  });

  it('compares what each scheduled operation holds, whatever order and however many entries say it', () => {
    const s = (operation: string, ...permissions: string[]) => ({ moduleId: 'm', operation, cadence: {}, permissions });
    const needs = (from: object[], to: object[]) => publishNeeds([side({ schedules: from })], side({ schedules: to }));
    expect(needs([s('m/a', 'm:x', 'm:y'), s('m/b', 'm:z')], [s('m/b', 'm:z'), s('m/a', 'm:y'), s('m/a', 'm:x')])).toEqual([]);
    expect(needs([], [s('m/a')])).toEqual([]);
    // The same keys in all, held by other operations; the same operation of another module; one taken away.
    expect(needs([s('m/a', 'm:x'), s('m/b', 'm:y')], [s('m/a', 'm:y'), s('m/b', 'm:x')])).toEqual(['permissions']);
    expect(needs([s('m/a', 'm:x')], [{ ...s('m/a', 'm:x'), moduleId: 'n' }])).toEqual(['permissions']);
    expect(needs([s('m/a', 'm:x')], [])).toEqual(['permissions']);
  });

  it('compares the stores a version binds itself, and no other binding', () => {
    const needs = (from: object[], to: object[]) => publishNeeds([side({ bindings: from })], side({ bindings: to }));
    expect(needs([{ type: 'kv_namespace', name: 'KV' }], [{ type: 'r2_bucket', name: 'KV' }])).toEqual(['data']);
    expect(needs([], [{ type: 'plain_text', name: 'MODE' }, { type: 'analytics_engine', name: 'STATS' }])).toEqual([]);
  });

  it('counts a version whose manifest is absent or unreadable as not comparable, and one compared with itself as the same', () => {
    expect(publishNeeds([side(null)], side({}))).toEqual(['unknown']);
    expect(publishNeeds([side({})], side({ tenantStores: 'DB' }))).toEqual(['unknown']);
    expect(publishNeeds([side({})], null)).toEqual(['unknown']);
    const one = side(null);
    expect(publishNeeds([one], one)).toEqual([]);
  });
});
