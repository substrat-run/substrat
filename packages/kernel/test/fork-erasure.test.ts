import { describe, expect, it } from 'vitest';
import { FORK_NOT_SEARCHED_NOTE, forkNotesOf, forkedFromOfRows, forksReaching } from '../src/fork-erasure.js';

describe('forksReaching (#37): the copies forked from an erased scope', () => {
  it('follows a chain through a reaped scope and a deleted one, asking for each deleted scope once, and ends a loop', async () => {
    const asked: string[] = [];
    const forks = await forksReaching({
      target: 'T',
      scopes: [
        { id: 'T', forkedFrom: null, status: 'active' },
        { id: 'A', forkedFrom: 'T', status: 'archived' },
        { id: 'R', forkedFrom: 'T', status: 'reaped' }, // a link, never owed
        { id: 'B', forkedFrom: 'R', status: 'active' },
        { id: 'C', forkedFrom: 'gone', status: 'active' }, // its parent's row was deleted
        { id: 'D', forkedFrom: 'gone', status: 'suspended' },
        { id: 'L1', forkedFrom: 'L2', status: 'active' }, // a loop that never reaches T
        { id: 'L2', forkedFrom: 'L1', status: 'active' },
        { id: 'U', forkedFrom: 'X', status: 'active' },
      ],
      goneParentOf: async (id) => {
        asked.push(id);
        return id === 'gone' ? 'T' : null;
      },
    });
    expect(forks).toEqual([
      { scopeId: 'A', archived: true },
      { scopeId: 'B', archived: false },
      { scopeId: 'C', archived: false },
      { scopeId: 'D', archived: false },
    ]);
    expect(asked.sort()).toEqual(['X', 'gone']);
  });

  it('reads a deleted scope\'s forkedFrom from the first admin row naming one, and words the notes', () => {
    expect(forkedFromOfRows([{ after: { kind: 'archive' } }, { after: { forkedFrom: 'P' } }, { after: { forkedFrom: 'Q' } }])).toBe('P');
    expect(forkedFromOfRows([{ after: null }])).toBeNull();
    expect(forkNotesOf([{ scopeId: 'A', archived: false, outcome: 'erased' }])).toEqual([FORK_NOT_SEARCHED_NOTE]);
    expect(forkNotesOf([{ scopeId: 'A', archived: true, outcome: 'owed' }])[1]).toContain('the fork A is still owed');
  });
});
