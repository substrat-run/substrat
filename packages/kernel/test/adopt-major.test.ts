import { describe, expect, it } from 'vitest';
import { earlierMajor, type EarlierMajor } from '@substrat-run/contracts';
import {
  crossMajorBindRefusal,
  installReleaseNoticeOf,
  majorMigrationsRefusal,
  releaseNoticeVersionIds,
  scriptMajorOf,
  type MajorsServed,
  type NoticeVersionFacts,
} from '../src/index.js';

/** K-65 between majors (#3539 part 3): the rules a move, a bind and an install's notice are judged by. */
const earlier = (major: number, ref: string, versionId: string): EarlierMajor => earlierMajor.parse({
  major, ref, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1',
  supersededAt: '2026-11-01T00:00:00.000Z', endsAt: '2027-02-01T00:00:00.000Z',
});
const served: MajorsServed = {
  current: { ref: 'app_m2', versionId: 'v200', version: '2.0.0' },
  earlier: [earlier(1, 'app', 'v110')],
};

describe('scriptMajorOf', () => {
  it.each([
    ['app_m2', { kind: 'current', major: 2, versionId: 'v200' }],
    ['app', { kind: 'earlier', major: 1, versionId: 'v110' }],
    ['app-01jz', null],
    [null, null],
  ])('%s', (ref, want) => {
    const got = scriptMajorOf(ref, served);
    expect(got === null ? null : { kind: got.kind, major: got.major, versionId: got.versionId }).toEqual(want);
  });
});

describe('majorMigrationsRefusal', () => {
  const m = (moduleId: string, version: string, sql = `-- ${moduleId} ${version}`) => ({ moduleId, version, sql });
  const judge = (from: ReturnType<typeof m>[] | null, to: ReturnType<typeof m>[] | null) =>
    majorMigrationsRefusal({
      vertical: 'app',
      from: { major: 1, version: '1.1.0', migrations: from },
      to: { major: 2, version: '2.0.0', migrations: to },
    });

  it('admits a newer major that continues each module, drops one, or adds one, derived steps aside', () => {
    expect(judge(
      [m('a', '0001'), m('a', 'search/x'), m('gone', '0001')],
      [m('a', '0001'), m('a', '0002'), m('a', 'search/x', 'other'), m('new', '0001')],
    )).toBeNull();
  });

  it.each([
    ['different SQL', [m('a', '0001'), m('a', '0002')], [m('a', '0001'), m('a', '0002', 'changed')], 'a@0002 has different SQL in major 2'],
    ['renumbered', [m('a', '0001'), m('a', '0002')], [m('a', '0001'), m('a', '0003')], 'a@0002 is followed in major 2 by a@0003'],
    ['removed', [m('a', '0001'), m('a', '0002')], [m('a', '0001')], 'a@0002 is not in major 2'],
  ])('refuses one the newer major does not continue from: %s', (_why, from, to, named) => {
    expect(judge(from, to)).toContain(named);
  });

  it('refuses when either side stored none, since nothing else can judge the move', () => {
    expect(judge(null, [m('a', '0001')])).toContain('no migrations are stored for 1.1.0');
  });
});

describe('crossMajorBindRefusal', () => {
  const bind = (servingRef: string | null, version: string, s: MajorsServed = served) =>
    crossMajorBindRefusal({ vertical: 'app', scopeId: 's1', servingRef, served: s, target: { versionId: 'x', version } });

  it('refuses a bind naming another major than the script runs, either way', () => {
    expect(bind('app', '2.0.0')).toContain('served by major 1');
    expect(bind('app_m2', '1.1.0')).toContain('served by major 2');
  });

  it.each([
    ['within the major', 'app', '1.0.0', served],
    ['a scope on per-version dispatch', null, '2.0.0', served],
    ['an app with one major', 'app', '2.0.0', { current: { ref: 'app', versionId: 'v1', version: '1.0.0' }, earlier: [] }],
    ['a label that is not semver', 'app', 'nightly', served],
  ])('does not judge %s', (_why, ref, version, s) => {
    expect(bind(ref, version, s)).toBeNull();
  });
});

