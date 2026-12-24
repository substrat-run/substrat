// @vitest-environment jsdom
/**
 * `<sub-reference-picker>` in jsdom: the ARIA wiring, the keys, and what the element asks its
 * source. What jsdom cannot see — the popup's placement, focus, a real form's submit and
 * validation, light and dark — is read in a real browser (see the PR).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReferencePage, ReferenceSource } from '../src/reference-picker-model.js';
import type { SubReferencePicker } from '../src/reference-picker.js';

type Row = { id: string; name: string };
type Picker = SubReferencePicker<Row>;

beforeAll(async () => {
  await import('../src/reference-picker.js');
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

const rows = (...names: string[]): Row[] => names.map((name) => ({ id: name.toLowerCase(), name }));
const flush = async (picker: Picker) => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await picker.updateComplete;
  }
};

function sourceOf(all: Row[], pageSize = 100) {
  const asked: string[] = [];
  const page = (list: Row[], from: number): ReferencePage<Row> => ({
    entries: list.slice(from, from + pageSize),
    next: from + pageSize < list.length ? `/p/${from + pageSize}` : null,
    total: list.length,
  });
  const match = (q: string) => all.filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
  const source: ReferenceSource<Row> = {
    read: async (query) => (asked.push(`read:${query.q}`), page(match(query.q), 0)),
    follow: async (next) => (asked.push(`follow:${next}`), page(all, Number(next.split('/').pop()))),
    get: async (id) => all.find((r) => r.id === id) ?? null,
  };
  return { source, asked };
}

async function pickerWith(props: Partial<Picker>, source: ReferenceSource<Row>) {
  const picker = document.createElement('sub-reference-picker') as Picker;
  Object.assign(picker, { source, label: 'List', debounce: 0, ...props });
  document.body.append(picker);
  await picker.updateComplete;
  return picker;
}

const input = (p: Picker) => p.shadowRoot!.querySelector<HTMLInputElement>('input')!;
const options = (p: Picker) => [...p.shadowRoot!.querySelectorAll<HTMLElement>('[role="option"]')];
const status = (p: Picker) => p.shadowRoot!.querySelector('[role="status"]')!.textContent;

async function key(p: Picker, k: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init });
  input(p).dispatchEvent(event);
  await flush(p);
  return event;
}

async function type(p: Picker, text: string) {
  input(p).value = text;
  input(p).dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  await flush(p);
}

describe('<sub-reference-picker>', () => {
  it('is an ARIA combobox whose activedescendant names a real option', async () => {
    const { source } = sourceOf(rows('Alpha', 'Beta', 'Gamma'));
    const p = await pickerWith({}, source);
    const box = input(p);
    expect(box.getAttribute('role')).toBe('combobox');
    expect(box.getAttribute('aria-expanded')).toBe('false');
    expect(box.getAttribute('aria-autocomplete')).toBe('list');
    expect(p.shadowRoot!.querySelector('label')!.getAttribute('for')).toBe(box.id);

    await key(p, 'ArrowDown');
    expect(box.getAttribute('aria-expanded')).toBe('true');
    const list = p.shadowRoot!.querySelector('[role="listbox"]')!;
    expect(box.getAttribute('aria-controls')).toBe(list.id);
    expect(options(p).map((o) => o.textContent!.trim())).toEqual(['Alpha', 'Beta', 'Gamma']);
    const active = () => p.shadowRoot!.getElementById(box.getAttribute('aria-activedescendant')!)!;
    expect(active().textContent!.trim()).toBe('Alpha');
    await key(p, 'ArrowDown');
    expect(active().textContent!.trim()).toBe('Beta');
    await key(p, 'ArrowUp');
    await key(p, 'ArrowUp');
    expect(active().textContent!.trim()).toBe('Gamma');
    expect(status(p)).toBe('3 results');
  });

  it('opens when the field is clicked, and the clear button does not reopen it', async () => {
    const { source } = sourceOf(rows('Alpha', 'Beta'));
    const p = await pickerWith({ value: 'alpha' }, source);
    await flush(p);
    p.shadowRoot!.querySelector<HTMLElement>('.control')!.click();
    await flush(p);
    expect(input(p).getAttribute('aria-expanded')).toBe('true');
    p.shadowRoot!.querySelector<HTMLButtonElement>('button[part="clear"]')!.click();
    await flush(p);
    expect(p.value).toBe('');
    expect(input(p).getAttribute('aria-expanded')).toBe('false');
  });

  it('searches what is typed, says when nothing matches, and chooses with Enter without submitting a form', async () => {
    const { source, asked } = sourceOf(rows('Alpha', 'Beta', 'Gamma'));
    const p = await pickerWith({ name: 'list' }, source);
    const changes: unknown[] = [];
    p.addEventListener('sub-change', (e) => changes.push((e as CustomEvent).detail));
    await type(p, 'amm');
    expect(asked).toContain('read:amm');
    expect(options(p).map((o) => o.textContent!.trim())).toEqual(['Gamma']);

    await type(p, 'zzz');
    expect(status(p)).toBe('No matches');

    await type(p, 'amm');
    const enter = await key(p, 'Enter');
    expect(enter.defaultPrevented).toBe(true);
    expect(p.value).toBe('gamma');
    expect(changes).toEqual([{ value: 'gamma', row: { id: 'gamma', name: 'Gamma' } }]);
    expect(input(p).value).toBe('Gamma');
    expect(input(p).getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape without reaching a dialog around it, and puts the chosen label back', async () => {
    const { source } = sourceOf(rows('Alpha', 'Beta'));
    const p = await pickerWith({ value: 'beta' }, source);
    await flush(p);
    expect(input(p).value).toBe('Beta');
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    await type(p, 'al');
    const esc = await key(p, 'Escape');
    expect(esc.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    expect(input(p).getAttribute('aria-expanded')).toBe('false');
    expect(input(p).value).toBe('Beta');
    await key(p, 'Escape'); // closed: it is the dialog's now
    expect(outer).toHaveBeenCalledTimes(1);
    document.body.removeEventListener('keydown', outer);
  });

  it('shows the label of a value the list never loaded, and its id when it cannot be read', async () => {
    const { source } = sourceOf(rows('Alpha', 'Beta'));
    const p = await pickerWith({ value: 'beta' }, source);
    await flush(p);
    expect(input(p).value).toBe('Beta');
    p.value = 'gone';
    await flush(p);
    expect(input(p).value).toBe('gone');
  });

  it('asks for the next page when the highlight is past the last row, and offers a button for it', async () => {
    const { source, asked } = sourceOf(rows('A1', 'A2', 'A3', 'A4', 'A5'), 2);
    const p = await pickerWith({ pageSize: 2 }, source);
    await key(p, 'ArrowDown');
    expect(options(p)).toHaveLength(2);
    await key(p, 'ArrowDown'); // A2, the last row
    await key(p, 'ArrowDown'); // asks for more
    expect(asked).toContain('follow:/p/2');
    expect(options(p)).toHaveLength(4);
    expect(p.shadowRoot!.querySelector('[data-active]')!.textContent!.trim()).toBe('A3');
    p.shadowRoot!.querySelector<HTMLButtonElement>('.note button')!.click();
    await flush(p);
    expect(options(p)).toHaveLength(5);
  });

  it('tells a refusal from an empty list', async () => {
    const source: ReferenceSource<Row> = {
      read: async () => Promise.reject(Object.assign(new Error('no'), { status: 403 })),
      follow: async () => ({ entries: [], next: null, total: null }),
    };
    const p = await pickerWith({}, source);
    await key(p, 'ArrowDown');
    expect(status(p)).toBe('You may not see these');
    expect(options(p)).toHaveLength(0);
  });

  it('clears a chosen value, unless it is required, and takes its words from `labels`', async () => {
    const { source } = sourceOf(rows('Alpha'));
    const p = await pickerWith({ value: 'alpha', labels: { clear: 'Töm' } }, source);
    await flush(p);
    const clear = p.shadowRoot!.querySelector<HTMLButtonElement>('button[part="clear"]')!;
    expect(clear.getAttribute('aria-label')).toBe('Töm');
    clear.click();
    await flush(p);
    expect(p.value).toBe('');
    p.value = 'alpha';
    p.required = true;
    await flush(p);
    expect(p.shadowRoot!.querySelector('button[part="clear"]')).toBeNull();
    expect(input(p).getAttribute('aria-required')).toBe('true');
  });
});

describe('<sub-reference-picker> choosing while a term is still being read', () => {
  /** A source whose answer to each `q` the test releases. */
  function held() {
    const waiting = new Map<string, (page: ReferencePage<Row>) => void>();
    const source: ReferenceSource<Row> = {
      read: (query) => new Promise((resolve) => waiting.set(query.q, resolve)),
      follow: async () => ({ entries: [], next: null, total: null }),
    };
    const answer = async (p: Picker, q: string, names: string[]) => {
      waiting.get(q)!({ entries: rows(...names), next: null, total: null });
      await flush(p);
    };
    return { source, answer };
  }

  it('does not choose the old term’s highlighted row on Enter typed before the debounce, or before the read lands', async () => {
    const { source, answer } = held();
    const p = await pickerWith({ debounce: 20 }, source);
    await key(p, 'ArrowDown');
    await answer(p, '', ['Alpha', 'Beta']);
    const changes: unknown[] = [];
    p.addEventListener('sub-change', (e) => changes.push((e as CustomEvent).detail));

    // typed and Enter within the debounce
    input(p).value = 'acme';
    input(p).dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    const early = await key(p, 'Enter');
    expect(early.defaultPrevented).toBe(true); // a form is still not submitted
    expect(changes).toEqual([]);
    expect(p.value).toBe('');

    // the debounce fired, the read is in flight: still the old rows
    await new Promise((resolve) => setTimeout(resolve, 40));
    await key(p, 'Enter');
    expect(changes).toEqual([]);
    expect(options(p).map((o) => o.textContent!.trim())).toEqual(['Alpha', 'Beta']);

    // once the answer to "acme" is on screen, Enter chooses from it
    await answer(p, 'acme', ['Acme Corp']);
    await key(p, 'Enter');
    expect(p.value).toBe('acme corp');
  });

  it('does not choose on Tab, and a click chooses the row clicked', async () => {
    const { source, answer } = held();
    const p = await pickerWith({ debounce: 0 }, source);
    await key(p, 'ArrowDown');
    await answer(p, '', ['Alpha', 'Beta']);
    await key(p, 'Tab');
    expect(p.value).toBe('');
    await key(p, 'ArrowDown');
    await answer(p, '', ['Alpha', 'Beta']);
    options(p)[1]!.click();
    await flush(p);
    expect(p.value).toBe('beta');
  });
});

