import { describe, expect, it } from 'vitest';
import { SHRED_UNCONFIRMED_NEXT, shredStillOwedNoteOf, shredUnconfirmedAppOf, type SubjectShredStillOwed } from '../src/control-plane.js';
import { DIRECTORY_RECORDS_NOTE, LAKE_CLEAR_COPY_NOTE, erasureRemainderFields, notDeclaredOf, notDeclaredWords, OTHER_EVENTS_NOTE, PLATFORM_RECORDS_KEPT_NOTE, TABLES_NOT_RECORDED_NOTE, TABLES_NOT_SAID_NOTE, shredStatusNoteOf, type ErasureRemainder, type ModuleDeclarations, type UndeclaredTables } from '../src/index.js';

const one = (files: number | null, total: number, outside: number | null): ErasureRemainder => ({
  attachmentsOnReached: [{ module: 'm', entityType: 'card', mode: 'blank', files }],
  notCounted: [],
  uploaded: { total, outsideReached: outside },
  keptText: [{ module: 'm', entityType: 'card', columns: ['notes'], more: 0 }],
});

describe('a receipt remainder from the answers of every store an erasure reached', () => {
  it('takes the largest count any copy reports, so a file held by two copies is counted once', () => {
    expect(erasureRemainderFields([{ remaining: one(2, 3, 1) }, { remaining: one(1, 4, 2) }]).remaining).toEqual(one(2, 4, 2));
  });

  it('is not counted, and says so in words, when any store answers without one or with one that does not parse', () => {
    for (const answers of [[{}], [{ remaining: one(1, 1, 0) }, {}], [{ remaining: { uploaded: 'x' } }]]) {
      const fields = erasureRemainderFields(answers);
      expect(fields.remaining).toBeUndefined();
      expect(fields.remainingNotes).toEqual([
        TABLES_NOT_SAID_NOTE,
        expect.stringMatching(/^Files and kept text were not counted/),
        expect.stringMatching(/^Events recording a file added or removed, or a link to one, were not counted either/),
        PLATFORM_RECORDS_KEPT_NOTE,
        DIRECTORY_RECORDS_NOTE,
        LAKE_CLEAR_COPY_NOTE,
      ]);
    }
  });

  it('keeps a count that one copy could not make unknown', () => {
    expect(erasureRemainderFields([{ remaining: one(null, 1, null) }, { remaining: one(3, 1, 0) }]).remaining).toEqual(one(null, 1, null));
  });
});

