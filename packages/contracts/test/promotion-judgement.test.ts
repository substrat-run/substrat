import { describe, expect, it } from 'vitest';
import { promotionNeeds, storeClassDiff, storeClassNotes } from '../src/index.js';

/** The one rule the promote gate and every review of it judge by, and the class changes it covers. */
const version = (id: string, permissionDigest = 'p', migrationDigest = 'm') => ({ id, permissionDigest, migrationDigest });
const text = (...args: Parameters<typeof storeClassNotes>) => storeClassNotes(...args).map((n) => n.text).join('\n');

describe('promotionNeeds', () => {
  it.each([
    ['nothing serves', null, version('b', 'x', 'y'), false, false],
    ['the same version', version('b', 'x', 'y'), version('b'), false, false],
    ['equal digests', version('a'), version('b'), false, false],
    ['the permission digest moved', version('a'), version('b', 'x'), true, false],
    ['the migration digest moved', version('a'), version('b', 'p', 'y'), false, true],
  ])('%s', (_, base, incoming, permissionChange, migrationChange) => {
    expect(promotionNeeds(base, incoming)).toEqual({ permissionChange, migrationChange });
  });
});

describe('the Durable Object classes of a review', () => {
  it('names each class, and says it cannot be taken back', () => {
    const notes = storeClassNotes(storeClassDiff(['ScopeDO', 'OldDO'], ['ScopeDO', 'NewDO']), true);
    expect(notes.map((n) => [n.kind, n.className])).toEqual([['added', 'NewDO'], ['removed', 'OldDO']]);
    expect(notes[0]!.text).toContain('cannot be taken back once it has been served');
    expect(notes[1]!.text).toContain('stays on the app');
  });

  it('a removed supervisor class says scopes in facets would stop answering, not that it is harmless', () => {
    const [note] = storeClassNotes(storeClassDiff(['ScopeDO', 'SupervisedScopeDO'], ['ScopeDO']), true);
    expect(note!.text).toContain('cannot serve scopes that live in facets');
    expect(note!.text).toContain('refused');
    expect(note!.text).not.toContain('stays on the app');
  });

  it.each([
    ['the serving version recorded none', storeClassDiff(null, ['A'])],
    ['the incoming version recorded none', storeClassDiff(['A'], null)],
    ['neither recorded any', storeClassDiff(null, null)],
    ['the control plane does not report them', undefined],
  ])('%s: not known, whatever else is shown', (_, classes) => {
    expect(text(classes, false)).toContain('Durable Object classes: not known.');
  });

  it.each([
    ['new', /starts empty for the installs already here\. Nobody signed in before is known in it; the version it replaces uses ConfigDO and this one does not\. .*save Identity in the dashboard for each install.*does not bring back its owner/],
    ['returning', /holds what an earlier version left there.*save Identity/],
    ['left', /nobody can sign in with the records it has; the version it replaces uses ConfigDO/],
  ] as const)('says where sign-in goes when only one of the two versions uses the sign-in store: %s', (store, said) => {
    expect(text({ known: true, added: [], removed: [], relisted: false, signIn: { store, dropped: ['ConfigDO'] } }, false)).toMatch(said);
  });

  it('is empty only when nothing is left to explain', () => {
    const same = storeClassDiff(['A'], ['A']);
    expect(storeClassNotes(same, false)).toEqual([]);
    expect(text(same, true)).toContain('The migration digest changed');
    expect(text(storeClassDiff(['A', 'B'], ['B', 'A']), true)).toContain('another order');
  });

  it('a class name cannot forge a line', () => {
    expect(text(storeClassDiff([], ['A\n+ forged']), false)).not.toContain('\n');
  });
});
