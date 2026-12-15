import { expect, it } from 'vitest';
import { READ_TOGETHER_LIMITS, runReadsTogether, type ReadTogetherDoor } from '../src/read-together.js';

it('ends the row allowance somewhere new for each batch, from half of it to all of it', async () => {
  const batch = async () => {
    let rows = 0;
    const door: ReadTogetherDoor = {
      discard: (fn) => fn(),
      run: async () => ({ entries: [++rows], nextCursor: 'more' }),
      rowsRead: () => rows,
      rowsChanged: () => 0,
    };
    const { answers } = await runReadsTogether(door, [{ id: 'a', operation: 'x/list', input: {}, pages: 50 }], { ...READ_TOGETHER_LIMITS, rows: 40 });
    expect(answers).toEqual([{ id: 'a', alone: true }]);
    return rows;
  };
  const ends: number[] = [];
  for (let i = 0; i < 400; i++) ends.push(await batch());
  expect(Math.min(...ends)).toBeGreaterThanOrEqual(20);
  expect(Math.max(...ends)).toBeLessThanOrEqual(40);
  expect(new Set(ends).size).toBeGreaterThan(10);
});