describe('<sub-reference-picker> as a form control', () => {
  async function inForm(props: Partial<Picker>) {
    const { source } = sourceOf(rows('Alpha', 'Beta'));
    const form = document.createElement('form');
    document.body.append(form);
    const p = document.createElement('sub-reference-picker') as Picker;
    Object.assign(p, { source, name: 'list', debounce: 0, ...props });
    form.append(p);
    await p.updateComplete;
    return { form, p };
  }

  // jsdom does not implement form-associated custom elements, so what the element hands to its
  // ElementInternals is recorded here; that a real form then submits it is read in a browser.
  function record(p: Picker) {
    const calls = { value: [] as unknown[], validity: [] as { flags: ValidityStateFlags; message: string }[] };
    const internals = p.internals;
    internals.setFormValue = ((v: unknown) => void calls.value.push(v)) as ElementInternals['setFormValue'];
    internals.setValidity = ((flags: ValidityStateFlags, message?: string) => void calls.validity.push({ flags, message: message ?? '' })) as ElementInternals['setValidity'];
    return calls;
  }

  it('hands its value to the form, or nothing when empty, and is valueMissing while required and empty', async () => {
    const { p } = await inForm({ required: true });
    const calls = record(p);
    p.value = 'alpha';
    await flush(p);
    expect(calls.value.at(-1)).toBe('alpha');
    expect(calls.validity.at(-1)).toEqual({ flags: {}, message: '' });
    p.value = '';
    await flush(p);
    expect(calls.value.at(-1)).toBeNull();
    expect(calls.validity.at(-1)).toEqual({ flags: { valueMissing: true }, message: 'Choose one' });
    p.required = false;
    await flush(p);
    expect(calls.validity.at(-1)).toEqual({ flags: {}, message: '' });
  });

  it('resets to the value it was written with, restores a saved one, and follows the form’s disabled state', async () => {
    const { p } = await inForm({});
    p.setAttribute('value', 'beta');
    p.remove();
    document.querySelector('form')!.append(p); // reconnected: the default is still the first one read
    await flush(p);
    p.value = 'alpha';
    p.formResetCallback();
    await flush(p);
    expect(p.value).toBe('');
    p.formStateRestoreCallback('beta');
    await flush(p);
    expect(p.value).toBe('beta');
    p.formDisabledCallback(true);
    await flush(p);
    expect(input(p).disabled).toBe(true);
    expect(p.hasAttribute('disabled')).toBe(false); // the fieldset's doing is not written onto the element
    p.formDisabledCallback(false);
    await flush(p);
    expect(input(p).disabled).toBe(false);
    p.disabled = true; // its own attribute still disables it
    await flush(p);
    expect(input(p).disabled).toBe(true);
  });
});