describe('installReleaseNoticeOf', () => {
  const versions = new Map<string, NoticeVersionFacts>([
    ['v100', { version: '1.0.0', migrationDigest: 'g1' }],
    ['v105', { version: '1.0.5', migrationDigest: 'g1' }],
    ['v110', { version: '1.1.0', migrationDigest: 'g2' }],
    ['v200', { version: '2.0.0', migrationDigest: 'g3' }],
  ]);
  const notice = (servingRef: string | null, verticalVersionId: string | null, v = versions) =>
    installReleaseNoticeOf({ scope: { servingRef, verticalVersionId }, served, versions: v });

  it('tells an install on an earlier major what was applied within it, badged, and that a newer major is there', () => {
    expect(notice('app', 'v100')).toEqual({
      running: { versionId: 'v110', version: '1.1.0', major: 1 },
      update: { from: { versionId: 'v100', version: '1.0.0' }, to: { versionId: 'v110', version: '1.1.0' }, badge: 'schema-change', at: null },
      newerMajor: { versionId: 'v200', version: '2.0.0', major: 2, endsAt: '2027-02-01T00:00:00.000Z' },
      retirement: null,
    });
    expect(notice('app', 'v105')?.update?.badge).toBe('schema-change');
    const codeOnly = new Map(versions).set('v110', { version: '1.1.0', migrationDigest: 'g1' });
    expect(notice('app', 'v100', codeOnly)?.update?.badge).toBe('code-only');
  });

  it('tells an install whose pointer names what runs nothing, and one on the newest major of no newer one', () => {
    expect(notice('app_m2', 'v200')).toEqual({ running: { versionId: 'v200', version: '2.0.0', major: 2 }, update: null, newerMajor: null, retirement: null });
  });

  it('tells an install the retirement date of the version it runs, and of no other (#3374 (c))', () => {
    const at = '2027-04-01T00:00:00.000Z';
    expect(notice('app', 'v100', new Map(versions).set('v110', { version: '1.1.0', migrationDigest: 'g2', retiresAt: at })).retirement)
      .toEqual({ versionId: 'v110', version: '1.1.0', retiresAt: at });
    expect(notice('app', 'v100', new Map(versions).set('v100', { version: '1.0.0', migrationDigest: 'g1', retiresAt: at })).retirement).toBeNull();
  });

  it('calls no update one whose pointer names another major, and names no version it could not read', () => {
    expect(notice('app_m2', 'v110').update).toBeNull();
    expect(notice('app', 'v100', new Map()).running).toBeNull();
    expect(notice('app', 'v100', new Map()).newerMajor).toBeNull();
  });

  // K-65: the update already reached the install, its pointer included, and it is still told.
  describe('the release that landed on the install\'s script, once its pointer caught up', () => {
    const facts = new Map(versions)
      .set('v201', { version: '2.0.1', migrationDigest: 'g3' })
      .set('v210', { version: '2.1.0', migrationDigest: 'g4' });
    const on2: MajorsServed = { current: { ref: 'app_m2', versionId: 'v210', version: '2.1.0' }, earlier: served.earlier };
    const history = [
      { versionId: 'v210', fromVersionId: 'v200', at: '2026-11-20T00:00:00.000Z' },
      { versionId: 'v200', fromVersionId: 'v110', at: '2026-11-01T00:00:00.000Z' },
    ];
    const read = (scope: { servingRef: string; verticalVersionId: string; createdAt?: string }, s = on2, h = history) =>
      installReleaseNoticeOf({ scope, served: s, versions: facts, history: h }).update;

    it('names the newest major\'s last move from prod\'s history, badged and dated', () => {
      expect(read({ servingRef: 'app_m2', verticalVersionId: 'v210', createdAt: '2026-11-02T00:00:00.000Z' })).toEqual({
        from: { versionId: 'v200', version: '2.0.0' }, to: { versionId: 'v210', version: '2.1.0' },
        badge: 'schema-change', at: '2026-11-20T00:00:00.000Z',
      });
    });

    it('names an earlier major\'s last release from its own entry', () => {
      const s: MajorsServed = {
        current: served.current,
        earlier: [earlierMajor.parse({ ...earlier(1, 'app', 'v110'), released: { fromVersionId: 'v105', at: '2026-11-25T00:00:00.000Z' } })],
      };
      expect(read({ servingRef: 'app', verticalVersionId: 'v110' }, s, [])).toEqual({
        from: { versionId: 'v105', version: '1.0.5' }, to: { versionId: 'v110', version: '1.1.0' },
        badge: 'schema-change', at: '2026-11-25T00:00:00.000Z',
      });
      expect(read({ servingRef: 'app', verticalVersionId: 'v110' }, served, [])).toBeNull();
    });

    it.each([
      ['a new major\'s first serve, to the installs born on it', { servingRef: 'app_m2', verticalVersionId: 'v200' }, served],
      ['a release that landed before the install was created', { servingRef: 'app_m2', verticalVersionId: 'v210', createdAt: '2026-11-21T00:00:00.000Z' }, on2],
    ])('names no update for %s', (_why, scope, s) => {
      expect(read(scope, s)).toBeNull();
    });

    // prod rolled back 2.1.0 → 2.0.0: the script runs 2.0.0, and the pointer may still say 2.1.0.
    it('names no update for a move back to an older release, from the pointer or from prod\'s history', () => {
      const back: MajorsServed = { current: { ref: 'app_m2', versionId: 'v200', version: '2.0.0' }, earlier: served.earlier };
      const rolledBack = [{ versionId: 'v200', fromVersionId: 'v210', at: '2026-11-22T00:00:00.000Z' }, ...history];
      expect(read({ servingRef: 'app_m2', verticalVersionId: 'v210' }, back, rolledBack)).toBeNull();
      expect(read({ servingRef: 'app_m2', verticalVersionId: 'v200' }, back, rolledBack)).toBeNull();
    });

    it('reads the versions the notice may name, and no more', () => {
      expect(releaseNoticeVersionIds({ scope: { servingRef: 'app_m2', verticalVersionId: 'v210' }, served: on2, history }).sort())
        .toEqual(['v200', 'v210']);
    });
  });
});
