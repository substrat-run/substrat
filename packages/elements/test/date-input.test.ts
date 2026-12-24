// @vitest-environment jsdom
/**
 * `<sub-date-input>` in jsdom: typing, the calendar's ARIA wiring and keys, min/max, a range's
 * two picks, and a datetime. What jsdom cannot see — the popup's placement, a real form's submit
 * and validation, the native time field, light and dark — is read in a real browser (see the PR).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SubDateInput } from '../src/date-input.js';

beforeAll(async () => {
  await import('../src/date-input.js');
});

afterEach(() => {
  document.body.replaceChildren();
});

const flush = async (el: SubDateInput) => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
};

async function dateInput(props: Partial<SubDateInput> & { lang?: string } = {}) {
  const el = document.createElement('sub-date-input') as SubDateInput;
  Object.assign(el, { label: 'Due', lang: 'en-GB', weekStart: 1, ...props });
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const input = (el: SubDateInput) => el.shadowRoot!.querySelector<HTMLInputElement>('input[type="text"]')!;
const toggle = (el: SubDateInput) => el.shadowRoot!.querySelector<HTMLButtonElement>('button.toggle')!;
const cell = (el: SubDateInput, day: string) => el.shadowRoot!.querySelector<HTMLElement>(`[data-date="${day}"]`)!;
const status = (el: SubDateInput) => el.shadowRoot!.querySelector('[role="status"]')!.textContent;

async function type(el: SubDateInput, text: string, then: 'Enter' | 'blur' = 'Enter') {
  input(el).value = text;
  input(el).dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  if (then === 'Enter') input(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
  else input(el).dispatchEvent(new FocusEvent('blur'));
  await flush(el);
}

async function key(el: SubDateInput, target: HTMLElement, k: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
  await flush(el);
}

const activeDay = (el: SubDateInput) => (el.shadowRoot!.activeElement as HTMLElement | null)?.dataset.date;

describe('<sub-date-input> typing', () => {
  it('reads what is typed in the page’s language, shows it back in that language, and says when it is not a date', async () => {
    const el = await dateInput();
    const changes: unknown[] = [];
    el.addEventListener('sub-change', (e) => changes.push((e as CustomEvent).detail));
    await type(el, '3/4/2026');
    expect(el.value).toBe('2026-04-03');
    expect(changes).toEqual([{ value: '2026-04-03' }]);
    expect(input(el).value).toBe('03/04/2026');

    await type(el, '31/2/2026', 'blur');
    expect(el.value).toBe('2026-04-03'); // not erased, not changed
    expect(input(el).value).toBe('31/2/2026');
    expect(input(el).getAttribute('aria-invalid')).toBe('true');
    expect(el.shadowRoot!.querySelector('#error')!.textContent).toBe('Not a date');
    expect(input(el).getAttribute('aria-describedby')).toContain('error');

    await type(el, '');
    expect(el.value).toBe('');
    expect(input(el).getAttribute('aria-invalid')).toBeNull();
  });
});

describe('<sub-date-input> calendar', () => {
  it('opens as a dialog over a grid, focuses the chosen day, moves by the date-picker keys, picks with Enter and closes onto the button', async () => {
    const el = await dateInput({ value: '2026-03-04' });
    expect(toggle(el).getAttribute('aria-haspopup')).toBe('dialog');
    expect(toggle(el).getAttribute('aria-expanded')).toBe('false');
    toggle(el).click();
    await flush(el);
    expect(toggle(el).getAttribute('aria-expanded')).toBe('true');
    const dialog = el.shadowRoot!.querySelector('[role="dialog"]')!;
    expect(toggle(el).getAttribute('aria-controls')).toBe(dialog.id);
    const grid = el.shadowRoot!.querySelector('[role="grid"]')!;
    expect(el.shadowRoot!.getElementById(grid.getAttribute('aria-labelledby')!)!.textContent).toBe('March 2026');
    expect(grid.querySelectorAll('[role="gridcell"]')).toHaveLength(42);
    expect(grid.querySelector('th')!.textContent).toBe('Mon');
    expect(cell(el, '2026-03-04').getAttribute('aria-selected')).toBe('true');
    expect(cell(el, '2026-03-04').getAttribute('aria-label')).toMatch(/^Wednesday,? 4 March 2026$/);
    expect(activeDay(el)).toBe('2026-03-04');

    await key(el, cell(el, '2026-03-04'), 'ArrowDown');
    expect(activeDay(el)).toBe('2026-03-11');
    await key(el, cell(el, '2026-03-11'), 'PageDown');
    expect(activeDay(el)).toBe('2026-04-11');
    await key(el, cell(el, '2026-04-11'), 'Home');
    expect(activeDay(el)).toBe('2026-04-06');
    // exactly one cell is in the tab order
    expect(el.shadowRoot!.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);

    const changes: unknown[] = [];
    el.addEventListener('sub-change', (e) => changes.push((e as CustomEvent).detail));
    await key(el, cell(el, '2026-04-06'), 'Enter');
    expect(el.value).toBe('2026-04-06');
    expect(changes).toEqual([{ value: '2026-04-06' }]);
    expect(toggle(el).getAttribute('aria-expanded')).toBe('false');
    expect(el.shadowRoot!.activeElement).toBe(toggle(el));
    expect(status(el)).toBe('06/04/2026 chosen');
  });

  it('opens with ArrowDown in the field, and Escape closes it without reaching a dialog around it', async () => {
    const el = await dateInput();
    let outer = 0;
    document.body.addEventListener('keydown', () => outer++);
    input(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true, cancelable: true }));
    await flush(el);
    expect(toggle(el).getAttribute('aria-expanded')).toBe('true');
    const outerBefore = outer;
    await key(el, el.shadowRoot!.activeElement as HTMLElement, 'Escape');
    expect(toggle(el).getAttribute('aria-expanded')).toBe('false');
    expect(outer).toBe(outerBefore); // the Escape itself never got out of the calendar
  });

  it('does not offer a day outside min and max, and refuses a typed one', async () => {
    const el = await dateInput({ value: '2026-03-10', min: '2026-03-05', max: '2026-03-20' });
    toggle(el).click();
    await flush(el);
    expect(cell(el, '2026-03-04').getAttribute('aria-disabled')).toBe('true');
    expect(cell(el, '2026-03-05').getAttribute('aria-disabled')).toBeNull();
    await key(el, cell(el, '2026-03-04'), 'Enter');
    expect(el.value).toBe('2026-03-10');
    await type(el, '2026-03-01');
    expect(el.shadowRoot!.querySelector('#error')!.textContent).toBe('Not before 05/03/2026');
  });

  it('takes its month names, weekday names, order and words from the language and `labels`', async () => {
    const el = await dateInput({ lang: 'sv', value: '2026-03-04', labels: { today: 'Idag' } });
    toggle(el).click();
    await flush(el);
    expect(el.shadowRoot!.querySelector('.heading')!.textContent).toBe('mars 2026');
    expect(el.shadowRoot!.querySelector('th')!.textContent).toMatch(/^mån/);
    expect(el.shadowRoot!.querySelector('.footer button')!.textContent).toBe('Idag');
  });
});

describe('<sub-date-input type="range">', () => {
  it('picks the start, announces it, picks the end, and swaps a backwards second pick', async () => {
    const el = await dateInput({ type: 'range', value: '2026-03-10/2026-03-12' });
    const changes: unknown[] = [];
    el.addEventListener('sub-change', (e) => changes.push((e as CustomEvent).detail));
    expect(input(el).value).toBe('10/03/2026 – 12/03/2026');
    toggle(el).click();
    await flush(el);
    expect(cell(el, '2026-03-11').hasAttribute('data-in-range')).toBe(true);

    await key(el, cell(el, '2026-03-10'), 'Enter'); // a finished range: this starts a new one
    expect(status(el)).toBe('Start 10/03/2026. Choose the end date.');
    expect(changes).toEqual([]); // nothing is said until both ends are
    expect(toggle(el).getAttribute('aria-expanded')).toBe('true');

    await key(el, cell(el, '2026-03-03'), 'Enter'); // before the start
    expect(el.value).toBe('2026-03-03/2026-03-10');
    expect(changes).toEqual([{ value: '2026-03-03/2026-03-10', start: '2026-03-03', end: '2026-03-10' }]);
    expect(toggle(el).getAttribute('aria-expanded')).toBe('false');
  });

  it('reads a typed range in the language’s order', async () => {
    const el = await dateInput({ type: 'range' });
    await type(el, '1/3/2026 – 7/3/2026');
    expect(el.value).toBe('2026-03-01/2026-03-07');
    await type(el, 'whenever', 'blur');
    expect(el.shadowRoot!.querySelector('#error')!.textContent).toBe('Not a range of dates');
  });
});

describe('<sub-date-input type="datetime">', () => {
  it('keeps the wall-clock value, offers the UTC instant, and takes the time from the time field', async () => {
    const el = await dateInput({ type: 'datetime' });
    const changes: { value: string; instant: string | null }[] = [];
    el.addEventListener('sub-change', (e) => changes.push((e as CustomEvent).detail));
    await type(el, '4/3/2026 14:30');
    expect(el.value).toBe('2026-03-04T14:30');
    expect(input(el).value).toBe('04/03/2026 14:30');
    expect(changes[0]!.instant).toMatch(/^2026-03-0[345]T\d{2}:30:00\.000Z$/);
    expect(el.instant).toBe(changes[0]!.instant);

    toggle(el).click();
    await flush(el);
    const time = el.shadowRoot!.querySelector<HTMLInputElement>('input[type="time"]')!;
    expect(time.value).toBe('14:30');
    await key(el, cell(el, '2026-03-04'), 'ArrowRight');
    await key(el, cell(el, '2026-03-05'), 'Enter');
    expect(el.value).toBe('2026-03-05T14:30'); // the pick keeps the time
    expect(toggle(el).getAttribute('aria-expanded')).toBe('true'); // and stays open for it
    time.value = '09:15';
    time.dispatchEvent(new Event('change', { bubbles: true }));
    await flush(el);
    expect(el.value).toBe('2026-03-05T09:15');
  });

  it('reads an instant set from outside as the browser’s wall clock', async () => {
    const el = await dateInput({ type: 'datetime', value: '2026-03-04T13:30:00Z' });
    const wall = new Date('2026-03-04T13:30:00Z');
    const hh = String(wall.getHours()).padStart(2, '0');
    const mm = String(wall.getMinutes()).padStart(2, '0');
    expect(input(el).value.endsWith(`${hh}:${mm}`)).toBe(true);
    expect(el.instant).toBe('2026-03-04T13:30:00.000Z');
  });
});
