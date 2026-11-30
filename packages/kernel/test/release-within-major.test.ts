import { describe, expect, it } from 'vitest';
import {
  BREAKING_WITHIN_MAJOR_REASON,
  breakingWithinMajorRefusal,
  EARLIER_MAJOR_RELEASE_REASON,
  majorEndRefusal,
  majorEndsAt,
  majorOf,
  NEW_MAJOR_UNSERVED_REASON,
  releaseArtifactsOf,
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
    expect(refusal).toContain("promoting 1.4.0 over 1.3.0 of listed vertical 'acme' is refused");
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
    expect(refusal).toContain(`promoting ${head.version} over ${base.version} of listed vertical 'acme' is refused`);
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

  it('hands the classifier the recorded texts, base first', () => {
    const head = { model: null, openapi: '{"paths":{}}', permissions: '# P' };
    const { classify, calls } = ranking('none');
    judge(side('a', '1.0.0'), side('b', '1.1.0', JSON.stringify({ artifacts: head, other: 1 })), classify);
    expect(calls).toEqual([[ARTIFACTS, head]]);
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
