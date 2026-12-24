// @vitest-environment jsdom
/**
 * `<sub-date-input>` as a form control, and a datetime across a clock change. jsdom does not
 * implement form-associated custom elements, so what the element hands its ElementInternals is
 * recorded; that a real form then submits it was read in a browser. The zone is Stockholm, which
 * moves its clocks at 02:00 on 29 March 2026 (02:00–03:00 is skipped) and 03:00 on 25 October
 * (02:00–03:00 happens twice).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SubDateInput } from '../src/date-input.js';

// This package compiles without node's types; the one thing used from node is the zone.
declare const process: { env: Record<string, string | undefined> };
const was = process.env.TZ;

beforeAll(async () => {
  process.env.TZ = 'Europe/Stockholm';
  await import('../src/date-input.js');
});
afterAll(() => {
  if (was === undefined) delete process.env.TZ;
  else process.env.TZ = was;
});
afterEach(() => document.body.replaceChildren());

const flush = async (el: SubDateInput) => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
};

interface Seen {
  value: unknown[];
  validity: { flags: ValidityStateFlags; message: string }[];
}

async function make(props: Partial<SubDateInput> & { lang?: string } = {}, attrs: Record<string, string> = {}) {
  const form = document.createElement('form');
  const fieldset = document.createElement('fieldset');
  form.append(fieldset);
  document.body.append(form);
  const el = document.createElement('sub-date-input') as SubDateInput;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  Object.assign(el, { name: 'when', label: 'When', lang: 'en-GB', weekStart: 1, ...props });
  const seen: Seen = { value: [], validity: [] };
  el.internals.setFormValue = ((v: unknown) => void seen.value.push(v)) as ElementInternals['setFormValue'];
  el.internals.setValidity = ((flags: ValidityStateFlags, message?: string) => void seen.validity.push({ flags, message: message ?? '' })) as ElementInternals['setValidity'];
  fieldset.append(el);
  await el.updateComplete;
  return { el, form, fieldset, seen };
}

const last = <T>(list: T[]) => list[list.length - 1];
const box = (el: SubDateInput) => el.shadowRoot!.querySelector<HTMLInputElement>('input[type="text"]')!;
const toggle = (el: SubDateInput) => el.shadowRoot!.querySelector<HTMLButtonElement>('button.toggle')!;
const cell = (el: SubDateInput, day: string) => el.shadowRoot!.querySelector<HTMLElement>(`[data-date="${day}"]`)!;
const error = (el: SubDateInput) => el.shadowRoot!.querySelector('#error')?.textContent;

/** Typing, without leaving the field. */
function typeIn(el: SubDateInput, text: string) {
  box(el).value = text;
  box(el).dispatchEvent(new Event('input', { bubbles: true, composed: true }));
}
async function commit(el: SubDateInput) {
  box(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
  await flush(el);
}

describe('what a date input submits', () => {
  it('is the day, the instant or the complete interval, and nothing when empty', async () => {
    const date = await make({ value: '2026-03-04' });
    expect(last(date.seen.value)).toBe('2026-03-04');
    date.el.value = '';
    await flush(date.el);
    expect(last(date.seen.value)).toBeNull();

    const datetime = await make({ type: 'datetime', value: '2026-03-04T14:30' });
    expect(last(datetime.seen.value)).toBe('2026-03-04T13:30:00.000Z');

    const range = await make({ type: 'range', value: '2026-03-01/2026-03-07' });
    expect(last(range.seen.value)).toBe('2026-03-01/2026-03-07');
  });

  it('counts what is typed before the field is left: a submit then agrees with the screen', async () => {
    const { el, seen } = await make({ value: '2026-03-04' });
    typeIn(el, '5/3/2026'); // no blur, no Enter
    expect(last(seen.value)).toBe('2026-03-05');
    typeIn(el, 'soon');
    expect(last(seen.value)).toBeNull(); // not the old date
    expect(last(seen.validity)!.flags).toEqual({ badInput: true });
    expect(el.checkValidity).toBeTypeOf('function');
  });

  it('submits nothing for a range with only its start, typed or half picked, never the older range', async () => {
    const { el, seen } = await make({ type: 'range', value: '2026-03-01/2026-03-07' });
    typeIn(el, '4/3/2026 –');
    await commit(el);
    expect(last(seen.value)).toBeNull();
    expect(last(seen.validity)).toEqual({ flags: { badInput: true }, message: 'Not a range of dates' });
    expect(el.value).toBe('2026-03-01/2026-03-07'); // not replaced by a guess either

    el.value = '2026-03-01/2026-03-07';
    await flush(el);
    toggle(el).click();
    await flush(el);
    cell(el, '2026-03-10').click(); // a finished range: this starts a new one
    await flush(el);
    expect(last(seen.value)).toBeNull();
    expect(last(seen.validity)).toEqual({ flags: { badInput: true }, message: 'Choose the end date' });
  });
});

describe('what is typed and what is held', () => {
  it('a bad entry stays in the box, marked, until the value is set some other way; then the box follows the value', async () => {
    const { el } = await make({ value: '2026-04-03' });
    typeIn(el, '31/02/2026');
    await commit(el);
    expect(box(el).value).toBe('31/02/2026');
    expect(box(el).getAttribute('aria-invalid')).toBe('true');
    el.value = '2026-04-01'; // from outside, or a form restore
    await flush(el);
    expect(box(el).value).toBe('01/04/2026');
    expect(box(el).getAttribute('aria-invalid')).toBeNull();
    expect(error(el)).toBeUndefined();
  });

  it('picking the day that is already the value replaces a bad entry in the box too', async () => {
    const { el, seen } = await make({ value: '2026-04-03' });
    typeIn(el, '31/02/2026');
    await commit(el);
    toggle(el).click();
    await flush(el);
    cell(el, '2026-04-03').click();
    await flush(el);
    expect(box(el).value).toBe('03/04/2026');
    expect(error(el)).toBeUndefined();
    expect(last(seen.value)).toBe('2026-04-03');
  });

  it('text typed and not yet read does not overwrite a value set from outside when the field is left', async () => {
    const { el } = await make({ value: '2026-04-03' });
    typeIn(el, '5/5/2026');
    el.value = '2026-06-06';
    await flush(el);
    box(el).dispatchEvent(new FocusEvent('blur'));
    await flush(el);
    expect(el.value).toBe('2026-06-06');
    expect(box(el).value).toBe('06/06/2026');
  });

  it('a date typed into a datetime keeps its time, and a spaced date is not read as a time', async () => {
    const { el } = await make({ type: 'datetime', value: '2026-03-04T14:30' });
    typeIn(el, '5/3/2026');
    await commit(el);
    expect(el.value).toBe('2026-03-05T14:30');
    typeIn(el, '3 4 2026');
    await commit(el);
    expect(el.value).toBe('2026-04-03T14:30');
  });
});

describe('validity', () => {
  it('flags required, min and max, and clears them when the value is right', async () => {
    const { el, seen } = await make({ required: true, min: '2026-03-02', max: '2026-03-20' });
    expect(last(seen.validity)).toEqual({ flags: { valueMissing: true }, message: 'Choose a date' });
    el.value = '2026-03-01';
    await flush(el);
    expect(last(seen.validity)!.flags).toEqual({ rangeUnderflow: true });
    el.value = '2026-03-21';
    await flush(el);
    expect(last(seen.validity)!.flags).toEqual({ rangeOverflow: true });
    el.value = '2026-03-10';
    await flush(el);
    expect(last(seen.validity)).toEqual({ flags: {}, message: '' });
  });
});

describe('reset, restore and a disabled fieldset', () => {
  it('resets to the value it was written with, even after a pick and a move in the DOM, and restores a saved one', async () => {
    const { el, form, fieldset } = await make({}, { value: '2026-03-04' });
    el.value = '2026-05-05';
    fieldset.append(el); // moved: reconnected
    el.formResetCallback();
    await flush(el);
    expect(el.value).toBe('2026-03-04');
    expect(form.contains(el)).toBe(true);
    el.formStateRestoreCallback('2026-06-06');
    await flush(el);
    expect(el.value).toBe('2026-06-06');
    expect(box(el).value).toBe('06/06/2026');
  });

  it('a fieldset disabling it and enabling it again leaves it usable, without writing `disabled`', async () => {
    const { el } = await make({});
    el.formDisabledCallback(true);
    await flush(el);
    expect(box(el).disabled).toBe(true);
    expect(el.hasAttribute('disabled')).toBe(false);
    el.formDisabledCallback(false);
    await flush(el);
    expect(box(el).disabled).toBe(false);
    expect(toggle(el).disabled).toBe(false);
  });
});

describe('a datetime does not shift the instant', () => {
  it('submits an instant exactly as given: seconds, milliseconds and the second of a repeated hour', async () => {
    for (const given of ['2026-03-04T13:30:45Z', '2026-03-04T13:30:45.123Z', '2026-10-25T01:30:00Z', '2026-10-25T00:30:00Z']) {
      const { el, seen } = await make({ type: 'datetime', value: given });
      expect(el.instant).toBe(new Date(given).toISOString());
      expect(last(seen.value)).toBe(new Date(given).toISOString());
    }
    // the same wall time, the two instants a repeated hour has
    const second = await make({ type: 'datetime', value: '2026-10-25T01:30:00Z' });
    expect(box(second.el).value.endsWith('02:30')).toBe(true);
  });

  it('keeps the instant until the person changes the datetime, then goes by the wall time they chose', async () => {
    const { el, seen } = await make({ type: 'datetime', value: '2026-03-04T13:30:45Z' });
    typeIn(el, '04/03/2026 14:30'); // the very time already shown: still the person's own entry
    await commit(el);
    expect(last(seen.value)).toBe('2026-03-04T13:30:00.000Z');
  });

  it('refuses a time the clocks skip, and says so, rather than moving it', async () => {
    const { el, seen } = await make({ type: 'datetime' });
    typeIn(el, '29/03/2026 02:30');
    await commit(el);
    expect(last(seen.value)).toBeNull();
    expect(last(seen.validity)).toEqual({ flags: { badInput: true }, message: 'That time does not exist here' });
    expect(box(el).getAttribute('aria-invalid')).toBe('true');
    typeIn(el, '29/03/2026 03:30');
    await commit(el);
    expect(last(seen.value)).toBe('2026-03-29T01:30:00.000Z');
  });

  it('takes the earlier of a repeated hour for a wall time that was typed', async () => {
    const { el, seen } = await make({ type: 'datetime' });
    typeIn(el, '25/10/2026 02:30');
    await commit(el);
    expect(last(seen.value)).toBe('2026-10-25T00:30:00.000Z');
  });

  it('says the day when a datetime’s day is picked, and again for the same day', async () => {
    const { el } = await make({ type: 'datetime', value: '2026-03-04T14:30' });
    toggle(el).click();
    await flush(el);
    const said = () => el.shadowRoot!.querySelector('[role="status"]')!.textContent;
    cell(el, '2026-03-05').click();
    await flush(el);
    const first = said();
    expect(first).toContain('05/03/2026');
    cell(el, '2026-03-05').click();
    await flush(el);
    expect(said()).not.toBe(first); // an invisible mark makes it a change a screen reader announces
  });
});
