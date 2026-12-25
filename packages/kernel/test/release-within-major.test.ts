import { describe, expect, it } from 'vitest';
import {
  BREAKING_WITHIN_MAJOR_REASON,
  breakingWithinMajorRefusal,
  EARLIER_MAJOR_RELEASE_REASON,
  earlierMajorReleaseTarget,
  majorEndRefusal,
  majorEndsAt,
  majorOf,
  NEW_MAJOR_UNSERVED_REASON,
  releaseArtifactsOf,
  releasedEarlierMajorJson,
  releaseWithinMajorRefusal,
  type RankedReleaseChange,
  type ReleaseClassifier,
} from '../src/index.js';

const ARTIFACTS = { model: '{}', openapi: null, permissions: null };
const recorded = JSON.stringify({ artifacts: ARTIFACTS });
const side = (id: string, version: string, manifestJson: string | null = recorded) => ({ id, version, manifestJson });

const major = (path: string): RankedReleaseChange => ({ level: 'major', artifact: 'openapi', path, detail: 'operation removed' });
/** A classifier that answers `bump` with `changes`, counting its calls. */
const ranking = (bump: 'none' | 'patch' | 'minor' | 'major', changes: RankedReleaseChange[] = []) => {
  const calls: unknown[] = [];
  const classify: ReleaseClassifier = (base, head) => (calls.push([base, head]), { bump, changes });
  return { classify, calls };
};
const judge = (base: ReturnType<typeof side> | null, head: ReturnType<typeof side>, classify: ReleaseClassifier, servesMajors?: boolean) =>
  releaseWithinMajorRefusal({ vertical: 'acme', base, head, classify, ...(servesMajors !== undefined ? { servesMajors } : {}) });

