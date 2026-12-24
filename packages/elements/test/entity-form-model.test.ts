import { describe, expect, it } from 'vitest';
import { EntityFormModel, draftOf, errorsByField, issuesOf, payloadOf, problemOf, type FieldSpec, type FormState } from '../src/entity-form-model.js';

const FIELDS: FieldSpec[] = [
  { key: 'title', label: 'Title', required: true },
  { key: 'notes', label: 'Notes', kind: 'longtext' },
  { key: 'estimate', label: 'Estimate', kind: 'number', nullable: true },
  { key: 'price', label: 'Price', kind: 'money' },
  { key: 'done', label: 'Done', kind: 'boolean' },
  { key: 'due', label: 'Due', kind: 'date', nullable: true },
  { key: 'list', label: 'List', kind: 'reference', required: true },
];

const apiError = (status: number, body: unknown = {}) => Object.assign(new Error(`HTTP ${status}`), { status, body });

function make(over: Partial<ConstructorParameters<typeof EntityFormModel>[1]> = {}, values?: Record<string, unknown>) {
  const seen: FormState[] = [];
  const saved: Record<string, unknown>[] = [];
  const model = new EntityFormModel(FIELDS, { save: async (payload) => void saved.push(payload), ...over }, (state) => seen.push(state), values);
  return { model, seen, saved };
}

describe('the draft and the payload', () => {
  it('shows a null as an empty box and a boolean as itself', () => {
    expect(draftOf(FIELDS, { title: 'A', estimate: null, done: 1, due: '2026-03-04', price: '12.50' })).toMatchObject({
      title: 'A', estimate: '', done: true, due: '2026-03-04', price: '12.50', notes: '', list: '',
    });
  });

  it('sends a number as a number, money as the decimal string, and a cleared nullable field as null', () => {
    const draft = { ...draftOf(FIELDS, {}), title: 'T', estimate: '3.5', price: ' 10.10 ', list: 'l1', due: '' };
    expect(payloadOf(FIELDS, draft)).toEqual({ title: 'T', notes: '', estimate: 3.5, price: '10.10', done: false, due: null, list: 'l1' });
  });

  it('leaves out an empty optional field that is not text, so a create takes the server default', () => {
    expect(payloadOf(FIELDS, { ...draftOf(FIELDS, {}), title: 'T', list: 'l', price: '' })).not.toHaveProperty('price');
  });

  it('on an edit sends only what changed', () => {
    const base = { title: 'A', notes: '', estimate: null, price: '1', done: false, due: null, list: 'l1' };
    const draft = { ...draftOf(FIELDS, base), title: 'B' };
    expect(payloadOf(FIELDS, draft, base)).toEqual({ title: 'B' });
  });
});

describe('what the server says', () => {
  it('reads the status and the field issues from an api error body, a problem or a bare error', () => {
    expect(problemOf(apiError(400, { errors: [{ path: 'title', message: 'too long' }] }))).toMatchObject({ status: 400, issues: [{ path: 'title', message: 'too long' }] });
    expect(problemOf({ status: 422, errors: [{ path: 'a', message: 'm' }], message: 'x' })).toMatchObject({ status: 422, issues: [{ path: 'a', message: 'm' }] });
    expect(problemOf(new Error('boom'))).toEqual({ status: undefined, message: 'boom', issues: [] });
  });

  it('puts an issue on its field, by the first segment of its path, and the rest on the form', () => {
    const { fields, form } = errorsByField(FIELDS, [
      { path: 'title', message: 'too long' },
      { path: 'title', message: 'second' },
      { path: 'estimate.0', message: 'nested' },
      { path: '', message: 'the whole input' },
      { path: 'nosuch', message: 'unknown' },
    ]);
    expect(fields).toEqual({ title: 'too long', estimate: 'nested' });
    expect(form).toEqual(['the whole input', 'nosuch: unknown']);
    expect(issuesOf({ errors: 'no' })).toEqual([]);
  });
});

