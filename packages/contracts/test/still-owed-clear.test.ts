import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { stillOwedIsClear, subjectShredStillOwed, type SubjectShredStillOwed } from '../src/control-plane.js';

/**
 * #5537: an erasure's status says `done` only through `stillOwedIsClear`, which judges every field of
 * `subjectShredStillOwed`. Each field is set alone, as the schema declares it, so a field added to the schema is held
 * here with no change to this test, and one of a shape this test does not know fails until it is taught.
 */
const sampleOf = (schema: z.ZodType): unknown => {
  const def = (schema as unknown as { _zod: { def: { type: string; innerType?: z.ZodType } } })._zod.def;
  if (def.type === 'optional') return sampleOf(def.innerType!);
  if (def.type === 'array') return [{}];
  if (def.type === 'string') return 'unread';
  throw new Error(`still-owed field of type ${def.type}: teach this test what a present value of it is`);
};

describe('stillOwedIsClear (#5537)', () => {
  const empty: SubjectShredStillOwed = { forks: [], dependents: [] };

  it('is clear with nothing owed, and the empty lists clear too', () => {
    expect(stillOwedIsClear(empty)).toBe(true);
    expect(stillOwedIsClear({ ...empty, ownData: [], unconfirmed: [], notReached: [], stranded: [] })).toBe(true);
  });

  it.each(Object.entries(subjectShredStillOwed.shape))('is open while %s is present', (key, schema) => {
    expect(stillOwedIsClear({ ...empty, [key]: sampleOf(schema as z.ZodType) } as SubjectShredStillOwed)).toBe(false);
  });

  it('is open on a field the schema does not name yet', () => {
    expect(stillOwedIsClear({ ...empty, later: ['x'] } as SubjectShredStillOwed)).toBe(false);
  });
});
