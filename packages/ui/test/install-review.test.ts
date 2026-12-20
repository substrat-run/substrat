import { describe, expect, it } from 'vitest';
import { installReviewSections, type InstallReviewInput, type ShownReview } from '../src/install-review';

/**
 * What a person reads before they confirm an install. A field the plane could not read, or a
 * loss of data, shown as nothing would be a confirmation of something nobody saw.
 */

const review = (over: Partial<ShownReview> = {}): ShownReview => ({
  vertical: 'acme/board',
  version: { versionId: 'v2', version: '1.1.0' },
  permissions: {
    permissions: [{ key: 'board:read', description: 'See the board' }, { key: 'board:write', description: 'Move an order' }],
    roles: [{ key: 'owner', permissions: ['board:read', 'board:write'] }, { key: 'viewer', permissions: ['board:read'] }],
  },
  ownerGrants: ['board:write'],
  migrations: [{ moduleId: '@acme/board', version: '0001-init' }],
  apps: { declared: true, named: [{ app: 'acme/shop', via: ['calls'] }] },
  outbound: [],
  unreadable: [],
  ...over,
});
const asked = (over: Partial<InstallReviewInput> = {}): InstallReviewInput => ({ review: review(), replaces: null, entitlements: [], ...over });
const section = (answer: InstallReviewInput, title: RegExp) => installReviewSections(answer).find((s) => title.test(s.title))?.lines;

describe('the install review a person confirms', () => {
  it('says in the plugin’s own words who can do what, what its owner gets, what it uses and that it reaches nothing', () => {
    expect(section(asked(), /people can do/)).toEqual([{ text: 'See the board (owner, viewer)' }, { text: 'Move an order (owner)' }]);
    expect(section(asked(), /as its owner/)).toEqual([{ text: 'Move an order' }]);
    expect(section(asked(), /Which apps/)).toEqual([{ text: 'acme/shop' }]);
    expect(section(asked(), /reaches outside/)).toEqual([{ text: 'Nothing.' }]);
    expect(section(asked(), /switches on/)).toBeUndefined();
  });

  it('never shows what could not be read, or was never stated, as nothing', () => {
    const answer = asked({ review: review({ permissions: null, migrations: null, outbound: null, unreadable: ['connectors'] }), entitlements: ['model:strong'] });
    for (const title of [/people can do/, /stored data/, /reaches outside/]) {
      expect(section(answer, title)).toEqual([expect.objectContaining({ warn: true })]);
    }
    expect(section(answer, /could not be shown/)).toEqual([{ text: 'Which services it connects to', warn: true }]);
    // An unreadable field arrives as null, as one that declares none does.
    const lost = asked({ review: review({ ownerGrants: null, apps: { declared: false, named: [] }, unreadable: ['manifest'] }) });
    for (const title of [/as its owner/, /Which apps/]) expect(section(lost, title)).toEqual([expect.objectContaining({ warn: true })]);
    expect(section(asked({ review: review({ ownerGrants: null }) }), /as its owner/)).toEqual([{ text: 'Nothing.' }]);
    expect(section(answer, /switches on/)).toEqual([{ text: 'model:strong' }]);
  });

  it('names a connector that reaches whatever address is typed in, which no listed host shows (D-98)', () => {
    const fields = [{ reaches: true as const }, {}];
    expect(section(asked({ review: review({ connectors: [{ label: 'Own storage', description: '', fields }, { label: 'DocBox', description: '', fields: [{}] }] }) }), /reaches outside/)).toEqual([
      { text: 'Own storage, once somebody connects it.' },
      { text: 'For Own storage, the server whose address the person connecting types in.' },
      { text: 'DocBox, once somebody connects it.' },
    ]);
  });

  it('marks what is new and what is gone against the version it replaces, and names each loss of data', () => {
    const answer = asked({
      replaces: review({ outbound: ['old.example'], permissions: { permissions: [{ key: 'board:read', description: 'See the board' }], roles: [{ key: 'owner', permissions: ['board:read'] }, { key: 'viewer', permissions: ['board:read'] }] } }),
      review: review({ outbound: ['new.example'], migrations: [{ moduleId: '@acme/board', version: '0002-drop', discards: { notes: 'no longer used' } }] }),
    });
    expect(section(answer, /reaches outside/)).toEqual([{ text: 'new.example', change: 'new' }, { text: 'old.example', change: 'gone' }]);
    expect(section(answer, /people can do/)).toEqual([{ text: 'See the board (owner, viewer)' }, { text: 'Move an order (owner)', change: 'new' }]);
    // The earlier migration stays applied, so it is not shown as gone.
    expect(section(answer, /stored data/)).toEqual([
      { text: '@acme/board 0002-drop', change: 'new' },
      { text: 'Deletes notes: no longer used', warn: true, change: 'new' },
    ]);
  });
});