describe('saving', () => {
  it('refuses a missing required field and a bad number without calling save', async () => {
    const { model, saved } = make();
    model.change('estimate', 'abc');
    await model.submit();
    expect(saved).toEqual([]);
    expect(model.state.errors).toEqual({ title: 'required', list: 'required', estimate: 'number' });
    expect(model.state.phase).toBe('editing');
  });

  it('clears a field\'s error as soon as that field is edited', async () => {
    const { model } = make();
    await model.submit();
    model.change('title', 'x');
    expect(model.state.errors).not.toHaveProperty('title');
    expect(model.state.errors).toHaveProperty('list');
  });

  it('saves once while a save is in flight, then reports saved and takes the draft as the new base', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls: unknown[] = [];
    const { model } = make({ save: async (p) => (calls.push(p), gate) });
    model.change('title', 'T');
    model.change('list', 'l1');
    const first = model.submit();
    const second = model.submit();
    expect(model.state.phase).toBe('saving');
    release();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
    expect(model.state.phase).toBe('saved');
    expect(model.state.dirty).toBe(false);
  });

  it('maps a 400 onto its fields and keeps the draft', async () => {
    const { model } = make({ save: async () => { throw apiError(400, { errors: [{ path: 'title', message: 'already taken' }, { path: '', message: 'try again' }] }); } });
    model.change('title', 'T');
    model.change('list', 'l1');
    await model.submit();
    expect(model.state).toMatchObject({ phase: 'editing', errors: { title: 'already taken' }, formError: 'try again' });
    expect(model.state.draft.title).toBe('T');
  });

  it('says a 403 is a wall rather than a failure, and shows any other error as the form\'s', async () => {
    const wall = make({ save: async () => { throw apiError(403); } });
    wall.model.change('title', 'T'); wall.model.change('list', 'l');
    await wall.model.submit();
    expect(wall.model.state).toMatchObject({ phase: 'editing', forbidden: true, formError: null });
    const down = make({ save: async () => { throw new Error('offline'); } });
    down.model.change('title', 'T'); down.model.change('list', 'l');
    await down.model.submit();
    expect(down.model.state).toMatchObject({ forbidden: false, formError: 'offline' });
  });
});

describe('a conflict (412)', () => {
  const stored = { title: 'A', notes: '', estimate: null, price: '1', done: false, due: null, list: 'l1' };

  it('stops in conflict, keeps the person\'s edits, and takes the latest on reload without losing them', async () => {
    let fail = true;
    const latest = { ...stored, title: 'changed by someone', notes: 'theirs' };
    const sent: Record<string, unknown>[] = [];
    const { model } = make({
      save: async (p) => { sent.push(p); if (fail) throw apiError(412); },
      load: async () => latest,
    }, stored);
    model.change('title', 'mine');
    await model.submit();
    expect(model.state.phase).toBe('conflict');
    fail = false;
    await model.reload();
    // Their edit to notes arrives; my edit to title stays and is flagged as moved under me.
    expect(model.state.phase).toBe('editing');
    expect(model.state.draft).toMatchObject({ title: 'mine', notes: 'theirs' });
    expect(model.state.movedUnder).toEqual(['title']);
    await model.submit();
    expect(sent.at(-1)).toEqual({ title: 'mine' });
    expect(model.state.phase).toBe('saved');
  });

  it('can discard the edits for the latest values', async () => {
    const { model } = make({ save: async () => { throw apiError(412); }, load: async () => ({ ...stored, title: 'theirs' }) }, stored);
    model.change('title', 'mine');
    await model.submit();
    await model.reload({ keepMine: false });
    expect(model.state).toMatchObject({ phase: 'editing', dirty: false, movedUnder: [] });
    expect(model.state.draft.title).toBe('theirs');
  });

  it('stays in conflict with a message when the reload itself fails', async () => {
    const { model } = make({ save: async () => { throw apiError(412); }, load: async () => { throw new Error('gone'); } }, stored);
    model.change('title', 'mine');
    await model.submit();
    await model.reload();
    expect(model.state).toMatchObject({ phase: 'conflict', formError: 'gone' });
  });
});

describe('clear', () => {
  it('empties the boxes for the next row and still says it saved', async () => {
    const { model } = make();
    model.change('title', 'T');
    model.change('list', 'l');
    await model.submit();
    model.clear();
    expect(model.state).toMatchObject({ phase: 'saved', dirty: false });
    expect(model.state.draft).toMatchObject({ title: '', list: '' });
  });
});

describe('an edit', () => {
  const stored = { title: 'A', notes: '', estimate: 4, price: '1', done: false, due: null, list: 'l1' };

  it('refuses to empty a non-nullable number instead of leaving it out and saying saved', async () => {
    const { model, saved } = make({}, stored);
    model.change('price', '');
    await model.submit();
    expect(saved).toEqual([]);
    expect(model.state).toMatchObject({ phase: 'editing', errors: { price: 'clear' } });
    // a nullable one may be emptied: it is sent as null
    model.change('price', '1');
    model.change('estimate', '');
    await model.submit();
    expect(saved).toEqual([{ estimate: null }]);
  });

  it('does not write when nothing changed', async () => {
    const { model, saved } = make({}, stored);
    await model.submit();
    expect(saved).toEqual([]);
  });

  it('rebases onto new values without losing what was typed', () => {
    const { model } = make({}, stored);
    model.change('title', 'mine');
    model.rebase({ ...stored, notes: 'theirs', title: 'theirs too' });
    expect(model.state.draft).toMatchObject({ title: 'mine', notes: 'theirs' });
    expect(model.state.movedUnder).toEqual(['title']);
  });
});
