import { describe, expect, it } from 'vitest';
import type { OpsFailureEntry } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { Api } from '../src/lib/api';
import { failureLink, failurePage } from '../src/lib/failure-row';

describe('failureLink', () => {
  it('tells a row from a reference, also a reference that looks like an id', () => {
    const id = ulid();
    expect(failureLink(`row/${id}`)).toEqual({ row: id });
    expect(failureLink(id)).toEqual({ reference: id });
    expect(failureLink(undefined)).toEqual({});
  });
});

describe('failurePage', () => {
  // One millisecond, so the ids differ in their last character alone.
  const ids = [1, 2, 3].map((n) => `01JZ000000000000000000000${n}`);
  const kept = (rows: string[]): Pick<Api, 'listOpsFailures'> => ({
    listOpsFailures: async ({ cursor, limit = 20 } = {}) => {
      const older = [...rows].sort().reverse().filter((id) => cursor === undefined || id < cursor);
      return { entries: older.slice(0, limit).map((id) => ({ id }) as OpsFailureEntry), nextCursor: older.length > limit ? older[limit - 1]! : null };
    },
  });
  const shown = async (rows: string[], row?: string) => {
    const page = await failurePage(kept(rows), {}, row);
    return [page.entries.map((e) => e.id), page.nextCursor];
  };

  it('answers the one row named, and no other when it is gone', async () => {
    for (const id of ids) expect(await shown(ids, id)).toEqual([[id], null]);
    expect(await shown([ids[0]!, ids[2]!], ids[1])).toEqual([[], null]);
    expect(await shown(ids)).toEqual([[...ids].reverse(), null]);
  });
});
