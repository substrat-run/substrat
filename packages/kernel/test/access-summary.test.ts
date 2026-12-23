import { describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { ACCESS_SUMMARY_KEEP_MS, ACCESS_SUMMARY_KEEP_READS } from '../src/access-summary.js';
import { AccessSummarySlot, openAccessSummary, ulid, type KeptAccessSummary } from '../src/index.js';

const actor = platformActorId.parse(ulid());

/** K-73: how far a pass's kept copy may fall behind what it read. */
describe('the kept copy of an open summary', () => {
  const opened = (keep: (s: KeptAccessSummary) => Promise<void>, dropped: string[] = []) => {
    const slot = new AccessSummarySlot({ keep, drop: async (id) => void dropped.push(id), unfinished: async () => [] });
    slot.current = openAccessSummary(null, actor, '2026-01-01T00:00:00.000Z', 'S');
    return slot;
  };
  const read = (slot: AccessSummarySlot, times = 1) => {
    for (let i = 0; i < times; i += 1) slot.current!.add('getTenant', {}, 1);
  };

  it('is written every so many reads, or at a read this long after the last', async () => {
    const kept: number[] = [];
    const slot = opened(async (s) => void kept.push(s.resultCount));
    await slot.keep(0, true);
    read(slot, ACCESS_SUMMARY_KEEP_READS - 1);
    await slot.keep(1);
    expect(kept).toEqual([0]);
    read(slot);
    await slot.keep(2);
    expect(kept).toEqual([0, ACCESS_SUMMARY_KEEP_READS]);
    await slot.keep(2 + ACCESS_SUMMARY_KEEP_MS); // nothing read since
    read(slot);
    await slot.keep(2 + ACCESS_SUMMARY_KEEP_MS);
    expect(kept).toEqual([0, ACCESS_SUMMARY_KEEP_READS, ACCESS_SUMMARY_KEEP_READS + 1]);
  });

  it('is dropped only after a write of it still under way, which would bring it back', async () => {
    const order: string[] = [];
    let land!: () => void;
    const slot = opened(() => new Promise<void>((r) => { land = () => { order.push('kept'); r(); }; }), order);
    const keeping = slot.keep(0, true);
    const dropping = slot.drop('S');
    await Promise.resolve();
    expect(order).toEqual([]);
    land();
    await Promise.all([keeping, dropping]);
    expect(order).toEqual(['kept', 'S']);
  });
});
