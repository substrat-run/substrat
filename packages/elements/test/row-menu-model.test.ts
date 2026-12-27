import { describe, expect, it } from 'vitest';
import type { RowAction } from '../src/entity-table-model.js';
import { LONG_PRESS_SLOP, LongPress, isOffered, keepsNativeMenu, menuEntries, placeMenu } from '../src/row-menu-model.js';

interface Row {
  id: string;
}
const act = (id: string, extra: Partial<RowAction<Row>> = {}): RowAction<Row> => ({ id, label: id, run: async () => undefined, ...extra });
const a = { id: 'a' };
const b = { id: 'b' };

describe('which actions a row’s menu offers', () => {
  it('offers every action with no allowed(), and leaves out one that says no — not greyed', () => {
    const entries = menuEntries([act('open'), act('edit', { allowed: (r) => r.id !== 'a' })], null, a, [], false);
    expect(entries.map((e) => e.action.id)).toEqual(['open']);
    expect(menuEntries([act('edit', { allowed: (r) => r.id !== 'a' })], null, b, [], false).map((e) => e.action.id)).toEqual(['edit']);
  });

  it('treats an allowed() that throws, answers a promise or answers anything but true as not offered, and still answers', () => {
    const actions = [
      act('throws', { allowed: () => { throw new Error('x'); } }),
      act('promise', { allowed: (() => Promise.resolve(true)) as unknown as (r: Row) => boolean }),
      act('truthy', { allowed: (() => 1) as unknown as (r: Row) => boolean }),
      act('ok', { allowed: () => true }),
    ];
    expect(menuEntries(actions, null, a, [], false).map((e) => e.action.id)).toEqual(['ok']);
  });

  it('leaves out an allowed() that answers a rejected promise, and the rejection lands nowhere', async () => {
    const seen: unknown[] = [];
    const listener = (reason: unknown) => seen.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const entries = menuEntries([act('rejects', { allowed: (() => Promise.reject(new Error('x'))) as unknown as (r: Row) => boolean }), act('plain')], null, a, [], false);
      expect(entries.map((e) => e.action.id)).toEqual(['plain']);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(seen).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('leaves out an action the row refused since the last read', () => {
    const refused = (x: RowAction<Row>, r: Row) => x.id === 'edit' && r.id === 'a';
    expect(menuEntries([act('edit'), act('open')], null, a, [], false, refused).map((e) => e.action.id)).toEqual(['open']);
    expect(isOffered(act('edit'), [b], refused)).toBe(true);
  });

  it('offers a selection’s bulk actions only if allowed for every selected row', () => {
    const actions = [act('archive', { bulk: true, allowed: (r) => r.id !== 'b' }), act('tag', { bulk: true }), act('edit')];
    expect(menuEntries(actions, null, a, [a, b], true).map((e) => [e.action.id, e.bulk])).toEqual([['tag', true]]);
    expect(menuEntries(actions, null, a, [a], true).map((e) => e.action.id)).toEqual(['archive', 'tag', 'edit']);
    expect(menuEntries(actions, null, a, [b, a], false).map((e) => e.action.id)).toEqual(['archive', 'tag', 'edit']);
  });

  it('honours the views an action is offered in', () => {
    expect(menuEntries([act('restore', { views: ['trash'] }), act('open')], 'open', a, [], false).map((e) => e.action.id)).toEqual(['open']);
  });
});

describe('when the browser’s own menu opens', () => {
  const base = { enabled: true, onLinkOrControl: false, selectedTextInRow: false, shift: false, offered: 2 };
  it('only when nothing says otherwise does the row menu replace it', () => {
    expect(keepsNativeMenu(base)).toBe(false);
    for (const change of [{ enabled: false }, { onLinkOrControl: true }, { selectedTextInRow: true }, { shift: true }, { offered: 0 }]) expect(keepsNativeMenu({ ...base, ...change })).toBe(true);
  });
});

describe('where the menu goes', () => {
  it('stays where asked if it fits, and is pulled back inside the viewport if not', () => {
    const size = { width: 200, height: 100 };
    const view = { width: 800, height: 600 };
    expect(placeMenu({ x: 50, y: 60 }, size, view)).toEqual({ x: 50, y: 60 });
    expect(placeMenu({ x: 790, y: 590 }, size, view)).toEqual({ x: 596, y: 496 });
    expect(placeMenu({ x: -5, y: -5 }, size, view)).toEqual({ x: 4, y: 4 });
    expect(placeMenu({ x: 10, y: 10 }, { width: 900, height: 700 }, view)).toEqual({ x: 4, y: 4 });
  });
});

describe('a long press', () => {
  const rig = () => {
    const pending = new Map<number, () => void>();
    let n = 0;
    const timers = { set: (fn: () => void) => (pending.set(++n, fn), n), clear: (h: unknown) => void pending.delete(h as number) };
    return { pending, press: new LongPress(500, timers), tick: () => [...pending.values()].forEach((fn) => fn()) };
  };

  it('fires once at the place it began, after the time', () => {
    const { press, tick } = rig();
    const fired: Array<[number, number]> = [];
    press.start(10, 20, (x, y) => fired.push([x, y]));
    expect(press.pending).toBe(true);
    press.move(10 + LONG_PRESS_SLOP, 20);
    tick();
    expect(fired).toEqual([[10, 20]]);
    expect(press.pending).toBe(false);
  });

  it('is cancelled by a move past the slop (a scroll), or by ending', () => {
    const r = rig();
    const fired: number[] = [];
    r.press.start(0, 0, () => fired.push(1));
    expect(r.press.move(0, LONG_PRESS_SLOP + 1)).toBe(true);
    r.tick();
    r.press.start(0, 0, () => fired.push(2));
    r.press.cancel();
    r.tick();
    expect(fired).toEqual([]);
  });
});
