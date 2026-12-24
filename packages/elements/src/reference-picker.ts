/**
 * `<sub-reference-picker>` — a searchable combobox for a reference field: a task's list, an
 * order's customer. It reads a `TableSource`-like `source`, asks for rows as the person types,
 * pages on scroll, and shows the referenced row's label rather than its id. A `wa-select` with
 * every row loaded is fine for ten rows and breaks past a few hundred; this does not load them.
 *
 * A renderer over `reference-picker-model.ts`, which decides which read answers a term and
 * drops an answer that arrives after a newer one. Styled only through Web Awesome's `--wa-*`
 * tokens. Form-associated: it submits `name=value` in a plain `<form>`, takes part in
 * `required` validation, and resets and restores with the form.
 *
 * Properties (objects and functions, so not attributes):
 *   `source`  — `{ read, follow, search?, get? }`: a `TableSource`, plus `get(id)` for the
 *               label of a value the list has not loaded (a form opened on an existing row).
 *               Without `get`, such a value shows its id.
 *   `keyOf`   — a row's id (default `row.id`)
 *   `labelOf` — a row's text (default `row.name`, then `title`, then `label`, then the id)
 *   `filters` — equality filters on every read (only the open lists)
 *   `labels`  — `Partial<ReferencePickerLabels>`, see "Words"
 * Attributes: `value` (the chosen id; `''` for none), `name`, `label`, `hint`, `placeholder`,
 *   `required`, `disabled`, `clearable` (a button that clears it; default on, never with
 *   `required`), `min-search` (the shortest term that searches; default 2), `page-size`,
 *   `debounce` (ms between a keystroke and its read; default 250).
 * Events: `sub-change` `{ value, row }` — the person chose or cleared; `change` follows it
 *   (plain, bubbling, for a form) with the value on the element.
 *
 * ## Keyboard and screen readers
 *
 * The ARIA 1.2 editable combobox with a list popup: focus stays in the text field, the
 * highlighted option is `aria-activedescendant`, and the popup is a `listbox` of `option`s.
 *
 *   ↓ / ↑      open the list; then move the highlight, wrapping. ↓ on the last row asks for
 *              the next page.
 *   Enter      choose the highlighted row (it never submits the form while the list is open). Only a
 *              row of the answer to what is typed: while a new term waits out its debounce or its read,
 *              the rows shown are the previous term's and Enter does nothing, so it never stores a
 *              stale row. A click chooses the row clicked, which is what the person was looking at.
 *   Escape     close the list and put the chosen label back, leaving a dialog open
 *   Tab        close, choosing nothing
 *
 * What the list is doing ("Loading", "3 results", "No matches") is announced through a
 * polite live region, so a person typing hears it without leaving the field.
 *
 * The field is a native `<input>` in this element's own shadow root, not a `wa-input`: an
 * `aria-activedescendant` must point at an id in the same tree, and `wa-input`'s input is in a
 * root of its own. The look is the same tokens `wa-input` reads.
 */
import '@awesome.me/webawesome/dist/components/popup/popup.js';
import '@awesome.me/webawesome/dist/components/spinner/spinner.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { isComposingEnter, type CompositionState } from './internal/composing.js';
import { fieldStyles } from './internal/field-styles.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';
import { ReferencePickerModel, type PickerState, type ReferenceSource } from './reference-picker-model.js';

export interface ReferencePickerLabels {
  placeholder: string;
  clear: string;
  loading: string;
  loadMore: string;
  noMatches: string;
  nothingHere: string;
  /** What is announced when a list lands: `more` is true while another page or a cap hides rows. */
  results(count: number, more: boolean): string;
  forbidden: string;
  failed(message: string): string;
  retry: string;
  required: string;
}

/** The picker's English words: the last fallback, and a start for a translation. */
export const REFERENCE_PICKER_LABELS: Readonly<ReferencePickerLabels> = {
  placeholder: 'Search…',
  clear: 'Clear',
  loading: 'Loading…',
  loadMore: 'Load more',
  noMatches: 'No matches',
  nothingHere: 'Nothing to choose from',
  results: (count, more) => `${count}${more ? ' or more' : ''} ${count === 1 && !more ? 'result' : 'results'}`,
  forbidden: 'You may not see these',
  failed: (message) => `Could not load: ${message}`,
  retry: 'Try again',
  required: 'Choose one',
};

