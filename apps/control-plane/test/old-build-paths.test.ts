import { describe, expect, it } from 'vitest';
import type { BrokerRetirementVerdict } from '@substrat-run/adapter-cloudflare';
import type { DeploymentWireAuth, Scope, VerticalVersion } from '@substrat-run/contracts';
import { atLeast, oldBuildPaths, type OldBuildReaders } from '../src/old-build-paths.js';

const scope = (over: Record<string, unknown>) =>
  ({ status: 'active', tenantId: 't1', vertical: 'todo', verticalVersionId: null, servingRef: null, ...over }) as unknown as Scope;
const version = (id: string, createdAt: string, build?: string) =>
  ({
    id,
    version: `v-${id}`,
    createdAt,
    deploymentRef: `script-${id}`,
    origin: build ? { source: 'cli', packages: [{ name: '@substrat-run/adapter-cloudflare', version: build }] } : null,
  }) as unknown as VerticalVersion;
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: '1', entry: 'worker.js', compatibilityDate: '2026-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' }, platformSelfVisit: true, ...extra });
const record = (envelope: 1 | 2 | null, upCalls?: string[]) => ({ deploymentRef: 'x', record: { envelope, ...(upCalls ? { upCalls } : {}) } }) as unknown as DeploymentWireAuth;

function readers(world: {
  versions: Record<string, VerticalVersion>;
  manifests: Record<string, string | null>;
  verdicts?: Record<string, BrokerRetirementVerdict>;
  records?: Record<string, DeploymentWireAuth | null>;
}): OldBuildReaders & { calls: { verdicts: number; records: number } } {
  const calls = { verdicts: 0, records: 0 };
  return {
    calls,
    versionOf: async (_app, id) => world.versions[id],
    manifestOf: async (_app, id) => world.manifests[id] ?? null,
    verdictOf: async (s) => {
      calls.verdicts++;
      return world.verdicts?.[s.verticalVersionId as string] ?? 'leaves';
    },
    recordOf: async (script) => {
      calls.records++;
      return world.records?.[script] ?? null;
    },
  };
}

