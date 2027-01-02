import { expect, it } from 'vitest';
import { classifyModel } from '../src/bump.js';

const model = (entity: Record<string, unknown>) =>
  JSON.stringify({ entities: { note: { table: 'notes', fields: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, ...entity } } });

it('a claim that an entity holds no people, or keeps them, is minor and flagged for the reader, and taking it away is not', () => {
  for (const word of ['holdsNoPeople', 'keepsPeople']) {
    expect(classifyModel(model({}), model({ [word]: 'why' }))).toMatchObject({ bump: 'minor', changes: [{ flagged: true }] });
    expect(classifyModel(model({ [word]: 'why' }), model({ [word]: 'another reason' }))).toMatchObject({ bump: 'minor', changes: [{ flagged: true }] });
    expect(classifyModel(JSON.stringify({ entities: {} }), model({ [word]: 'why' })).changes.filter((c) => c.flagged).map((c) => c.path)).toEqual([`entities.note.${word}`]);
    expect(classifyModel(null, model({ [word]: 'why' })).changes.filter((c) => c.flagged).map((c) => c.path)).toEqual([`entities.note.${word}`]);
    expect(classifyModel(model({ [word]: 'why' }), model({})).changes.some((c) => c.flagged)).toBe(false);
  }
});