const PREFIX = 'sub-reference-picker';

/** Register the picker's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerReferencePickerLabels(code: string, labels: Partial<ReferencePickerLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerReferencePickerLabels('en', REFERENCE_PICKER_LABELS);

/** Near the end of the list, in pixels: the next page is asked for. */
const NEAR_END = 32;

let nextId = 0;

const defaultLabelOf = (row: unknown, key: string): string => {
  const r = row as { name?: unknown; title?: unknown; label?: unknown };
  for (const v of [r.name, r.title, r.label]) if (typeof v === 'string' && v) return v;
  return key;
};

export class SubReferencePicker<T = unknown> extends SubstratElement {
  static formAssociated = true;
  static shadowRootOptions = { ...SubstratElement.shadowRootOptions, delegatesFocus: true };

  static properties = {
    source: { attribute: false },
    keyOf: { attribute: false },
    labelOf: { attribute: false },
    filters: { attribute: false },
    labels: { attribute: false },
    value: { reflect: true },
    name: { reflect: true },
    label: {},
    hint: {},
    placeholder: {},
    required: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
    clearable: { type: Boolean },
    minSearch: { type: Number, attribute: 'min-search' },
    pageSize: { type: Number, attribute: 'page-size' },
    debounce: { type: Number },
  };

  declare source: ReferenceSource<T> | undefined;
  declare keyOf: ((row: T) => string) | undefined;
  declare labelOf: ((row: T) => string) | undefined;
  declare filters: Readonly<Record<string, string>> | undefined;
  declare labels: Partial<ReferencePickerLabels> | undefined;
  declare value: string;
  declare name: string;
  declare label: string;
  declare hint: string;
  declare placeholder: string | undefined;
  declare required: boolean;
  declare disabled: boolean;
  declare clearable: boolean;
  declare minSearch: number;
  declare pageSize: number | undefined;
  declare debounce: number;

  readonly #id = `sub-rp-${++nextId}`;
  readonly #translations = new LabelsController<ReferencePickerLabels>(this, PREFIX, REFERENCE_PICKER_LABELS);
  #model: ReferencePickerModel<T> | undefined;
  #open = false;
  /** What the input shows while the person types; null when it shows the chosen label. */
  #typed: string | null = null;
  /** The row the value names, once read. `undefined` while it is being read, `null` when it cannot be. */
  #chosen: T | null | undefined;
  #chosenFor = '';
  #timer: ReturnType<typeof setTimeout> | undefined;
  #composition: CompositionState = { composing: false, endedAt: null };
  #defaultValue = '';
  #defaultRead = false;
  #formDisabled = false;

