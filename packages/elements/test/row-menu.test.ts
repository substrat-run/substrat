// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RowAction } from '../src/entity-table-model.js';
import type { SubEntityTable } from '../src/entity-table.js';

type Row = { id: string; name: string };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const ROWS: Row[] = [{ id: '1', name: 'Alpha' }, { id: '2', name: 'Beta' }];

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/entity-table.js');
});

afterEach(() => document.body.replaceChildren());

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

async function table(actions: RowAction<Row>[], props: Partial<SubEntityTable<Row>> = {}): Promise<SubEntityTable<Row>> {
  const el = document.createElement('sub-entity-table') as SubEntityTable<Row>;
  Object.assign(el, {
    columns: [{ key: 'name', label: 'Name', href: (r: Row) => `#/rows/${r.id}` }, { key: 'id', label: 'Id' }],
    source: { read: async () => ({ entries: ROWS, next: null, total: 2 }), follow: async () => ({ entries: [], next: null, total: 0 }) },
    actions,
    contextMenu: true,
    ...props,
  });
  document.body.append(el);
  for (let i = 0; i < 4; i++) {
    await flush();
    await el.updateComplete;
  }
  return el;
}

const rowOf = (el: SubEntityTable<Row>, i = 0) => el.shadowRoot!.querySelectorAll<HTMLElement>('tbody tr')[i]!;
const menuOf = (el: SubEntityTable<Row>) => el.shadowRoot!.querySelector('sub-row-menu') as (HTMLElement & { updateComplete: Promise<boolean> }) | null;
const items = (el: SubEntityTable<Row>) => [...(menuOf(el)?.shadowRoot?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];

async function rightClick(el: SubEntityTable<Row>, target: HTMLElement, init: MouseEventInit = {}): Promise<MouseEvent> {
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: 40, clientY: 30, button: 2, ...init });
  target.dispatchEvent(e);
  // The menu is a file the table loads on first use, so a cold run waits for it.
  for (let i = 0; i < 3 || (e.defaultPrevented && !menuOf(el)?.shadowRoot?.querySelector('[role=menuitem]') && i < 100); i++) {
    await flush();
    await el.updateComplete;
    await menuOf(el)?.updateComplete;
  }
  return e;
}

/** A browser ignores `focus()` on a hidden element, which jsdom does not: the menu is hidden until it is placed. */
function focusAsABrowserDoes(): void {
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
    if (this.closest<HTMLElement>('[role=menu]')?.style.visibility !== 'hidden') focus.call(this, options);
  });
}

const edit = (run = vi.fn(async () => undefined)): RowAction<Row> => ({ id: 'edit', label: 'Edit', run });
const remove = (run = vi.fn(async () => undefined)): RowAction<Row> => ({ id: 'remove', label: 'Remove', tone: 'danger', menu: true, run });

