import { describe, expect, it } from 'vitest';
import { judgeMoveSeal, moveSealInForce, type MoveSeal, type MoveSealCall } from '../src/index.js';

/** What a store answers a move that holds it still (`judgeMoveSeal`), and what it is left with. */
describe('a store held still for a move', () => {
  const store = { loadStamp: 'l1', revision: '7' };
  const seal: MoveSealCall = { act: 'seal', moveId: 'm1', ms: 100, expect: store };
  const hold: MoveSealCall = { act: 'hold', moveId: 'm1', ms: 100, expect: { loadStamp: 'l1' } };
  const source: MoveSeal = { moveId: 'm1', side: 'source', loadStamp: 'l1', until: 1_100 };
  const other: MoveSeal = { ...source, moveId: 'm2' };
  const left: MoveSeal = { ...source, left: true };
  const changed = { refused: 'changed' };

  it.each<[string, MoveSeal | null, MoveSealCall, unknown]>([
    ['seals what the move read', null, seal, { seal: source }],
    ['seals again for the same move', source, seal, { seal: source }],
    ['does not seal a store written to since', null, { ...seal, expect: { ...store, revision: '6' } }, changed],
    ['does not seal a store loaded since', null, { ...seal, expect: { ...store, loadStamp: 'l0' } }, changed],
    ['holds its own load, whatever was written on it', null, hold, { seal: { ...source, side: 'target' } }],
    ["does not hold another move's load", null, { ...hold, expect: { loadStamp: 'l0' } }, changed],
    ['is busy while another move has it', other, seal, { refused: 'busy' }],
    ["takes a move after another's time ran out", { ...other, until: 1_000 }, seal, { seal: source }],
    ['is let go by its own move', source, { act: 'release', moveId: 'm1' }, { seal: null }],
    ['is not let go by another', source, { act: 'release', moveId: 'm2' }, changed],
    ['stands for good once its scope has left', source, { act: 'leave', moveId: 'm1' }, { seal: left }],
    ['stands for good though its time ran out first', { ...source, until: 1_000 }, { act: 'leave', moveId: 'm1' }, { seal: { ...left, until: 1_000 } }],
    ['is not let go once its scope has left', left, { act: 'release', moveId: 'm1' }, changed],
    ['opens for the move that left it', left, { act: 'open', moveId: 'm1' }, { seal: null }],
    ['says which move left it, and stands', left, { act: 'open', moveId: null }, { refused: 'changed', left: 'm1' }],
    ['does not open for another move', left, { act: 'open', moveId: 'm2' }, { refused: 'changed', left: 'm1' }],
    ['has nothing to open while it is only sealed', source, { act: 'open', moveId: 'm1' }, changed],
    ['is not sealed again once its scope has left', left, { ...seal, moveId: 'm3' }, changed],
  ])('%s', (_what, held, call, answer) => {
    expect(judgeMoveSeal(held, store, call, 1_000)).toEqual(answer);
  });

  // A store that a move loaded and nobody is served from yet (`MoveAwaits`).
  const shut = { ...store, awaits: 'm1' };
  const target: MoveSeal = { ...source, side: 'target' };
  it.each<[string, MoveSeal | null, MoveSealCall, unknown]>([
    ['opens for the move it awaits, and that move holds it no longer', target, { act: 'open', moveId: 'm1' }, { seal: null, opened: true }],
    ["opens under another move's hold, which stays", { ...target, moveId: 'm2' }, { act: 'open', moveId: 'm1' }, { seal: { ...target, moveId: 'm2' }, opened: true }],
    ['says which move it awaits, and stays shut', target, { act: 'open', moveId: null }, { refused: 'changed', left: 'm1' }],
    ['does not open for another move', null, { act: 'open', moveId: 'm2' }, { refused: 'changed', left: 'm1' }],
    ['is let go by its move and stays shut', target, { act: 'release', moveId: 'm1' }, { seal: null }],
    ['is held by its move and stays shut', null, hold, { seal: target }],
    ['is the source of no move', null, { ...seal, moveId: 'm2' }, changed],
  ])('that awaits its move %s', (_what, held, call, answer) => {
    expect(judgeMoveSeal(held, shut, call, 1_000)).toEqual(answer);
  });

  it('holds until its time and no longer, and one the scope left for good', () => {
    expect([1_099, 1_100].map((now) => moveSealInForce(source, now))).toEqual([source, null]);
    expect(moveSealInForce(left, 9_999_999)).toBe(left);
  });
});