  /** Disabled by its own attribute or by a disabled fieldset around it. */
  get #off(): boolean {
    return this.disabled || this.#formDisabled;
  }

  constructor() {
    super();
    this.value = '';
    this.name = '';
    this.label = '';
    this.hint = '';
    this.required = false;
    this.disabled = false;
    this.clearable = true;
    this.minSearch = 2;
    this.debounce = 250;
  }

  // ----- form association -----

  get form(): HTMLFormElement | null {
    return this.internals?.form ?? null;
  }
  get validity(): ValidityState {
    return this.internals.validity;
  }
  get validationMessage(): string {
    return this.internals.validationMessage;
  }
  checkValidity(): boolean {
    return this.internals.checkValidity();
  }
  reportValidity(): boolean {
    return this.internals.reportValidity();
  }
  formResetCallback(): void {
    this.#setValue(this.#defaultValue, false);
  }
  /** A disabled `<fieldset>` disables it without writing the `disabled` attribute, so enabling the fieldset again can undo it. */
  formDisabledCallback(disabled: boolean): void {
    this.#formDisabled = disabled;
    this.requestUpdate();
  }
  formStateRestoreCallback(state: string | File | FormData | null): void {
    if (typeof state === 'string') this.#setValue(state, false);
  }

  connectedCallback(): void {
    super.connectedCallback();
    // `value` reflects, so only the first connection sees the author's own.
    if (!this.#defaultRead) this.#defaultValue = this.getAttribute('value') ?? '';
    this.#defaultRead = true;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.#timer);
  }

  // ----- words and rows -----

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  get #words(): ReferencePickerLabels {
    return this.#translations.resolve(this.#lang, this.labels);
  }

  #key = (row: T): string => (this.keyOf ?? ((r: T) => String((r as { id?: unknown }).id)))(row);
  #text = (row: T): string => (this.labelOf ? this.labelOf(row) : defaultLabelOf(row, this.#key(row)));

  /** The text the closed field shows: the chosen row's label, or its id while that cannot be read. */
  get #shown(): string {
    if (this.value === '') return '';
    if (this.#chosen === undefined) return '';
    return this.#chosen === null ? this.value : this.#text(this.#chosen);
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const picks = ['source', 'keyOf', 'minSearch', 'pageSize', 'filters'].some((k) => changed.has(k));
    if (picks && this.source) {
      this.#model = new ReferencePickerModel<T>(this.source, () => this.requestUpdate(), {
        keyOf: this.#key,
        minSearch: this.minSearch,
        pageSize: this.pageSize ?? null,
        filters: this.filters,
      });
      if (this.#open) void this.#model.search(this.#typed ?? '');
    }
    if (changed.has('source')) this.#chosenFor = '';
    if (changed.has('value') || changed.has('source')) this.#read();
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has('value') || changed.has('required') || changed.has('disabled') || changed.has('label')) this.#syncForm();
    if (this.#open) {
      const active = this.renderRoot.querySelector('[role="option"][data-active]');
      active?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  /** Read the row the value names, for its label. */
  #read(): void {
    const id = this.value;
    if (id === '') {
      this.#chosen = null;
      this.#chosenFor = '';
      return;
    }
    if (this.#chosenFor === id && this.#chosen !== undefined) return;
    this.#chosenFor = id;
    this.#chosen = undefined;
    const model = this.#model;
    void (model ? model.resolve(id) : Promise.resolve(null)).then((row) => {
      if (this.#chosenFor !== id) return;
      this.#chosen = row;
      this.requestUpdate();
    });
  }

  #syncForm(): void {
    const internals = this.internals;
    if (!internals?.setFormValue) return;
    internals.setFormValue(this.value === '' ? null : this.value);
    const missing = this.required && this.value === '';
    const anchor = this.renderRoot.querySelector<HTMLElement>('input') ?? undefined;
    internals.setValidity(missing ? { valueMissing: true } : {}, missing ? this.#words.required : '', anchor);
  }

  // ----- the list -----

  #openList(): void {
    if (this.#open || this.#off) return;
    this.#open = true;
    void this.#model?.search(this.#typed ?? '');
    this.requestUpdate();
  }

  /** True when the rows on screen answer what is typed: nothing is debounced or in flight, and the last read was for this term. */
  get #current(): boolean {
    const state = this.#model?.state;
    return this.#timer === undefined && state?.phase === 'ready' && state.answered === (this.#typed ?? '').trim();
  }

  #closeList(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#open && this.#typed === null) return;
    this.#open = false;
    this.#typed = null;
    this.#model?.reset();
    this.requestUpdate();
  }

  #choose(row: T): void {
    this.#chosen = row;
    this.#setValue(this.#key(row), true, row);
    this.#closeList();
  }

  #clear(): void {
    this.#chosen = null;
    this.#setValue('', true, null);
    this.#closeList();
    this.renderRoot.querySelector<HTMLInputElement>('input')?.focus();
  }

  #setValue(value: string, announce: boolean, row?: T | null): void {
    if (value === this.value && !announce) return;
    this.#chosenFor = value;
    if (row === undefined) this.#chosen = undefined;
    this.value = value;
    if (announce) {
      this.dispatchEvent(new CustomEvent('sub-change', { bubbles: true, composed: true, detail: { value, row: row ?? null } }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  #onInput(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    this.#typed = text;
    this.#open = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#model?.search(text);
    }, this.debounce);
    this.requestUpdate();
  }

  #onKeydown(event: KeyboardEvent): void {
    const model = this.#model;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (!this.#open) return this.#openList();
        const down = event.key === 'ArrowDown';
        const rows = model?.state.rows ?? [];
        const last = rows.length > 0 && model?.state.active === this.#key(rows[rows.length - 1]!);
        if (down && last && model?.state.next) {
          // Past the last row with more to come: stay, and land on the first new row once it is here.
          const had = rows.length;
          void model.more().then(() => {
            if (model.state.rows.length > had) model.move(1);
          });
          return;
        }
        model?.move(down ? 1 : -1);
        return;
      }
      case 'Enter': {
        if (!this.#open || isComposingEnter(event, this.#composition)) return;
        // Never submits a form while the list is open. And only a row of an answer to what is typed is
        // chosen: while a new term waits out its debounce or its read, the rows are the old term's, so
        // Enter does nothing until they are replaced.
        event.preventDefault();
        if (!this.#current) return;
        const row = model?.state.rows.find((r) => this.#key(r) === model.state.active);
        if (row) this.#choose(row);
        return;
      }
      case 'Escape':
        if (!this.#open) return;
        // Not a dialog's: the list closes first.
        event.preventDefault();
        event.stopPropagation();
        this.#closeList();
        return;
      case 'Tab':
        this.#closeList();
        return;
    }
  }

  /** A click anywhere on the field focuses it and opens the list. */
  #onControlClick(): void {
    this.renderRoot.querySelector<HTMLInputElement>('input')?.focus();
    this.#openList();
  }

  #onScroll(event: Event): void {
    const el = event.currentTarget as HTMLElement;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_END) void this.#model?.more();
  }

  /** The text announced for the list's state, or '' while it holds nothing to say. */
  #announcement(state: PickerState<T>, words: ReferencePickerLabels): string {
    if (!this.#open) return '';
    switch (state.phase) {
      case 'loading':
        return words.loading;
      case 'forbidden':
        return words.forbidden;
      case 'failed':
        return words.failed(state.message ?? '');
      case 'ready':
        return state.rows.length === 0 ? (state.term ? words.noMatches : words.nothingHere) : words.results(state.rows.length, state.next !== null || state.capped);
      default:
        return '';
    }
  }

  static css = [
    fieldStyles,
    css`
      :host {
        position: relative;
      }
      .list {
        max-height: min(20rem, var(--auto-size-available-height, 20rem));
        overflow-y: auto;
        margin: 0;
        padding: var(--wa-space-3xs);
        list-style: none;
      }
      .option {
        padding: var(--wa-space-2xs) var(--wa-space-xs);
        border-radius: var(--wa-border-radius-s);
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .option[data-active] {
        background: var(--wa-color-neutral-fill-quiet);
      }
      .option[aria-selected='true'] {
        font-weight: var(--wa-font-weight-semibold);
      }
      .option[aria-selected='true']::after {
        content: '✓';
        margin-inline-start: var(--wa-space-xs);
      }
      @media (forced-colors: active) {
        .option[data-active] {
          outline: 2px solid Highlight;
        }
      }
      .note {
        display: flex;
        align-items: center;
        gap: var(--wa-space-xs);
        padding: var(--wa-space-xs) var(--wa-space-s);
        color: var(--wa-form-control-hint-color);
        font-size: var(--wa-font-size-s);
      }
      .note button {
        font: inherit;
        color: var(--wa-color-text-link);
        background: none;
        border: 0;
        padding: 0;
        cursor: pointer;
        text-decoration: underline;
      }
      .note wa-spinner {
        font-size: 1em;
      }
      wa-popup::part(popup) {
        z-index: var(--wa-z-index-dropdown, 900);
      }
    `,
  ];

  render() {
    const words = this.#words;
    const lang = this.#lang;
    const state = this.#model?.state;
    const open = this.#open && !this.#off;
    const listId = `${this.#id}-list`;
    const text = this.#typed ?? this.#shown;
    const showClear = this.clearable && !this.required && !this.#off && this.value !== '';
    const activeAt = open && state?.active ? state.rows.findIndex((r) => this.#key(r) === state.active) : -1;
    const activeId = activeAt >= 0 ? `${this.#id}-o-${activeAt}` : undefined;
    return html`
      <div class="field" part="field">
        ${this.label ? html`<label class="label" part="label" for="input">${this.label}</label>` : nothing}
        <wa-popup placement="bottom-start" sync="width" flip shift auto-size="vertical" auto-size-padding="8" distance="4" ?active=${open}>
          <div class="control" part="control" slot="anchor" @click=${() => this.#onControlClick()}>
            <input
              id="input"
              role="combobox"
              type="text"
              autocomplete="off"
              spellcheck="false"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded=${open ? 'true' : 'false'}
              aria-controls=${listId}
              aria-activedescendant=${activeId ?? nothing}
              aria-describedby=${this.hint ? 'hint' : nothing}
              aria-busy=${this.value !== '' && this.#chosen === undefined ? 'true' : nothing}
              aria-required=${this.required ? 'true' : nothing}
              placeholder=${this.placeholder ?? words.placeholder}
              ?disabled=${this.#off}
              .value=${text}
              @input=${this.#onInput}
              @keydown=${this.#onKeydown}
              @focus=${(e: FocusEvent) => (e.target as HTMLInputElement).select()}
              @blur=${() => this.#closeList()}
              @compositionstart=${() => (this.#composition.composing = true)}
              @compositionend=${(e: Event) => {
                this.#composition = { composing: false, endedAt: e.timeStamp };
              }}
            />
            ${showClear
              ? html`<button type="button" part="clear" tabindex="-1" aria-label=${words.clear} @mousedown=${(e: Event) => e.preventDefault()} @click=${(e: Event) => {
                  e.stopPropagation();
                  this.#clear();
                }}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
                </button>`
              : nothing}
            <svg viewBox="0 0 16 16" aria-hidden="true" style="flex:none;opacity:.6"><path d="M4 6l4 4 4-4" /></svg>
          </div>
          <div class="panel" part="panel" lang=${lang} @mousedown=${(e: Event) => e.preventDefault()}>
            <ul class="list" part="list" id=${listId} role="listbox" aria-label=${this.label || words.placeholder} @scroll=${this.#onScroll}>
              ${repeat(
                state?.rows ?? [],
                (row) => this.#key(row),
                (row, index) => {
                  const key = this.#key(row);
                  return html`<li
                    class="option"
                    part="option"
                    role="option"
                    id="${this.#id}-o-${index}"
                    aria-selected=${key === this.value ? 'true' : 'false'}
                    ?data-active=${key === state?.active}
                    @mousemove=${() => this.#model?.highlight(key)}
                    @click=${() => this.#choose(row)}
                  >
                    ${this.#text(row)}
                  </li>`;
                },
              )}
            </ul>
            ${this.#note(state, words)}
          </div>
        </wa-popup>
        ${this.hint ? html`<div class="hint" id="hint" part="hint">${this.hint}</div>` : nothing}
        <div class="visually-hidden" role="status" aria-live="polite">${state ? this.#announcement(state, words) : ''}</div>
      </div>
    `;
  }

  /** What stands under the options: that it is loading, why it is empty, that more can be had. */
  #note(state: PickerState<T> | undefined, words: ReferencePickerLabels) {
    if (!state) return nothing;
    if (state.phase === 'loading' && state.rows.length === 0)
      return html`<div class="note"><wa-spinner></wa-spinner>${words.loading}</div>`;
    if (state.phase === 'forbidden') return html`<div class="note">${words.forbidden}</div>`;
    if (state.phase === 'failed')
      return html`<div class="note">${words.failed(state.message ?? '')}<button type="button" @click=${() => void this.#model?.search(state.term)}>${words.retry}</button></div>`;
    if (state.phase === 'ready' && state.rows.length === 0)
      return html`<div class="note">${state.term ? words.noMatches : words.nothingHere}</div>`;
    if (state.loadingMore) return html`<div class="note"><wa-spinner></wa-spinner>${words.loading}</div>`;
    if (state.message) return html`<div class="note">${words.failed(state.message)}<button type="button" @click=${() => void this.#model?.more()}>${words.retry}</button></div>`;
    if (state.next !== null) return html`<div class="note"><button type="button" @click=${() => void this.#model?.more()}>${words.loadMore}</button></div>`;
    return nothing;
  }
}

if (!customElements.get('sub-reference-picker')) customElements.define('sub-reference-picker', SubReferencePicker);

declare global {
  interface HTMLElementTagNameMap {
    'sub-reference-picker': SubReferencePicker;
  }
}