describe('the tables a module does not declare, and what it says it keeps', () => {
  const kept = { module: 'm', entityType: 'invoice', table: 'invoices', reason: 'The law asks for it seven years.' };
  const said = (undeclaredTables: UndeclaredTables, more: Partial<ModuleDeclarations> = {}): ModuleDeclarations => ({ undeclared: [], kept: [], undeclaredTables, ...more });

  const nothing = { modules: [], tables: [] };

  it('joins every place asked, and keeps what one names whatever another leaves unsaid', () => {
    const a = said([{ module: 'm', tables: ['a', 'b'], more: 0 }], { kept: [kept], undeclared: ['@app/old'] });
    const b = said([{ module: 'm', tables: ['b', 'c'], more: 2 }, { module: 'n', tables: ['x'], more: 0 }], { kept: [kept] });
    expect(erasureRemainderFields([{ declarations: a }, { declarations: b }])).toMatchObject({
      undeclared: { modules: ['@app/old'], tables: [{ module: 'm', tables: ['a', 'b', 'c'], more: 2 }, { module: 'n', tables: ['x'], more: 0 }] }, kept: [kept],
    });
    // A place that answers nothing of it.
    const fields = erasureRemainderFields([{ declarations: a }, {}]);
    expect(fields).toMatchObject({ undeclared: { modules: ['@app/old'], tables: [{ module: 'm', tables: ['a', 'b'], more: 0 }], partly: true }, kept: [kept] });
    expect(fields.remainingNotes).toContain(TABLES_NOT_SAID_NOTE);
    expect(erasureRemainderFields([{}]).undeclared).toEqual({ ...nothing, partly: true });
    expect(erasureRemainderFields([{ declarations: said([]) }]).undeclared).toEqual(nothing);
  });

  it('keeps what each version says of one record type and one module: every table kept with its reason, and a module unsaid by one named whole', () => {
    const other = { ...kept, table: 'invoice_history', reason: 'The books are kept.' };
    const old = said([], { kept: [kept], undeclared: ['n'] });
    const now = said([{ module: 'n', tables: ['drafts'], more: 0 }], { kept: [other, kept] });
    for (const answers of [[old, now], [now, old]]) {
      const fields = erasureRemainderFields(answers.map((declarations) => ({ declarations })));
      expect(fields.kept).toHaveLength(2);
      expect(fields.kept).toEqual(expect.arrayContaining([kept, other]));
      for (const reason of ['seven years.', 'The books are kept.']) expect(fields.remainingNotes.join(' ')).toContain(reason);
      const lines = notDeclaredOf({ ...fields, unreachedEntities: [{ module: 'n', entityType: 'remark' }] });
      expect(notDeclaredWords(lines)).toBe("all of it in 'n'");
    }
  });

  it('names each on the receipt and again beside done, with the record types no erasure reaches and the copies of the scope', () => {
    const fields = erasureRemainderFields([{ remaining: { ...one(0, 0, 0), attachmentEvents: 0 }, declarations: said([{ module: 'm', tables: ['a', 'b'], more: 2 }], { kept: [kept], undeclared: ['@app/old'] }) }]);
    const note = shredStatusNoteOf({ ...fields, unreachedEntities: [{ module: 'm', entityType: 'remark' }], forks: [{ scopeId: 'f1', notDeclared: [{ module: 'p', tables: ['drafts'], more: 1, entityTypes: [] }, { module: 'q', tables: [], more: 0, entityTypes: [] }] }] });
    for (const name of ["'m' does not say whether a, b and 2 more hold people", 'What invoice holds of the person is kept: The law asks for it seven years.', "'@app/old' does not declare"]) {
      expect(fields.remainingNotes.join(' ')).toContain(name);
      expect(note).toContain(name);
    }
    expect(note).toContain("No erasure reaches the remark records of the module 'm'");
    expect(note).toContain("in the copy f1 of this scope: drafts, 1 more in 'p'; all of it in 'q'.");
    expect(note).not.toContain(TABLES_NOT_RECORDED_NOTE);
    expect(shredStatusNoteOf({ ...fields, undeclared: { ...fields.undeclared, partly: true } })).toContain(TABLES_NOT_SAID_NOTE);
  });
});