describe('oldBuildPaths', () => {
  it('names each old path an old build holds, with why and where it was read, and counts it per path', async () => {
    const result = await oldBuildPaths(
      [scope({ verticalVersionId: 'old' }), scope({ verticalVersionId: 'old', tenantId: 't2' })],
      new Map(),
      readers({
        versions: { old: version('old', '2026-01-01T00:00:00Z', '0.210.0') },
        manifests: { old: manifest({ schedules: [{ moduleId: 'm', operation: 'm/op', cadence: { everyMinutes: 60 } }], calls: ['crm'], platformSelfVisit: undefined }) },
        verdicts: { old: 'withoutBroker' },
        records: { 'script-old': record(1, ['drain-prompt']) },
      }),
    );
    const [row] = result.versions;
    expect(row).toMatchObject({ app: 'todo', versionId: 'old', build: '0.210.0', script: 'script-old', scopes: 2, tenants: 2, unknown: [] });
    expect(row!.holds.map((m) => [m.path, m.from])).toEqual([
      ['drain', 'manifest'],
      ['unwoken', 'packages'],
      ['reconcile', 'packages'],
      ['sweeper', 'packages'],
      ['self-visit', 'manifest'],
      ['old-spelling', 'manifest'],
      ['shared-credential', 'capability-record'],
      ['envelope-v1', 'capability-record'],
    ]);
    expect(row!.holds.find((m) => m.path === 'sweeper')!.why).toContain('fixed-cadence schedules run from the scope’s own alarm only in a build on 0.261.0');
    expect(result.byPath.drain).toEqual({ apps: ['todo'], versions: 1, unknownVersions: 0, scopes: 2 });
    expect(result.clear).toBe(false);
  });

  it('is clear for a current build, and reads one verdict and one record per running version, not per scope', async () => {
    const r = readers({
      versions: { new: version('new', '2026-12-01T00:00:00Z', '0.305.0') },
      manifests: { new: manifest({ schedules: [{ moduleId: 'm', operation: 'm/op', cadence: { everyMinutes: 60 }, due: 'event' }] }) },
      records: { 'script-new': record(2, []) },
    });
    const result = await oldBuildPaths([scope({ verticalVersionId: 'new' }), scope({ verticalVersionId: 'new' }), scope({ verticalVersionId: 'new', status: 'archived' })], new Map(), r);
    expect(result.versions.map((v) => [v.versionId, v.scopes, v.holds, v.unknown])).toEqual([['new', 2, [], []]]);
    expect(result.clear).toBe(true);
    expect([r.calls.verdicts, r.calls.records]).toEqual([1, 1]);
  });

  it('reads what it cannot tell as unknown, never as clear', async () => {
    const result = await oldBuildPaths(
      [scope({ verticalVersionId: 'bare' })],
      new Map(),
      readers({ versions: { bare: version('bare', '2026-06-01T00:00:00Z') }, manifests: { bare: '{not json' }, verdicts: { bare: 'unreadable' } }),
    );
    expect(result.versions[0]!.holds).toEqual([]);
    expect(result.versions[0]!.unknown.map((m) => m.path)).toEqual(['drain', 'unwoken', 'reconcile', 'sweeper', 'self-visit', 'old-spelling', 'shared-credential', 'envelope-v1', 'peer-write']);
    expect(result.clear).toBe(false);
  });

  it('reads the wire paths as unknown with no script known, and on a control plane that keeps no records', async () => {
    const world = { versions: { lost: { ...version('lost', '2026-12-01T00:00:00Z', '0.305.0'), deploymentRef: null } as unknown as VerticalVersion }, manifests: { lost: manifest() } };
    const noScript = await oldBuildPaths([scope({ verticalVersionId: 'lost' })], new Map(), readers(world));
    const { recordOf: _dropped, ...noRecords } = readers({ ...world, versions: { lost: version('lost', '2026-12-01T00:00:00Z', '0.305.0') } });
    const unkept = await oldBuildPaths([scope({ verticalVersionId: 'lost' })], new Map(), noRecords);
    for (const r of [noScript, unkept]) {
      expect(r.versions[0]!.unknown.map((m) => m.path)).toEqual(['shared-credential', 'envelope-v1']);
      expect(r.byPath['envelope-v1'].unknownVersions).toBe(1);
    }
  });

  it('holds the synchronous write for an app another running version calls, while it runs a build that marks no query', async () => {
    const result = await oldBuildPaths(
      [scope({ vertical: 'notes', verticalVersionId: 'caller' }), scope({ vertical: 'todo', verticalVersionId: 'callee' }), scope({ vertical: 'crm', verticalVersionId: 'alone' })],
      new Map(),
      readers({
        versions: {
          caller: version('caller', '2026-12-01T00:00:00Z', '0.305.0'),
          callee: version('callee', '2026-09-01T00:00:00Z', '0.260.0'),
          alone: version('alone', '2026-09-01T00:00:00Z', '0.260.0'),
        },
        manifests: { caller: manifest({ dependencies: [{ app: 'todo' }] }), callee: manifest(), alone: manifest() },
        records: { 'script-caller': record(2, []), 'script-callee': record(2, []), 'script-alone': record(2, []) },
      }),
    );
    expect(result.byPath['peer-write']).toEqual({ apps: ['todo'], versions: 1, unknownVersions: 0, scopes: 1 });
  });

  it('matches a bare call to an app pinned to the caller’s tenant, and not to one in another tenant', async () => {
    const result = await oldBuildPaths(
      [
        scope({ vertical: 'notes', verticalVersionId: 'caller' }),
        scope({ vertical: 'acme/todo', verticalVersionId: 'pinned' }),
        scope({ vertical: 'other/todo', verticalVersionId: 'elsewhere', tenantId: 't9' }),
      ],
      new Map(),
      readers({
        versions: {
          caller: version('caller', '2026-12-01T00:00:00Z', '0.305.0'),
          pinned: version('pinned', '2026-09-01T00:00:00Z', '0.260.0'),
          elsewhere: version('elsewhere', '2026-09-01T00:00:00Z', '0.260.0'),
        },
        manifests: { caller: manifest({ dependencies: [{ app: 'todo' }] }), pinned: manifest(), elsewhere: manifest() },
        records: { 'script-caller': record(2, []), 'script-pinned': record(2, []), 'script-elsewhere': record(2, []) },
      }),
    );
    expect(result.byPath['peer-write'].apps).toEqual(['acme/todo']);
  });

  it('holds the reconcile until a build asks again after an ask that gave up, and a purge-only version’s sweeper until purges run from the alarm', async () => {
    const purgeOnly = manifest({ schedules: [{ moduleId: 'm', operation: 'm/purge', cadence: { everyMinutes: 60 }, purge: { entityType: 'task' } }] });
    const builds = { a: '0.213.0', b: '0.221.0', c: '0.229.0' } as const;
    const result = await oldBuildPaths(
      Object.keys(builds).map((id) => scope({ vertical: `app-${id}`, verticalVersionId: id })),
      new Map(),
      readers({
        versions: Object.fromEntries(Object.entries(builds).map(([id, b]) => [id, version(id, '2026-09-01T00:00:00Z', b)])),
        manifests: { a: purgeOnly, b: purgeOnly, c: purgeOnly },
        records: { 'script-a': record(2, []), 'script-b': record(2, []), 'script-c': record(2, []) },
      }),
    );
    const marks = Object.fromEntries(result.versions.map((v) => [v.versionId, v.holds.map((m) => `${m.path}: ${m.why}`)]));
    expect(marks).toEqual({
      a: [
        'unwoken: built on 0.213.0, before its scopes wake themselves (0.215.0)',
        'reconcile: built on 0.213.0, before its scopes ask for their reconcile after a promote (0.214.0)',
        'sweeper: built on 0.213.0: its event-due schedules run from the scope’s own alarm only in a build on 0.222.0',
      ],
      b: [
        'reconcile: built on 0.221.0, before its scopes ask again after an ask that gave up (0.229.0)',
        'sweeper: built on 0.221.0: its event-due schedules run from the scope’s own alarm only in a build on 0.222.0',
      ],
      c: [],
    });
  });

  it('groups a scope on a serving script under the version that script serves, with that script', async () => {
    const result = await oldBuildPaths(
      [scope({ verticalVersionId: 'old', servingRef: 'todo-serving' })],
      new Map([['todo', { ref: 'todo-serving', versionId: 'served' }]]),
      readers({ versions: { served: version('served', '2026-12-01T00:00:00Z', '0.305.0') }, manifests: { served: manifest() }, records: { 'todo-serving': record(2, []) } }),
    );
    expect(result.versions.map((v) => [v.versionId, v.script, v.holds.length, v.unknown.length])).toEqual([['served', 'todo-serving', 0, 0]]);
  });

  it.each([
    ['0.215.0', '0.215.0', true],
    ['0.214.9', '0.215.0', false],
    ['1.0.0', '0.261.0', true],
    ['0.261.0-next.1', '0.261.0', false],
    ['0.261.0+build.7', '0.261.0', true],
  ])('atLeast(%s, %s) is %s', (v, floor, expected) => {
    expect(atLeast(v, floor)).toBe(expected);
  });
});
