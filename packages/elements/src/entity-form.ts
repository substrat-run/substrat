/**
 * `<sub-entity-form>` — a form for one entity, built from a list of fields: a text box, a
 * number, money, a switch, a choice, a date, or a reference to another entity (through
 * `<sub-reference-picker>`). It checks what it can before sending, shows the server's own
 * refusals on the fields they name, and handles the "someone else saved first" round trip.
 * Without it every CRUD screen hand-rolls the same labels, errors, disabled-while-saving and
 * conflict handling, and each does it a little differently.
 *
 * A renderer over `entity-form-model.ts`, which holds the draft, the payload, the mapping of a
 * refusal onto fields and the conflict round trip. The controls are Web Awesome's free ones and
 * this package's own pickers; styled only through `--wa-*` tokens.
 *
 * Properties (objects and functions, so not attributes):
 *   `fields` — `FieldSpec[]`: `{ key, label, kind?, required?, nullable?, hint?, readOnly?,
 *              options? (choice), source? (reference) }`. `kind` is `text` (default),
 *              `longtext`, `number`, `money`, `boolean`, `date`, `datetime`, `choice`, `reference`.
 *   `values` — the row being edited. Absent, the form creates: it sends every field, and an
 *              edit sends only the fields that changed.
 *   `save`   — `(payload) => Promise`. A refusal is a thrown error with `status`, and `errors`
 *              (or `body.errors`) as `[{ path, message }]` — a generated client's `ApiError` is one.
 *   `load`   — `() => Promise<values>`, the latest row, read after a 412. A generated client
 *              remembers the ETag it read and sends it as `If-Match` on the next write, so the
 *              form never touches the header.
 *   `labels` — `Partial<EntityFormLabels>`, see "Words"
 * Attributes: `submit-label`. A created row empties the form for the next one; an edit keeps it.
 * Events: `sub-saved` `{ values }` — `save` resolved; the payload that was sent.
 *
 * ## Errors
 *
 * A required field left empty, a number that is not one and money that is not a decimal are
 * refused before `save` is called. A 400 or 422 puts each `errors` entry on the field its path
 * starts with, and the rest above the buttons. A 403 says the person may not do this, rather
 * than that it failed. A 412 says the row changed, and offers to bring in the latest while keeping
 * what the person typed (a field the other save also changed is marked), or to drop their edits.
 *
 * ## Words
 *
 * `labels`, then the registry for `lang` (`registerEntityFormLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/callout/callout.js';
import '@awesome.me/webawesome/dist/components/input/input.js';
import '@awesome.me/webawesome/dist/components/option/option.js';
import '@awesome.me/webawesome/dist/components/select/select.js';
import '@awesome.me/webawesome/dist/components/switch/switch.js';
import '@awesome.me/webawesome/dist/components/textarea/textarea.js';
import { css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import './date-input.js';
import './reference-picker.js';
import {
  EntityFormModel,
  type FieldSpec,
  type FormState,
  type FormRefusal,
  type Values,
} from './entity-form-model.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export interface EntityFormLabels {
  submit: string;
  saving: string;
  saved: string;
  /** A client-side refusal, by kind. */
  refusal(kind: FormRefusal): string;
  forbidden: string;
  /** The row changed under the person; what the two buttons do follows. */
  conflict: string;
  conflictKeep: string;
  conflictDiscard: string;
  reloading: string;
  /** Shown on a field the other save also changed. */
  movedUnder: string;
  noneChosen: string;
}

/** The form's English words: the last fallback, and a start for a translation. */
export const ENTITY_FORM_LABELS: Readonly<EntityFormLabels> = {
  submit: 'Save',
  saving: 'Saving…',
  saved: 'Saved',
  refusal: (kind) => ({ required: 'This is required', number: 'Enter a number', decimal: 'Enter an amount like 12.50', clear: 'This cannot be left empty' })[kind],
  forbidden: 'You may not do this',
  conflict: 'This changed while you were editing it.',
  conflictKeep: 'Bring in the latest, keep my edits',
  conflictDiscard: 'Discard my edits',
  reloading: 'Loading the latest…',
  movedUnder: 'Also changed by someone else',
  noneChosen: '—',
};

const PREFIX = 'sub-entity-form';