describe('the file events a remainder counts', () => {
  const none: ModuleDeclarations = { undeclared: [], undeclaredTables: [], kept: [] };
  const events = (attachmentEvents: number | null | undefined): ErasureRemainder =>
    ({ ...one(0, 0, 0), ...(attachmentEvents === undefined ? {} : { attachmentEvents }) });

  it('takes the largest count, keeps one copy\'s unknown count unknown, and is absent when any copy answered without it', () => {
    expect(erasureRemainderFields([{ remaining: events(2) }, { remaining: events(5) }]).remaining?.attachmentEvents).toBe(5);
    expect(erasureRemainderFields([{ remaining: events(2) }, { remaining: events(null) }]).remaining?.attachmentEvents).toBeNull();
    expect(erasureRemainderFields([{ remaining: events(2) }, { remaining: events(undefined) }]).remaining).not.toHaveProperty('attachmentEvents');
  });

  it('says what each kept event holds, and why a count is missing: an older app, or a count it could not make', () => {
    const notes = (n: number | null | undefined) => erasureRemainderFields([{ remaining: events(n) }]).remainingNotes;
    expect(notes(1)).toContain(
      "1 event recording a file added to or removed from the person's records, uploaded by them, or a link to one is kept. " +
        "An event recorded as the person's own data is emptied by the erasure and not counted here. Older events, and those recorded as someone else's, are kept unchanged: one recording a file added or removed holds the file's name, size, content hash and uploader " +
        "and the record it is on; one recording a link holds the record and the link's minter or revoker, and for an upload link the " +
        'file name it was minted for, if one was given. Not counted: events the scope no longer holds, copies of them outside it, ' +
        'and events that do not name the person about a record an earlier erasure deleted or on a record type named below as not counted.',
    );
    expect(notes(undefined)).toContainEqual(expect.stringMatching(/deployed before the erasure counted them\. An event recorded as the person's own data is emptied .* Push the app again/));
    expect(notes(null)).toContainEqual(expect.stringMatching(/no single-column key, or a read the count needs failed\. An event recorded as the person's own data is emptied by the erasure and not counted here\. Older events, and those recorded as someone else's, are kept unchanged/));
    // A count of none says nothing of file events; the fixed lake sentence is on every receipt.
    expect(notes(0).join(' ')).not.toMatch(/file added|link to one/);
    expect(notes(0)).toContain(LAKE_CLEAR_COPY_NOTE);
  });

  it('never leaves "no file was found" standing alone when events were counted, were not counted, or the count failed', () => {
    const empty = (attachmentEvents?: number | null): ErasureRemainder =>
      ({ ...one(0, 0, 0), attachmentsOnReached: [], keptText: [], ...(attachmentEvents === undefined ? {} : { attachmentEvents }) });
    for (const n of [3, null, undefined]) {
      const notes = erasureRemainderFields([{ remaining: empty(n), declarations: none }]).remainingNotes;
      expect(notes[0]).toMatch(/^No file and no free-text column was found/);
      expect(notes[1]).toMatch(/event/);
    }
    expect(erasureRemainderFields([{ remaining: empty(0), declarations: none }]).remainingNotes).toEqual(['No file and no free-text column was found on the records the erasure blanked or deleted.', PLATFORM_RECORDS_KEPT_NOTE, DIRECTORY_RECORDS_NOTE, LAKE_CLEAR_COPY_NOTE]);
  });

  it('always puts a note beside the status that some records are kept, and why the file events were not counted when they were not', () => {
    const done = "Done means that what the app declares for erasure and the platform's classified events are erased in this scope under this id. " +
      'Some records are kept, and an address or text about the person can be among them';
    expect(shredStatusNoteOf({ remaining: events(4), undeclared: { modules: [], tables: [] }, remainingNotes: ['x'] })).toBe(`${done}: see the receipt's remainingNotes. ${OTHER_EVENTS_NOTE}`);
    expect(shredStatusNoteOf({ remaining: events(0), undeclared: { modules: [], tables: [] }, remainingNotes: ['x'] })).toBe(`${done}: see the receipt's remainingNotes. ${OTHER_EVENTS_NOTE}`);
    expect(shredStatusNoteOf({ remaining: events(null), undeclared: { modules: [], tables: [] }, remainingNotes: ['x'] })).toMatch(/remainingNotes\. The file events the erasure keeps were not counted: the count could not be made\. An event/);
    expect(shredStatusNoteOf({ remaining: events(undefined), undeclared: { modules: [], tables: [] }, remainingNotes: ['x'] })).toMatch(/this app's version cannot count them/);
  });

  it('does not say which it was when the receipt holds no remainder at all: an app version that counts nothing, or a failed read', () => {
    const done = "Done means that what the app declares for erasure and the platform's classified events are erased in this scope under this id. " +
      'Some records are kept, and an address or text about the person can be among them';
    const why = "The file events the erasure keeps were not counted: the app's version at that erasure could not count them, " +
      'or a read the count needs failed. If the app has been pushed again since, or the read failed, erase again to count them.';
    // A receipt minted before remainingNotes existed is not pointed at them; a failed read's receipt is.
    expect(shredStatusNoteOf({})).toBe(`${done}. ${why} ${TABLES_NOT_RECORDED_NOTE} ${OTHER_EVENTS_NOTE}`);
    expect(shredStatusNoteOf({ remainingNotes: ['Files and kept text were not counted.'] })).toBe(`${done}: see the receipt's remainingNotes. ${why} ${TABLES_NOT_RECORDED_NOTE} ${OTHER_EVENTS_NOTE}`);
  });
});

describe('a done-here note', () => {
  const s1 = '01JABCDEFGHJKMNPQRSTVWXYZ0';
  const s2 = '01JABCDEFGHJKMNPQRSTVWXYZ1';
  const none: SubjectShredStillOwed = { forks: [], dependents: [] };
  const open = 'This scope is erased as far as its app declares, but the erasure is not finished: ';

  it.each<[string, SubjectShredStillOwed, string]>([
    ['forks', { ...none, forks: [s1 as never, s2 as never] }, 'it is still owed at 2 forks of this scope (forks)'],
    ['dependents', { ...none, dependents: [{ vertical: 'notes', scopeId: s1 as never }, { vertical: 'board', scopeId: s2 as never }] }, 'it is still owed at notes, board, which take their people from here (dependents)'],
    ['one dependent app', { ...none, dependents: [{ vertical: 'notes', scopeId: s1 as never }, { vertical: 'notes', scopeId: s2 as never }] }, 'it is still owed at notes, which takes its people from here (dependents)'],
    ['ownData', { ...none, ownData: [s1 as never] }, 'it is still owed at 1 other scope of the tenant (ownData)'],
    ['not-found', { ...none, unconfirmed: [s1 as never], unconfirmedApps: [shredUnconfirmedAppOf({ vertical: 'board', scopeId: s1, via: 'notes' }, 'not-found')] },
      "it is not confirmed at board: nothing was found there under the person's id (unconfirmedApps)"],
    ['own-data-unknown', { ...none, unconfirmed: [s1 as never], unconfirmedApps: [shredUnconfirmedAppOf({ vertical: 'tock', scopeId: s1 }, 'own-data-unknown')] },
      "it is not confirmed at tock: the app's own data is not known to be erased (unconfirmedApps)"],
    ['earlier-record-not-read', { ...none, unconfirmed: [s1 as never], unconfirmedApps: [shredUnconfirmedAppOf({ vertical: 'board', scopeId: s1, via: 'notes' }, 'earlier-record-not-read')] },
      'it is not confirmed at board: nothing was found there now, and an earlier find may lie beyond the records read (unconfirmedApps, recordUnread)'],
    ['an answer with the bare ids only', { ...none, unconfirmed: [s1 as never, s2 as never] }, 'it is not confirmed at 2 apps (unconfirmed)'],
    ['notReached', { ...none, notReached: [{ vertical: 'crm', scopeId: s1 as never, via: 'notes', reason: 'r' }] }, 'it did not reach crm, and nothing retries them (notReached)'],
    ['notReachedUnread', { ...none, notReachedUnread: 'x' }, "what it leaves out is not known: the tenant's installs could not be read (notReachedUnread)"],
    ['recordUnread', { ...none, recordUnread: 'x' }, 'what is left open is not known in full: the record was not read back far enough (recordUnread)'],
    ['stranded', { ...none, stranded: [{} as never, {} as never] }, 'it may still be held by 2 removed copies of this scope whose storage was left, which nothing retries (stranded)'],
    ['notDeclared', { ...none, notDeclared: [{ module: 'm', tables: ['a'], more: 0, entityTypes: [], scopeId: s1 as never }] }, "'m' has records nothing was asked about and nothing declares: declare them (a published module's come with its next version), push the app and erase again. Those in a script the app has left stay until its copy is deleted (notDeclared)"],
    ['notDeclaredUnread', { ...none, notDeclaredUnread: [s1 as never] }, 'an app version at 1 scope could not say which of its tables it does not erase or keeps: push the app and erase again (notDeclaredUnread)'],
    ['strandedUnread', { ...none, strandedUnread: 'x' }, 'whether a removed copy of this scope still holds the person is not known (strandedUnread)'],
  ])('opens with what is still open: %s', (_name, stillOwed, part) => {
    expect(shredStillOwedNoteOf(stillOwed)).toBe(`${open}${part}.`);
  });

  it('says first what is erased here and what is open, then what done here covers', () => {
    const stillOwed: SubjectShredStillOwed = { ...none, forks: [s1 as never], recordUnread: 'x' };
    const note = shredStatusNoteOf({ remaining: { ...one(0, 0, 0), attachmentEvents: 4 }, undeclared: { modules: [], tables: [] }, remainingNotes: ['x'] }, 'scope', shredStillOwedNoteOf(stillOwed));
    expect(note).toBe(`${open}it is still owed at 1 fork of this scope (forks); what is left open is not known in full: the record was not read back far enough (recordUnread). ` +
      "Done here means that what the app declares for erasure and the platform's classified events are erased in this scope under this id. " +
      "Some records are kept, and an address or text about the person can be among them: see the receipt's remainingNotes. " + OTHER_EVENTS_NOTE);
  });

  it('gives each reason its fixed next step, and keeps the via slug only where the line has one', () => {
    expect(shredUnconfirmedAppOf({ vertical: 'board', scopeId: s1, via: 'notes' }, 'not-found')).toEqual({ vertical: 'board', scopeId: s1, via: 'notes', reason: 'not-found', next: SHRED_UNCONFIRMED_NEXT['not-found'] });
    expect(shredUnconfirmedAppOf({ vertical: 'tock', scopeId: s2 }, 'own-data-unknown')).toEqual({ vertical: 'tock', scopeId: s2, reason: 'own-data-unknown', next: SHRED_UNCONFIRMED_NEXT['own-data-unknown'] });
  });
});

describe('a remainder in words', () => {
  it('counts the kept columns when none of them has a name it can carry', () => {
    const remaining: ErasureRemainder = { ...one(0, 0, 0), attachmentsOnReached: [], keptText: [{ module: 'm', entityType: 'card', columns: [], more: 2 }] };
    expect(erasureRemainderFields([{ remaining }]).remainingNotes).toContain("Text kept on the person's card records: 2 columns.");
  });
});
