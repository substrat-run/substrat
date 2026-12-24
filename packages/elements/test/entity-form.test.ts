// @vitest-environment jsdom
/**
 * `<sub-entity-form>` in jsdom: what the element draws for each kind of field, what it sends,
 * and where a refusal lands. No Web Awesome control is registered here (see vitest.config), so
 * a `wa-*` tag is a plain element whose value the test sets. What jsdom cannot see — real
 * controls, the Enter key submitting, the look — is read in a browser.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FieldSpec } from '../src/entity-form-model.js';
import type { SubEntityForm } from '../src/entity-form.js';

beforeAll(async () => {
  await import('../src/entity-form.js');
});
afterEach(() => document.body.replaceChildren());

const flush = async (el: SubEntityForm) => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
  }
};

const FIELDS: FieldSpec[] = [
  { key: 'name', label: 'Name', required: true },
  { key: 'notes', label: 'Notes', kind: 'longtext' },
  { key: 'qty', label: 'Quantity', kind: 'number' },
  { key: 'urgent', label: 'Urgent', kind: 'boolean' },
  { key: 'status', label: 'Status', kind: 'choice', options: [{ value: 'open', label: 'Open' }, { value: 'done', label: 'Done' }] },
  { key: 'due', label: 'Due', kind: 'date', nullable: true },
  { key: 'list', label: 'List', kind: 'reference', source: { read: async () => ({ entries: [], next: null, total: 0 }), follow: async () => ({ entries: [], next: null, total: 0 }) } },
];

async function formWith(props: Partial<SubEntityForm>) {
  const el = document.createElement('sub-entity-form') as SubEntityForm;
  Object.assign(el, { fields: FIELDS, ...props });
  document.body.append(el);
  await flush(el);
  return el;
}

const q = <T extends Element>(el: SubEntityForm, selector: string) => el.shadowRoot!.querySelector<T>(selector)!;
const type = (el: SubEntityForm, key: string, value: string) => {
  const control = q<HTMLInputElement>(el, `[name="${key}"]`);
  control.value = value;
  control.dispatchEvent(new Event('input', { bubbles: true }));
};
const submit = async (el: SubEntityForm) => {
  q<HTMLFormElement>(el, 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush(el);
};

describe('the controls', () => {
  it('draws the control of each kind, labelled, with the values it was given', async () => {
    const el = await formWith({
      save: async () => undefined,
      values: { name: 'Cable', notes: 'n', qty: 3, urgent: 1, status: 'done', due: '2026-03-04', list: 'l1' },
    });
    const tags = [...el.shadowRoot!.querySelectorAll('[name]')].map((c) => `${c.tagName.toLowerCase()}:${c.getAttribute('name')}`);
    expect(tags).toEqual(['wa-input:name', 'wa-textarea:notes', 'wa-input:qty', 'wa-switch:urgent', 'wa-select:status', 'sub-date-input:due', 'sub-reference-picker:list']);
    expect(q<HTMLInputElement>(el, '[name="qty"]').getAttribute('type')).toBe('number');
    expect(q<HTMLInputElement>(el, '[name="name"]').value).toBe('Cable');
    expect(q(el, '[name="urgent"]').hasAttribute('checked')).toBe(true);
    expect((q(el, '[name="due"]') as unknown as { value: string }).value).toBe('2026-03-04');
    expect(q(el, '[name="name"]').getAttribute('label')).toBe('Name');
    expect(q(el, '[name="name"]').hasAttribute('required')).toBe(true);
  });
});

describe('saving', () => {
  it('refuses an empty required field in words, without calling save, and clears it when edited', async () => {
    let calls = 0;
    const el = await formWith({ save: async () => void calls++ });
    await submit(el);
    expect(calls).toBe(0);
    expect(q(el, '[data-field="name"] .error').textContent).toBe('This is required');
    expect(q(el, '[name="name"]').getAttribute('aria-invalid')).toBe('true');
    type(el, 'name', 'x');
    await flush(el);
    expect(el.shadowRoot!.querySelector('[data-field="name"] .error')).toBeNull();
  });

  it('creates with what was typed, announces it, and empties the form for the next row', async () => {
    const sent: unknown[] = [];
    const el = await formWith({ save: async (p) => void sent.push(p) });
    let saved: unknown;
    el.addEventListener('sub-saved', (e) => (saved = (e as CustomEvent).detail));
    type(el, 'name', 'Cable');
    type(el, 'qty', '4');
    await submit(el);
    expect(sent).toEqual([{ name: 'Cable', notes: '', qty: 4, urgent: false, due: null }]);
    expect(saved).toEqual({ values: sent[0] });
    expect(q<HTMLInputElement>(el, '[name="name"]').value).toBe('');
    expect(q(el, '[role="status"]').textContent).toBe('Saved');
  });

  it('on an edit sends only what changed, and keeps the values', async () => {
    const sent: unknown[] = [];
    const el = await formWith({
      fields: FIELDS.slice(0, 3),
      values: { name: 'Cable', notes: '', qty: 1 },
      save: async (p) => void sent.push(p),
    });
    type(el, 'name', 'Wire');
    await submit(el);
    expect(sent).toEqual([{ name: 'Wire' }]);
    expect(q<HTMLInputElement>(el, '[name="name"]').value).toBe('Wire');
  });

  it('puts the server\'s refusal on the field it names and the rest above the button', async () => {
    const el = await formWith({
      save: async () => {
        throw Object.assign(new Error('bad'), { status: 400, body: { errors: [{ path: 'name', message: 'Already used' }, { path: '', message: 'Nothing saved' }] } });
      },
    });
    type(el, 'name', 'Cable');
    await submit(el);
    expect(q(el, '[data-field="name"] .error').textContent).toBe('Already used');
    expect(q(el, 'wa-callout[variant="danger"]').textContent).toContain('Nothing saved');
  });
});

describe('a conflict', () => {
  it('offers to bring in the latest while keeping the edits, and marks a field the other save also moved', async () => {
    let first = true;
    const sent: unknown[] = [];
    const el = await formWith({
      fields: FIELDS.slice(0, 2),
      values: { name: 'A', notes: '' },
      save: async (p) => {
        sent.push(p);
        if (first) {
          first = false;
          throw Object.assign(new Error('stale'), { status: 412 });
        }
      },
      load: async () => ({ name: 'Theirs', notes: 'n2' }),
    });
    type(el, 'name', 'Mine');
    await submit(el);
    expect(q(el, 'wa-callout[variant="warning"]').textContent).toContain('This changed while you were editing it.');
    expect(q<HTMLButtonElement>(el, 'wa-button[type="submit"]').hasAttribute('disabled')).toBe(true);
    q<HTMLElement>(el, 'wa-callout wa-button').click();
    await flush(el);
    expect(q<HTMLInputElement>(el, '[name="name"]').value).toBe('Mine');
    expect(q<HTMLInputElement>(el, '[name="notes"]').value).toBe('n2');
    expect(q(el, '[data-field="name"] .moved').textContent).toBe('Also changed by someone else');
    await submit(el);
    expect(sent.at(-1)).toEqual({ name: 'Mine' });
  });
});

describe('words', () => {
  it('reads its words from `labels`', async () => {
    const el = await formWith({ save: async () => undefined, labels: { refusal: () => 'Krävs' }, submitLabel: 'Spara' });
    expect(q(el, 'wa-button[type="submit"]').textContent).toBe('Spara');
    await submit(el);
    expect(q(el, '[data-field="name"] .error').textContent).toBe('Krävs');
  });
});