describe('releaseWithinMajorRefusal (K-65, #3539)', () => {
  it.each([
    ['a first promote', null, side('b', '1.1.0')],
    ['a re-promote of the same version', side('a', '1.0.0'), side('a', '1.0.0')],
    ['a base that recorded no artifacts, whatever the head recorded', side('a', '1.0.0', null), side('b', '1.1.0', null)],
    ['a first promote that is already a later major', null, side('b', '3.0.0')],
  ])('does not judge %s', (_, base, head) => {
    const { classify, calls } = ranking('major', [major('GET /x')]);
    expect(judge(base, head, classify)).toBeNull();
    expect(calls).toEqual([]);
  });

  it.each(['none', 'patch', 'minor'] as const)('lets a promote ranked %s through within the major', (bump) => {
    expect(judge(side('a', '1.0.0'), side('b', '1.0.1'), ranking(bump).classify)).toBeNull();
  });

  it('refuses one ranked major within the major, naming five changes and counting the rest', () => {
    const changes = [...'abcdefg'].map((c) => major(`GET /${c}`));
    const refusal = judge(side('a', '1.3.0'), side('b', '1.4.0'), ranking('major', changes).classify)!;
    expect(refusal).toContain("promoting 1.4.0 over 1.3.0 of listed app 'acme' is refused");
    expect(refusal).toContain('openapi GET /e: operation removed; and 2 more');
    expect(refusal).not.toContain('GET /f');
    expect(refusal).toContain('Keep the change additive.');
    expect(refusal).toContain('a new major is refused too for now');
    expect(refusal).toContain('No acknowledgement passes this refusal');
    expect(breakingWithinMajorRefusal(refusal)).toMatchObject({ extensions: { reason: BREAKING_WITHIN_MAJOR_REASON } });
  });

  // Decided on #3539 (2026-11-30): until each major has a serving script, a new major replaces what
  // every install runs. Refused before anything is ranked, so an additive one and one over a base
  // that recorded nothing are refused alike.
  it.each([
    ['ranked none', side('a', '1.4.2'), side('b', 'v2.0.0')],
    ['over a base that recorded no artifacts', side('a', '1.4.2', null), side('b', '2.0.0', null)],
    ['two majors on', side('a', '1.0.0'), side('b', '3.1.0')],
  ])('refuses a new major %s, with a reason of its own', (_, base, head) => {
    const { classify, calls } = ranking('none');
    const refusal = judge(base, head, classify)!;
    expect(refusal).toContain(`promoting ${head.version} over ${base.version} of listed app 'acme' is refused`);
    expect(refusal).toContain('Release the change within major 1, keeping it additive.');
    expect(calls).toEqual([]);
    expect(breakingWithinMajorRefusal(refusal)).toMatchObject({ code: 'conflict', extensions: { reason: NEW_MAJOR_UNSERVED_REASON } });
  });

  // #3539 part 2: where the promote serves the new major from a script of its own, beside the old
  // one, it is admitted unranked: it may break anything, since no install of the old major moves.
  it('admits a new major unranked where the promote serves each major from its own script', () => {
    const { classify, calls } = ranking('major', [major('GET /x')]);
    expect(judge(side('a', '1.4.2'), side('b', '2.0.0'), classify, true)).toBeNull();
    expect(judge(side('a', '1.4.2', null), side('b', '3.0.0', null), classify, true)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('names the new major as the way out of a breaking change where majors are served', () => {
    const refusal = judge(side('a', '1.3.0'), side('b', '1.4.0'), ranking('major', [major('GET /x')]).classify, true)!;
    expect(refusal).toContain('or release it as a new major (2.0.0), served beside major 1');
    expect(refusal).not.toContain('refused too for now');
    expect(breakingWithinMajorRefusal(refusal)).toMatchObject({ extensions: { reason: BREAKING_WITHIN_MAJOR_REASON } });
  });

  it.each([true, false])('refuses a release into an earlier major unranked (servesMajors %s)', (servesMajors) => {
    const { classify, calls } = ranking('none');
    const refusal = judge(side('a', '2.1.0', null), side('b', '1.9.0'), classify, servesMajors)!;
    expect(refusal).toContain('1.9.0 is in major 1, earlier than major 2 the channel serves');
    expect(calls).toEqual([]);
    expect(breakingWithinMajorRefusal(refusal)).toMatchObject({ code: 'conflict', extensions: { reason: EARLIER_MAJOR_RELEASE_REASON } });
    // The door is named only where the promote can serve a major on its own script.
    expect(refusal.includes('`earlierMajor: 1`')).toBe(servesMajors);
  });

  it.each([
    ['a rollback within the major', side('a', '1.4.0'), side('b', '1.3.0'), 'GET /x: operation removed'],
    ['a head label that is not semver', side('a', '1.0.0'), side('b', 'abc123'), "'abc123' is not semver"],
    ['a base label that is not semver', side('a', 'abc123'), side('b', '2.0.0'), "'abc123' is not semver"],
  ])('ranks %s like any promote', (_, base, head, phrase) => {
    expect(judge(base, head, ranking('major', [major('GET /x')]).classify)).toContain(phrase);
  });

  it.each([
    ['records none', side('b', '1.1.0', null), 'recorded no model.json, openapi.json and PERMISSIONS.md'],
    ['recorded a malformed set', side('b', '1.1.0', JSON.stringify({ artifacts: { model: 1 } })), 'recorded no model.json'],
    ['is not JSON', side('b', '1.1.0', '{'), 'recorded no model.json'],
  ])('judges a head that %s as major', (_, head, phrase) => {
    const { classify, calls } = ranking('none');
    expect(judge(side('a', '1.0.0'), head, classify)).toContain(phrase);
    expect(calls).toEqual([]);
  });

  it('judges what the classifier cannot open as major', () => {
    const classify: ReleaseClassifier = () => {
      throw new Error('openapi.json does not parse as JSON');
    };
    expect(judge(side('a', '1.0.0'), side('b', '1.1.0'), classify)).toContain(
      'cannot be ranked (openapi.json does not parse as JSON), and what cannot be ranked is major',
    );
  });

  it('hands the classifier the recorded texts, base first, with each stored manifest beside them (#3615)', () => {
    const head = { model: null, openapi: '{"paths":{}}', permissions: '# P' };
    const { classify, calls } = ranking('none');
    const headManifest = JSON.stringify({ artifacts: head, other: 1 });
    judge(side('a', '1.0.0'), side('b', '1.1.0', headManifest), classify);
    expect(calls).toEqual([[{ ...ARTIFACTS, manifest: expect.any(String) }, { ...head, manifest: headManifest }]]);
  });
});

describe('a base that recorded no artifacts (D-84, #3615)', () => {
  const plugin = (extra: object = {}) => JSON.stringify({ model: { plugin: true }, ...extra });
  const nothing = { model: null, openapi: null, permissions: null };

  it('has its manifest compared with the head\'s alone, the three artifacts left out on both sides', () => {
    const { classify, calls } = ranking('none');
    expect(judge(side('a', '1.0.0', plugin()), side('b', '1.1.0', plugin({ outbound: ['x.example'] })), classify)).toBeNull();
    expect(calls).toEqual([[{ ...nothing, manifest: plugin() }, { ...nothing, manifest: plugin({ outbound: ['x.example'] }) }]]);
  });

  it('is refused when the manifest comparison ranks the head major, over a head that recorded artifacts too', () => {
    const widening: RankedReleaseChange = { level: 'major', artifact: 'manifest', path: 'outbound', detail: "gains 'x.example'" };
    const refusal = judge(side('a', '1.0.0', plugin()), side('b', '1.1.0', plugin({ artifacts: ARTIFACTS })), ranking('major', [widening]).classify)!;
    expect(refusal).toContain("manifest outbound: gains 'x.example'");
    expect(breakingWithinMajorRefusal(refusal)).toMatchObject({ extensions: { reason: BREAKING_WITHIN_MAJOR_REASON } });
  });

  it('refuses a head whose manifest cannot be read over a plugin base, and leaves a base that is no plugin alone', () => {
    for (const unreadable of [null, '{', '[]']) {
      const { classify, calls } = ranking('none');
      const refusal = judge(side('a', '1.0.0', plugin()), side('b', '1.1.0', unreadable), classify)!;
      expect(refusal).toContain('recorded no readable manifest');
      expect(calls).toEqual([]);
      expect(judge(side('a', '1.0.0', JSON.stringify({ model: {} })), side('b', '1.1.0', unreadable), classify)).toBeNull();
    }
    expect(judge(side('a', '1.0.0', plugin()), side('b', '1.1.0', plugin()), ranking('none').classify)).toBeNull();
  });

  it('with neither artifacts nor a readable manifest cannot be judged: a plugin over it is refused, any other app is not judged', () => {
    for (const unreadable of [null, '{', '[]']) {
      const { classify, calls } = ranking('none');
      const refusal = judge(side('a', '1.0.0', unreadable), side('b', '1.1.0', plugin()), classify)!;
      expect(refusal).toContain('recorded neither');
      expect(refusal).toContain('cannot be judged');
      expect(calls).toEqual([]);
      expect(judge(side('a', '1.0.0', unreadable), side('b', '1.1.0', JSON.stringify({ model: {} })), classify)).toBeNull();
    }
  });
});

describe('a major\'s end date (K-65)', () => {
  const at = '2026-12-01T10:00:00.000Z';
  it('is 90 days after the next major, or the later date the publisher stated', () => {
    expect(majorEndsAt(at)).toBe('2027-03-01T10:00:00.000Z');
    expect(majorEndsAt(at, '2027-06-30T00:00:00.000Z')).toBe('2027-06-30T00:00:00.000Z');
    expect(majorEndsAt(at, '2027-01-01T00:00:00.000Z')).toBe('2027-03-01T10:00:00.000Z');
  });

  it('refuses a stated date earlier than the floor, or one that is not a date', () => {
    expect(majorEndRefusal('2027-03-01T10:00:00.000Z', at)).toBeNull();
    expect(majorEndRefusal('2027-02-28', at)).toContain('no earlier than 2027-03-01T10:00:00.000Z');
    expect(majorEndRefusal('soon', at)).toContain('is not a date');
  });
});

describe('majorOf and releaseArtifactsOf', () => {
  it.each([
    ['1.2.3', 1], ['v0.4.0', 0], ['10.0.0-beta.1+build.7', 10], ['1.2', null], ['01.0.0', null], ['latest', null],
  ] as const)('majorOf(%s) is %s', (label, want) => {
    expect(majorOf(label)).toBe(want);
  });

  it('reads no artifacts from an absent manifest or one without the field', () => {
    expect(releaseArtifactsOf(null)).toBeNull();
    expect(releaseArtifactsOf('{"model":{}}')).toBeNull();
  });
});

it('the refusal is a conflict carrying its reason', () => {
  const err = breakingWithinMajorRefusal('no');
  expect(err).toMatchObject({ code: 'conflict', message: 'no', extensions: { reason: BREAKING_WITHIN_MAJOR_REASON } });
});

describe('a release into an earlier major (K-65, #3539)', () => {
  const one = {
    major: 1, ref: 'acme', versionId: 'v1', doClasses: ['ScopeDO'], migrationTag: 'v1',
    supersededAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-03-01T00:00:00.000Z',
  };
  const two = { ...one, major: 2, ref: 'acme_m2', versionId: 'v2' };
  const earlierJson = JSON.stringify([one, two]);
  const target = (major: number, version: string, opts: { servesMajors?: boolean; deploymentRef?: string | null; earlierJson?: string | null } = {}) =>
    earlierMajorReleaseTarget({
      vertical: 'acme',
      earlierJson: opts.earlierJson === undefined ? earlierJson : opts.earlierJson,
      major,
      head: { version, deploymentRef: opts.deploymentRef === undefined ? 'acme-ARCHIVE' : opts.deploymentRef },
      servesMajors: opts.servesMajors ?? true,
    });

  it('goes to the earlier major the label is in, on its script', () => {
    expect(target(1, '1.4.0')).toEqual(one);
    expect(target(2, 'v2.0.1')).toEqual(two);
  });

  it.each([
    ['where the promote serves no major on its own script', () => target(1, '1.4.0', { servesMajors: false }), 'does not serve a major'],
    ['a version with no archive script', () => target(1, '1.4.0', { deploymentRef: null }), 'no archive script'],
    ['a major not served as an earlier one', () => target(3, '3.1.0'), 'it serves 1, 2 beside the newest'],
    ['an app with no earlier major', () => target(1, '1.4.0', { earlierJson: null }), 'serves no earlier major'],
    ['a version in another major', () => target(1, '2.0.1'), '2.0.1 is in major 2, not 1'],
    ['a label that is not semver', () => target(1, 'abc123'), "'abc123' is not semver"],
  ])('refuses %s, with its reason', (_, release, phrase) => {
    expect(release).toThrow(expect.objectContaining({
      code: 'conflict', message: expect.stringContaining(phrase), extensions: { reason: EARLIER_MAJOR_RELEASE_REASON },
    }));
  });

  const record = (expected: { versionId: string; doClasses: string[]; migrationTag: string }, next = { ref: 'acme', versionId: 'v1b', doClasses: ['ScopeDO', 'Extra'], migrationTag: 'v2' }) =>
    releasedEarlierMajorJson({ vertical: 'acme', earlierJson, major: 1, expected, next, at: AT });
  const AT = '2026-12-01T10:00:00.000Z';

  it('moves that major\'s version, class set and tag and records the release, keeping its script, its end and every other major', () => {
    expect(JSON.parse(record({ versionId: 'v1', doClasses: ['ScopeDO'], migrationTag: 'v1' }))).toEqual([
      { ...one, versionId: 'v1b', doClasses: ['ScopeDO', 'Extra'], migrationTag: 'v2', released: { fromVersionId: 'v1', at: AT } },
      two,
    ]);
  });

  it('keeps the release it had when the serve names the version the script already runs', () => {
    const had = { ...one, released: { fromVersionId: 'v0', at: '2026-11-20T00:00:00.000Z' } };
    const json = releasedEarlierMajorJson({
      vertical: 'acme', earlierJson: JSON.stringify([had, two]), major: 1, at: AT,
      expected: { versionId: 'v1', doClasses: ['ScopeDO'], migrationTag: 'v1' },
      next: { ref: 'acme', versionId: 'v1', doClasses: ['ScopeDO', 'Extra'], migrationTag: 'v2' },
    });
    expect(JSON.parse(json)[0].released).toEqual(had.released);
  });

  it.each([
    ['another version', { versionId: 'v0', doClasses: ['ScopeDO'], migrationTag: 'v1' }, undefined, 'record changed'],
    ['another class set', { versionId: 'v1', doClasses: [], migrationTag: 'v1' }, undefined, 'record changed'],
    ['another tag', { versionId: 'v1', doClasses: ['ScopeDO'], migrationTag: 'v9' }, undefined, 'record changed'],
    ['another script', { versionId: 'v1', doClasses: ['ScopeDO'], migrationTag: 'v1' }, { ref: 'acme_m2', versionId: 'v1b', doClasses: ['ScopeDO'], migrationTag: 'v1' }, "served from 'acme'"],
  ])('refuses a record over %s than the release read', (_, expected, next, phrase) => {
    expect(() => record(expected, next)).toThrow(expect.objectContaining({ code: 'precondition_failed', message: expect.stringContaining(phrase) }));
  });

  it('refuses a record for a major it does not serve', () => {
    expect(() => releasedEarlierMajorJson({
      vertical: 'acme', earlierJson: null, major: 1, at: '2026-12-01T10:00:00.000Z',
      expected: { versionId: 'v1', doClasses: [], migrationTag: 'v1' },
      next: { ref: 'acme', versionId: 'v1b', doClasses: [], migrationTag: 'v1' },
    })).toThrow(expect.objectContaining({ code: 'precondition_failed' }));
  });
});