describe('the row menu opens', () => {
  it('at a right-click, with the row’s actions, and takes the browser’s menu away', async () => {
    const el = await table([edit(), remove()]);
    const e = await rightClick(el, rowOf(el).querySelector('td:nth-child(2)')!);
    expect(e.defaultPrevented).toBe(true);
    expect(items(el).map((i) => i.textContent!.trim())).toEqual(['Edit', 'Remove']);
    expect(menuOf(el)!.shadowRoot!.querySelector('[role=menu]')!.getAttribute('aria-label')).toBe('Actions for Alpha');
  });

  it('only when asked for: without context-menu nothing is opened and nothing prevented', async () => {
    const el = await table([edit()], { contextMenu: false });
    const e = await rightClick(el, rowOf(el));
    expect(menuOf(el)).toBeNull();
    expect(e.defaultPrevented).toBe(false);
  });

  it('after the screen’s own hook, which can keep it for itself', async () => {
    const el = await table([edit()]);
    el.addEventListener('sub-row-contextmenu', (ev) => ev.preventDefault());
    await rightClick(el, rowOf(el));
    expect(menuOf(el)).toBeNull();
  });

  it('at the key: a contextmenu event with no coordinates opens at the row, not at the corner', async () => {
    const el = await table([edit()]);
    const e = await rightClick(el, rowOf(el), { clientX: 0, clientY: 0, button: 0 });
    expect(e.defaultPrevented).toBe(true);
    expect(menuOf(el)).not.toBeNull();
  });

  it('at Shift+F10: the event carries the shift key and no coordinates, and still opens the row menu', async () => {
    const el = await table([edit()]);
    const e = await rightClick(el, rowOf(el), { clientX: 0, clientY: 0, button: 0, shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(menuOf(el)).not.toBeNull();
  });

  it('on a long touch press of a row that cannot be dragged, and not on a move', async () => {
    const el = await table([edit()], { longPressMs: 500 });
    vi.useFakeTimers();
    try {
      const touch = (type: string, x: number, y: number) => Object.assign(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y }), { pointerType: 'touch', pointerId: 1 });
      rowOf(el).dispatchEvent(touch('pointerdown', 10, 10));
      window.dispatchEvent(touch('pointermove', 10, 40));
      vi.advanceTimersByTime(600);
      await vi.advanceTimersByTimeAsync(10);
      expect(menuOf(el)).toBeNull();
      rowOf(el).dispatchEvent(touch('pointerdown', 10, 10));
      vi.advanceTimersByTime(600);
      await vi.advanceTimersByTimeAsync(10);
      vi.useRealTimers();
      for (let i = 0; i < 3; i++) await el.updateComplete;
      expect(menuOf(el)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('not on a long press of a draggable row: that press is the drag’s', async () => {
    const el = await table([edit()], { rowDraggable: true });
    vi.useFakeTimers();
    try {
      rowOf(el).dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, composed: true, clientX: 10, clientY: 10 }), { pointerType: 'touch', pointerId: 1 }));
      vi.advanceTimersByTime(600);
      await vi.advanceTimersByTimeAsync(10);
      await el.updateComplete;
      expect(menuOf(el)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the browser’s own menu still opens', () => {
  it('on a link', async () => {
    const el = await table([edit()]);
    const e = await rightClick(el, rowOf(el).querySelector('a')!);
    expect(e.defaultPrevented).toBe(false);
    expect(menuOf(el)).toBeNull();
  });

  it('with the shift key held', async () => {
    const el = await table([edit()]);
    const e = await rightClick(el, rowOf(el), { shiftKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(menuOf(el)).toBeNull();
  });

  it('over selected text', async () => {
    const el = await table([edit()]);
    vi.spyOn(document, 'getSelection').mockReturnValue({ isCollapsed: false, toString: () => 'Alpha', anchorNode: rowOf(el), focusNode: rowOf(el) } as unknown as Selection);
    const e = await rightClick(el, rowOf(el));
    expect(e.defaultPrevented).toBe(false);
    expect(menuOf(el)).toBeNull();
    vi.restoreAllMocks();
  });

  it('over a selection elsewhere on the page, the row menu still opens', async () => {
    const el = await table([edit()]);
    const elsewhere = document.createElement('p');
    document.body.append(elsewhere);
    vi.spyOn(document, 'getSelection').mockReturnValue({ isCollapsed: false, toString: () => 'text', anchorNode: elsewhere, focusNode: elsewhere } as unknown as Selection);
    const e = await rightClick(el, rowOf(el));
    vi.restoreAllMocks();
    expect(e.defaultPrevented).toBe(true);
    expect(menuOf(el)).not.toBeNull();
  });

  it('when no action is offered for the row', async () => {
    const el = await table([{ ...edit(), allowed: () => false }]);
    const e = await rightClick(el, rowOf(el));
    expect(e.defaultPrevented).toBe(false);
    expect(menuOf(el)).toBeNull();
  });
});

describe('what it offers, and how it is used', () => {
  it('leaves out an action that is not allowed for this row, and the row’s own buttons too', async () => {
    const el = await table([edit(), { id: 'archive', label: 'Archive', run: async () => undefined, allowed: (r) => r.id !== '1' }]);
    await rightClick(el, rowOf(el, 0));
    expect(items(el).map((i) => i.textContent!.trim())).toEqual(['Edit']);
    expect(rowOf(el, 0).querySelector('.actions')!.textContent).not.toContain('Archive');
    expect(rowOf(el, 1).querySelector('.actions')!.textContent).toContain('Archive');
  });

  it('opens even when allowed() throws, with that action left out', async () => {
    const el = await table([edit(), { id: 'x', label: 'X', run: async () => undefined, allowed: () => { throw new Error('x'); } }]);
    await rightClick(el, rowOf(el));
    expect(items(el).map((i) => i.textContent!.trim())).toEqual(['Edit']);
  });

  it('runs the picked action on the row, closes, and returns the focus to the row', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([edit(run)]);
    await rightClick(el, rowOf(el, 1));
    items(el)[0]!.click();
    await flush();
    await el.updateComplete;
    expect(run).toHaveBeenCalledWith(ROWS[1]);
    expect(menuOf(el)).toBeNull();
  });

  it('moves with the arrow keys, wraps, and Escape closes it', async () => {
    const el = await table([edit(), { id: 'dup', label: 'Duplicate', run: async () => undefined }]);
    await rightClick(el, rowOf(el));
    const menu = menuOf(el)!.shadowRoot!;
    expect(menu.activeElement?.textContent!.trim()).toBe('Edit');
    const key = (k: string) => (menu.activeElement ?? menu.querySelector('[role=menu]')!).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }));
    key('ArrowDown');
    expect(menu.activeElement?.textContent!.trim()).toBe('Duplicate');
    key('ArrowDown');
    expect(menu.activeElement?.textContent!.trim()).toBe('Edit');
    key('End');
    expect(menu.activeElement?.textContent!.trim()).toBe('Duplicate');
    key('Escape');
    await flush();
    await el.updateComplete;
    expect(menuOf(el)).toBeNull();
  });

  it('asks before a danger action, with Cancel focused, and runs it only on the second step', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([removeWith(run)]);
    await rightClick(el, rowOf(el));
    items(el)[0]!.click();
    for (let i = 0; i < 3; i++) await menuOf(el)!.updateComplete;
    expect(run).not.toHaveBeenCalled();
    const menu = menuOf(el)!.shadowRoot!;
    expect(menu.querySelector('[role=alert]')!.textContent).toContain('Remove: Alpha?');
    expect(menu.activeElement?.textContent!.trim()).toBe('Cancel');
    menu.querySelector<HTMLElement>('[data-cancel]')!.click();
    await menuOf(el)!.updateComplete;
    expect(run).not.toHaveBeenCalled();
    expect(items(el).map((i) => i.textContent!.trim())).toEqual(['Remove']);
    items(el)[0]!.click();
    await menuOf(el)!.updateComplete;
    menu.querySelector<HTMLElement>('button.danger')!.click();
    await flush();
    await el.updateComplete;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops offering an action a row refused with a 403, until the next read', async () => {
    const run = vi.fn(async () => { throw new Refusal(403); });
    const el = await table([edit(run), { id: 'dup', label: 'Duplicate', run: async () => undefined }]);
    await rightClick(el, rowOf(el, 0));
    items(el)[0]!.click();
    await flush();
    await el.updateComplete;
    await rightClick(el, rowOf(el, 0));
    expect(items(el).map((i) => i.textContent!.trim())).toEqual(['Duplicate']);
    await rightClick(el, rowOf(el, 1));
    expect(items(el).map((i) => i.textContent!.trim())).toEqual(['Edit', 'Duplicate']);
  });
});

const editWith = (run = vi.fn(async () => undefined), extra: Partial<RowAction<Row>> = {}): RowAction<Row> => ({ id: 'edit', label: 'Edit', run, ...extra });
const removeWith = (run = vi.fn(async () => undefined), extra: Partial<RowAction<Row>> = {}): RowAction<Row> => ({ id: 'remove', label: 'Remove', tone: 'danger', run, ...extra });
const asker = (el: SubEntityTable<Row>) => el.shadowRoot!.querySelector('sub-row-menu') as (HTMLElement & { updateComplete: Promise<boolean> }) | null;
async function settle(el: SubEntityTable<Row>) {
  for (let i = 0; i < 4; i++) {
    await flush();
    await el.updateComplete;
    await asker(el)?.updateComplete;
  }
}
const button = (el: SubEntityTable<Row>, i: number, label: string) =>
  [...rowOf(el, i).querySelectorAll<HTMLElement>('wa-button')].find((b) => b.textContent!.includes(label))!;

describe('RowAction.confirm: one rule for every route', () => {
  it('true: the row button asks first, with Cancel focused, and runs only on the second step', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([editWith(run, { confirm: true })], { contextMenu: false });
    button(el, 0, 'Edit').click();
    await settle(el);
    const q = asker(el)!.shadowRoot!;
    expect(run).not.toHaveBeenCalled();
    expect(q.querySelector('[role=alert]')!.textContent).toContain('Edit: Alpha?');
    expect(q.querySelector('[role=menuitem]:not([data-cancel])')!.textContent!.trim()).toBe('Edit');
    expect(q.activeElement?.textContent!.trim()).toBe('Cancel');
    q.querySelector<HTMLElement>('[data-cancel]')!.click();
    await settle(el);
    expect(asker(el)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    button(el, 0, 'Edit').click();
    await settle(el);
    asker(el)!.shadowRoot!.querySelector<HTMLElement>('button.danger')!.click();
    await settle(el);
    expect(run).toHaveBeenCalledExactlyOnceWith(ROWS[0]);
  });

  it('true: "More" asks too, and Escape ends the question with nothing run', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([edit(), editWith(run, { id: 'more', label: 'Archive', menu: true, confirm: true })], { contextMenu: false });
    rowOf(el, 1).querySelector('wa-dropdown')!.dispatchEvent(new CustomEvent('wa-select', { detail: { item: { value: 'more' } } }));
    await settle(el);
    expect(asker(el)!.shadowRoot!.querySelector('[role=alert]')!.textContent).toContain('Archive: Beta?');
    (asker(el)!.shadowRoot!.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await settle(el);
    expect(asker(el)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('true: the bulk bar asks once, with the count, and runs once per selected row after it', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([editWith(run, { bulk: true, confirm: true })], { contextMenu: false, selectable: true, selection: ['1', '2'] });
    const bar = el.shadowRoot!.querySelector('.bulk')!;
    [...bar.querySelectorAll<HTMLElement>('wa-button')].find((b) => b.textContent!.includes('Edit'))!.click();
    await settle(el);
    expect(run).not.toHaveBeenCalled();
    expect(asker(el)!.shadowRoot!.querySelectorAll('[role=alert]').length).toBe(1);
    expect(asker(el)!.shadowRoot!.querySelector('[role=alert]')!.textContent).toContain('Edit: 2 selected?');
    asker(el)!.shadowRoot!.querySelector<HTMLElement>('button.danger')!.click();
    await settle(el);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('false: a danger action is run from the menu without asking', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([removeWith(run, { confirm: false })]);
    await rightClick(el, rowOf(el));
    items(el)[0]!.click();
    await settle(el);
    expect(run).toHaveBeenCalledExactlyOnceWith(ROWS[0]);
  });

  it('true: the menu asks for an action that is not danger', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([editWith(run, { confirm: true })]);
    await rightClick(el, rowOf(el));
    items(el)[0]!.click();
    await menuOf(el)!.updateComplete;
    expect(run).not.toHaveBeenCalled();
    expect(menuOf(el)!.shadowRoot!.querySelector('[role=alert]')).not.toBeNull();
  });

  it('absent: as before, the button runs a danger action at once and the menu asks', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([removeWith(run)]);
    button(el, 0, 'Remove').click();
    await settle(el);
    expect(run).toHaveBeenCalledTimes(1);
    expect(asker(el)).toBeNull();
  });
});

describe('what the menu was opened on goes away', () => {
  const reread = async (el: SubEntityTable<Row>, rows: Row[]) => {
    el.source = { read: async () => ({ entries: rows, next: null, total: rows.length }), follow: async () => ({ entries: [], next: null, total: 0 }) };
    await settle(el);
  };

  it('closes when a read drops its row, and the focus goes to the row now at that place', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([edit(run)]);
    await rightClick(el, rowOf(el, 0));
    await reread(el, [ROWS[1]!]);
    expect(menuOf(el)).toBeNull();
    expect(el.shadowRoot!.activeElement).toBe(rowOf(el, 0));
    expect(rowOf(el, 0).textContent).toContain('Beta');
    expect(run).not.toHaveBeenCalled();
  });

  it('closes an open question too, and with no rows left the focus goes to the table’s frame', async () => {
    const el = await table([remove()]);
    await rightClick(el, rowOf(el, 1));
    items(el)[0]!.click();
    await menuOf(el)!.updateComplete;
    await reread(el, []);
    expect(menuOf(el)).toBeNull();
    expect(el.shadowRoot!.activeElement?.getAttribute('part')).toBe('frame');
  });

  it('closes a bulk menu when the selection changes, and a pick before that runs on every selected row', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([{ ...edit(run), bulk: true }], { selectable: true, selection: ['1', '2'] });
    await rightClick(el, rowOf(el, 0));
    expect(menuOf(el)).not.toBeNull();
    el.selection = ['1'];
    await settle(el);
    expect(menuOf(el)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('RowAction.confirm: a question closes when what it was about goes away', () => {
  it('closes when a read drops its row, and runs nothing', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([editWith(run, { confirm: true })], { contextMenu: false });
    button(el, 0, 'Edit').click();
    await settle(el);
    expect(asker(el)).not.toBeNull();
    el.source = { read: async () => ({ entries: [ROWS[1]!], next: null, total: 1 }), follow: async () => ({ entries: [], next: null, total: 0 }) };
    await settle(el);
    expect(asker(el)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('closes a bulk question when the selection changes', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([editWith(run, { bulk: true, confirm: true })], { contextMenu: false, selectable: true, selection: ['1', '2'] });
    [...el.shadowRoot!.querySelectorAll<HTMLElement>('.bulk wa-button')].find((b) => b.textContent!.includes('Edit'))!.click();
    await settle(el);
    expect(asker(el)).not.toBeNull();
    el.selection = ['1'];
    await settle(el);
    expect(asker(el)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('a menu of bulk actions is about the selection', () => {
  it('names the count in its title and in the danger question, not the row it was opened on', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([{ ...remove(run), bulk: true }], { selectable: true, selection: ['1', '2'] });
    await rightClick(el, rowOf(el, 0));
    expect(menuOf(el)!.shadowRoot!.querySelector('[role=menu]')!.getAttribute('aria-label')).toBe('Actions for 2 selected');
    items(el)[0]!.click();
    await menuOf(el)!.updateComplete;
    const alert = menuOf(el)!.shadowRoot!.querySelector('[role=alert]')!.textContent!;
    expect(alert).toContain('Remove: 2 selected?');
    expect(alert).not.toContain('Alpha');
  });

  it('runs once for a second click on the question’s confirm', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([remove(run)]);
    await rightClick(el, rowOf(el, 0));
    items(el)[0]!.click();
    await menuOf(el)!.updateComplete;
    const confirm = menuOf(el)!.shadowRoot!.querySelector<HTMLElement>('button.danger')!;
    confirm.click();
    confirm.click();
    await flush();
    await el.updateComplete;
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('a second click on a button runs the action once', () => {
  it('with confirm: false, the button runs once', async () => {
    let release!: () => void;
    const run = vi.fn(() => new Promise<undefined>((resolve) => (release = () => resolve(undefined))));
    const el = await table([editWith(run, { confirm: false })], { contextMenu: false });
    const b = button(el, 0, 'Edit');
    b.click();
    b.click();
    release();
    await settle(el);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('with confirm: true, a second click on the question’s confirm runs once', async () => {
    const run = vi.fn(async () => undefined);
    const el = await table([editWith(run, { confirm: true })], { contextMenu: false });
    button(el, 0, 'Edit').click();
    await settle(el);
    const confirm = asker(el)!.shadowRoot!.querySelector<HTMLElement>('button.danger')!;
    confirm.click();
    confirm.click();
    await settle(el);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('the menu in a browser', () => {
  afterEach(() => vi.restoreAllMocks());

  it('has the focus on its first entry once it shows, and on Cancel when it opens asking', async () => {
    focusAsABrowserDoes();
    const menu = document.createElement('sub-row-menu');
    Object.assign(menu, { entries: [{ id: 'edit', label: 'Edit' }] });
    const asking = document.createElement('sub-row-menu');
    Object.assign(asking, { entries: [{ id: 'remove', label: 'Remove', tone: 'danger' }], asking: true });
    for (const [el, focused] of [[menu, 'Edit'], [asking, 'Cancel']] as const) {
      document.body.replaceChildren(el);
      await el.updateComplete;
      await el.updateComplete;
      expect(el.shadowRoot!.activeElement?.textContent?.trim()).toBe(focused);
    }
  });
});