/** Register the form's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerEntityFormLabels(code: string, labels: Partial<EntityFormLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerEntityFormLabels('en', ENTITY_FORM_LABELS);

let nextId = 0;

export class SubEntityForm extends SubstratElement {
  static properties = {
    fields: { attribute: false },
    values: { attribute: false },
    save: { attribute: false },
    load: { attribute: false },
    labels: { attribute: false },
    submitLabel: { attribute: 'submit-label' },
  };

  declare fields: readonly FieldSpec[];
  declare values: Values | undefined;
  declare save: ((payload: Values) => Promise<unknown>) | undefined;
  declare load: (() => Promise<Values>) | undefined;
  declare labels: Partial<EntityFormLabels> | undefined;
  declare submitLabel: string | undefined;

  readonly #id = `sub-ef-${++nextId}`;
  readonly #translations = new LabelsController<EntityFormLabels>(this, PREFIX, ENTITY_FORM_LABELS);
  #model: EntityFormModel | undefined;
  /** Bumped to re-create the controls (a reset), since a control keeps its own value. */
  #epoch = 0;
  #sent: Values = {};
  #shape = '';
  #row: string | null = null;

  constructor() {
    super();
    this.fields = [];
  }

  static css = [
    css`
      :host {
        display: block;
        font-family: var(--wa-font-family-body);
        font-size: var(--wa-font-size-m);
        color: var(--wa-form-control-value-color);
      }
      form {
        display: flex;
        flex-direction: column;
        gap: var(--wa-space-m);
      }
      .field {
        display: flex;
        flex-direction: column;
        gap: var(--wa-space-3xs);
      }
      .field > * {
        width: 100%;
      }
      .error,
      .moved {
        font-size: var(--wa-font-size-s);
      }
      .error {
        color: var(--wa-color-danger-on-quiet, var(--wa-color-danger-fill-loud));
      }
      .moved {
        color: var(--wa-color-warning-on-quiet, var(--wa-color-warning-fill-loud));
      }
      .actions {
        display: flex;
        align-items: center;
        gap: var(--wa-space-s);
      }
      .status {
        font-size: var(--wa-font-size-s);
        color: var(--wa-form-control-hint-color);
      }
      .row {
        display: flex;
        gap: var(--wa-space-s);
        margin-block-start: var(--wa-space-xs);
      }
    `,
  ];

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  get #words(): EntityFormLabels {
    return this.#translations.resolve(this.#lang, this.labels);
  }

  /** The state the form is in; a model is made when `fields`, `values`, `save` or `load` is set. */
  get state(): FormState | undefined {
    return this.#model?.state;
  }

  /** The fields' keys and kinds: a change in them is a different form, anything else is the same one re-rendered. */
  static #shapeOf = (fields: readonly FieldSpec[]) => fields.map((f) => `${f.key}:${f.kind ?? 'text'}`).join('|');

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (!changed.has('fields') && !changed.has('values') && this.#model) return;
    const shape = SubEntityForm.#shapeOf(this.fields);
    const row = this.values === undefined ? null : String(this.values.id ?? '');
    const model = this.#model;
    // A different form, or another row, starts over. The same row with new values, a new
    // `save` or `load` function, or a new `fields` array of the same shape, does not: it would
    // wipe what the person typed. `save` and `load` are read when they are called.
    if (!model || shape !== this.#shape || row !== this.#row) {
      this.#epoch++;
      this.#shape = shape;
      this.#row = row;
      this.#model = new EntityFormModel(
        this.fields,
        { save: (payload) => this.#send(payload), load: () => (this.load ? this.load() : Promise.reject(new Error('no load'))) },
        () => this.requestUpdate(),
        this.values,
      );
      return;
    }
    model.fields = this.fields;
    if (changed.has('values') && this.values !== undefined) model.rebase(this.values);
  }

  async #send(payload: Values): Promise<unknown> {
    this.#sent = payload;
    if (!this.save) throw new Error('<sub-entity-form> has no save');
    return this.save(payload);
  }

  async #submit(event: Event): Promise<void> {
    event.preventDefault();
    const model = this.#model;
    if (!model) return;
    await model.submit();
    const first = this.fields.find((f) => f.key in model.state.errors);
    if (first) {
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>(`[data-field="${first.key}"] [name]`)?.focus();
    }
    if (model.state.phase !== 'saved') return;
    this.dispatchEvent(new CustomEvent('sub-saved', { bubbles: true, composed: true, detail: { values: this.#sent } }));
    if (this.values === undefined) {
      model.clear();
      this.#epoch++;
    }
  }

  #control(field: FieldSpec, state: FormState): TemplateResult {
    const words = this.#words;
    const id = `${this.#id}-${field.key}`;
    const raw = state.draft[field.key];
    const text = typeof raw === 'string' ? raw : '';
    const refusal = state.errors[field.key];
    const message =
      refusal === undefined ? undefined : refusal === 'required' || refusal === 'number' || refusal === 'decimal' || refusal === 'clear' ? words.refusal(refusal) : refusal;
    const moved = state.movedUnder.includes(field.key) ? words.movedUnder : undefined;
    const busy = state.phase === 'saving' || state.phase === 'reloading';
    const off = busy || (field.readOnly === true);
    const set = (value: string | boolean) => this.#model?.change(field.key, value);
    const kind = field.kind ?? 'text';
    // A message belongs INSIDE the control's own hint slot: Web Awesome points the inner input's
    // `aria-describedby` at that region, which is the only way a message reaches the real input
    // across the shadow boundary (an id reference does not cross it, and ARIA on the host is not
    // forwarded). The controls this package draws take it as their `hint`, which they describe the same way.
    const noted = () => (message === undefined && moved === undefined ? nothing : html`<span slot="hint">${field.hint ? `${field.hint} ` : ''}${message === undefined ? nothing : html`<span class="error" role="alert">${message}</span>`}${moved === undefined ? nothing : html` <span class="moved">${moved}</span>`}</span>`);
    const hintText = [message, moved].filter(Boolean).join(' ') || (field.hint ?? '');
    const invalid = message === undefined ? nothing : '';
    let control: TemplateResult;
    switch (kind) {
      case 'longtext':
        control = html`<wa-textarea id=${id} name=${field.key} label=${field.label} hint=${field.hint ?? ''} .value=${text} data-user-invalid=${invalid}
          ?required=${field.required} ?readonly=${field.readOnly === true} ?disabled=${busy}
          @input=${(e: Event) => set((e.target as HTMLTextAreaElement).value)}>${noted()}</wa-textarea>`;
        break;
      case 'boolean':
        control = html`<wa-switch id=${id} name=${field.key} ?checked=${raw === true} ?disabled=${off} hint=${field.hint ?? ''}
          @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}>${field.label}${noted()}</wa-switch>`;
        break;
      case 'choice':
        control = html`<wa-select id=${id} name=${field.key} label=${field.label} hint=${field.hint ?? ''} .value=${text} data-user-invalid=${invalid}
          ?required=${field.required} ?disabled=${off}
          @change=${(e: Event) => set((e.target as HTMLSelectElement).value)}>
          ${field.required || field.nullable === false ? nothing : html`<wa-option value="">${words.noneChosen}</wa-option>`}
          ${repeat(field.options ?? [], (o) => o.value, (o) => html`<wa-option value=${o.value}>${o.label}</wa-option>`)}
          ${noted()}
        </wa-select>`;
        break;
      case 'date':
      case 'datetime':
        control = html`<sub-date-input id=${id} name=${field.key} type=${kind} label=${field.label} hint=${hintText} .value=${text}
          ?required=${field.required} ?disabled=${off} min=${field.min ?? nothing} max=${field.max ?? nothing} lang=${this.#lang}
          @sub-change=${(e: CustomEvent<{ value: string }>) => set(e.detail.value ?? '')}></sub-date-input>`;
        break;
      case 'reference':
        control = html`<sub-reference-picker id=${id} name=${field.key} label=${field.label} hint=${hintText} .value=${text}
          .source=${field.source} .filters=${field.filters} .keyOf=${field.keyOf} .labelOf=${field.labelOf}
          ?required=${field.required} ?disabled=${off} lang=${this.#lang}
          @sub-change=${(e: CustomEvent<{ value: string }>) => set(e.detail.value ?? '')}></sub-reference-picker>`;
        break;
      default:
        control = html`<wa-input id=${id} name=${field.key} label=${field.label} hint=${field.hint ?? ''} .value=${text} data-user-invalid=${invalid}
          type=${kind === 'number' ? 'number' : 'text'} inputmode=${kind === 'money' ? 'decimal' : kind === 'number' ? 'numeric' : nothing}
          step=${kind === 'number' ? 'any' : nothing} placeholder=${field.placeholder ?? ''}
          ?required=${field.required} ?readonly=${field.readOnly === true} ?disabled=${busy}
          @input=${(e: Event) => set((e.target as HTMLInputElement).value)}>${noted()}</wa-input>`;
    }
    return html`<div class="field" data-field=${field.key}>${control}</div>`;
  }

  render() {
    const model = this.#model;
    if (!model) return nothing;
    const words = this.#words;
    const state = model.state;
    const busy = state.phase === 'saving' || state.phase === 'reloading';
    return html`<form novalidate @submit=${this.#submit}>
      ${repeat(this.fields, (f) => `${this.#epoch}:${f.key}`, (f) => this.#control(f, state))}
      ${state.phase === 'conflict' || state.phase === 'reloading'
        ? html`<wa-callout variant="warning" role="alert">
            ${words.conflict}
            <div class="row">
              <wa-button size="small" ?disabled=${busy} @click=${() => void model.reload({ keepMine: true })}>${words.conflictKeep}</wa-button>
              <wa-button size="small" variant="neutral" appearance="outlined" ?disabled=${busy} @click=${() => void model.reload({ keepMine: false })}>${words.conflictDiscard}</wa-button>
            </div>
          </wa-callout>`
        : nothing}
      ${state.forbidden ? html`<wa-callout variant="danger" role="alert">${words.forbidden}</wa-callout>` : nothing}
      ${state.formError ? html`<wa-callout variant="danger" role="alert">${state.formError}</wa-callout>` : nothing}
      <div class="actions">
        <wa-button type="submit" variant="brand" ?disabled=${busy || state.phase === 'conflict'}>${this.submitLabel ?? words.submit}</wa-button>
        <span class="status" role="status">${state.phase === 'saving' ? words.saving : state.phase === 'reloading' ? words.reloading : state.phase === 'saved' ? words.saved : ''}</span>
      </div>
    </form>`;
  }
}

if (!customElements.get('sub-entity-form')) customElements.define('sub-entity-form', SubEntityForm);

declare global {
  interface HTMLElementTagNameMap {
    'sub-entity-form': SubEntityForm;
  }
}
