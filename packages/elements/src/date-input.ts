/**
 * `<sub-date-input>` — a date, a date and time, or a range of dates, typed or picked from a
 * calendar popover. A free-core stand-in for Web Awesome's Pro date picker.
 *
 * A renderer over `date-input-model.ts`, which holds the calendar arithmetic, the typed-date
 * reading and the range rules. Styled only through Web Awesome's `--wa-*` tokens; the popup is
 * Web Awesome's free `wa-popup`. Form-associated: it submits `name=value`, takes part in
 * `required`, `min` and `max` validation, and resets and restores with the form.
 *
 * Attributes:
 *   `type`     — `date` (default), `datetime` or `range`
 *   `value`    — `date`: `2026-03-04`. `datetime`: the wall-clock `2026-03-04T14:30`, or an instant
 *                (`2026-03-04T13:30:00Z`, shown in the browser's zone). `range`: the ISO interval
 *                `2026-03-01/2026-03-07`. `''` for none.
 *   `name`, `label`, `hint`, `required`, `disabled`
 *   `min`, `max` — `YYYY-MM-DD`: days outside are not offered, and a typed one is refused
 *   `week-start` — the first day of the week, 0 (Sunday) to 6; default the language's
 * Events: `sub-change` — `{ value }`, plus `instant` (the UTC instant of a datetime, which is what
 *   a form submits for one) or `start` and `end` (a range); then a plain `change`. A range fires
 *   once both ends are picked.
 *
 * ## Typing
 *
 * The field is a text input that reads a date in the page's language (`3/4/2026` is 4 March in
 * `en-US`, 3 April in `en-GB`) and always as ISO. It is read when the person leaves the field or
 * presses Enter; one that is not a date keeps what was typed and says so, rather than erasing it.
 *
 * ## The calendar
 *
 * The ARIA date-picker dialog: the calendar button has `aria-haspopup="dialog"`, and opening moves
 * focus onto a day in a `grid`. Arrows move by a day or a week, Home and End to the week's ends,
 * PageUp and PageDown by a month (with Shift, a year), Enter or Space picks, Escape closes and
 * returns to the field. ↓ in the field opens it too. A range's first pick is announced and
 * the second ends it. A datetime's pick leaves it open on the time, which starts at 00:00.
 *
 * ## Words
 *
 * `labels`, then the registry for `lang` (`registerDateInputLabels('sv', {…})`), then English.
 * `lang` also decides the date order, the month and day names, and the week's first day.
 */
import '@awesome.me/webawesome/dist/components/popup/popup.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import {
  addMonths,
  clamp,
  formatDate,
  formatRange,
  inRange,
  instantOf,
  isDate,
  isDisabled,
  monthGrid,
  moveFocus,
  parseDate,
  parseRange,
  parseTime,
  pickInRange,
  splitWall,
  wallOf,
  weekOrder,
  weekStartOf,
  type IsoDate,
  type Range,
} from './date-input-model.js';
import { fieldStyles } from './internal/field-styles.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export type DateInputType = 'date' | 'datetime' | 'range';

export interface DateInputLabels {
  chooseDate: string;
  chooseRange: string;
  previousMonth: string;
  nextMonth: string;
  today: string;
  clear: string;
  done: string;
  time: string;
  required: string;
  notADate: string;
  notARange: string;
  before(min: string): string;
  after(max: string): string;
  /** Announced after a range's first pick. */
  rangeStarted(start: string): string;
  /** Announced when a day or range is chosen. */
  picked(text: string): string;
}

/** The date input's English words: the last fallback, and a start for a translation. */
export const DATE_INPUT_LABELS: Readonly<DateInputLabels> = {
  chooseDate: 'Choose date',
  chooseRange: 'Choose dates',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  today: 'Today',
  clear: 'Clear',
  done: 'Done',
  time: 'Time',
  required: 'Choose a date',
  notADate: 'Not a date',
  notARange: 'Not a range of dates',
  before: (min) => `Not before ${min}`,
  after: (max) => `Not after ${max}`,
  rangeStarted: (start) => `Start ${start}. Choose the end date.`,
  picked: (text) => `${text} chosen`,
};

const PREFIX = 'sub-date-input';

/** Register the date input's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerDateInputLabels(code: string, labels: Partial<DateInputLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerDateInputLabels('en', DATE_INPUT_LABELS);

/** The browser's today, as a calendar date. */
const todayIso = (): IsoDate => {
  const d = new Date();
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let nextId = 0;

export class SubDateInput extends SubstratElement {
  static formAssociated = true;
  static shadowRootOptions = { ...SubstratElement.shadowRootOptions, delegatesFocus: true };

  static properties = {
    labels: { attribute: false },
    type: { reflect: true },
    value: { reflect: true },
    name: { reflect: true },
    label: {},
    hint: {},
    required: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
    min: {},
    max: {},
    weekStart: { type: Number, attribute: 'week-start' },
  };

  declare labels: Partial<DateInputLabels> | undefined;
  declare type: DateInputType;
  declare value: string;
  declare name: string;
  declare label: string;
  declare hint: string;
  declare required: boolean;
  declare disabled: boolean;
  declare min: string | undefined;
  declare max: string | undefined;
  declare weekStart: number | undefined;

  readonly #id = `sub-di-${++nextId}`;
  readonly #translations = new LabelsController<DateInputLabels>(this, PREFIX, DATE_INPUT_LABELS);
  #open = false;
  /** The day the grid has focus on, and the month it shows. */
  #view: IsoDate = todayIso();
  /** What is typed and not yet read, or null while the field shows the value. */
  #typed: string | null = null;
  #badInput = false;
  /** A range with its first end picked and not its second. */
  #partial: Range | null = null;
  #focusGrid = false;
  #said = '';
  #defaultValue = '';

  constructor() {
    super();
    this.type = 'date';
    this.value = '';
    this.name = '';
    this.label = '';
    this.hint = '';
    this.required = false;
    this.disabled = false;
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
    this.#typed = null;
    this.#badInput = false;
    this.value = this.#defaultValue;
  }
  formDisabledCallback(disabled: boolean): void {
    this.disabled = disabled;
  }
  formStateRestoreCallback(state: string | File | FormData | null): void {
    if (typeof state === 'string') this.value = state;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.#defaultValue = this.getAttribute('value') ?? '';
  }

  /** The UTC instant of a datetime's value, or null for any other type or an incomplete one. */
  get instant(): string | null {
    return this.type === 'datetime' ? instantOf(wallOf(this.value) ?? '') : null;
  }

  // ----- the value, as the type reads it -----

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  get #words(): DateInputLabels {
    return this.#translations.resolve(this.#lang, this.labels);
  }

  get #first(): number {
    return this.weekStart !== undefined && this.weekStart >= 0 && this.weekStart <= 6 ? this.weekStart : weekStartOf(this.#lang);
  }

  /** The value as a wall datetime (datetime) — normalised, so an instant reads in the browser's zone. */
  get #wall(): string {
    return this.type === 'datetime' ? (wallOf(this.value) ?? '') : '';
  }

  get #range(): Range {
    return this.#partial ?? parseRange(this.value) ?? { start: '', end: '' };
  }

  /** The day the value names, or the range's start. */
  get #selectedDay(): IsoDate {
    if (this.type === 'range') return this.#range.start;
    if (this.type === 'datetime') return splitWall(this.#wall)?.date ?? '';
    return isDate(this.value) ? this.value : '';
  }

  /** The value as the field writes it. */
  get #shown(): string {
    const lang = this.#lang;
    if (this.type === 'range') {
      const r = this.#range;
      return r.start ? `${formatDate(r.start, lang)} – ${r.end ? formatDate(r.end, lang) : ''}`.trimEnd() : '';
    }
    if (this.type === 'datetime') {
      const w = splitWall(this.#wall);
      return w ? `${formatDate(w.date, lang)} ${w.time}` : '';
    }
    return isDate(this.value) ? formatDate(this.value, lang) : '';
  }

  /** What the form submits: the day, the instant, or the interval. */
  get #submitted(): string {
    if (this.type === 'datetime') return this.instant ?? '';
    if (this.type === 'range') return parseRange(this.value)?.end ? this.value : '';
    return isDate(this.value) ? this.value : '';
  }

  // ----- validity -----

  #problem(): { flags: ValidityStateFlags; message: string } | null {
    const w = this.#words;
    if (this.#badInput) return { flags: { badInput: true }, message: this.type === 'range' ? w.notARange : w.notADate };
    const days = this.type === 'range' ? [this.#range.start, this.#range.end].filter(Boolean) : this.#selectedDay ? [this.#selectedDay] : [];
    if (this.required && this.#submitted === '') return { flags: { valueMissing: true }, message: w.required };
    const lang = this.#lang;
    if (this.min && isDate(this.min) && days.some((d) => d < this.min!)) return { flags: { rangeUnderflow: true }, message: w.before(formatDate(this.min, lang)) };
    if (this.max && isDate(this.max) && days.some((d) => d > this.max!)) return { flags: { rangeOverflow: true }, message: w.after(formatDate(this.max, lang)) };
    return null;
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has('value') || changed.has('type')) {
      // A value set from outside replaces whatever was being typed or half picked.
      if (changed.has('type')) this.#open = false;
      this.#partial = null;
    }
  }

  protected updated(): void {
    const internals = this.internals;
    if (internals?.setFormValue) {
      internals.setFormValue(this.#submitted === '' ? null : this.#submitted);
      const problem = this.#problem();
      internals.setValidity(problem?.flags ?? {}, problem?.message ?? '', this.renderRoot.querySelector<HTMLElement>('input') ?? undefined);
    }
    if (this.#open && this.#focusGrid) {
      this.#focusGrid = false;
      void this.#focusDay();
    }
  }

  /**
   * Put focus on the view's day. `wa-popup` shows its content one update after `active` is set, and
   * an element in a hidden popup takes no focus, so a first try that fails waits for the popup.
   */
  async #focusDay(): Promise<void> {
    const day = () => this.renderRoot.querySelector<HTMLElement>(`[data-date="${this.#view}"]`);
    day()?.focus();
    if (this.shadowRoot?.activeElement === day()) return;
    await (this.renderRoot.querySelector('wa-popup') as { updateComplete?: Promise<unknown> } | null)?.updateComplete;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (this.#open) day()?.focus();
  }

  // ----- committing -----

  #set(value: string): void {
    if (value === this.value) return;
    this.value = value;
    const detail: Record<string, unknown> = { value };
    if (this.type === 'datetime') detail.instant = this.instant;
    if (this.type === 'range') {
      const r = parseRange(value);
      detail.start = r?.start ?? '';
      detail.end = r?.end ?? '';
    }
    this.dispatchEvent(new CustomEvent('sub-change', { bubbles: true, composed: true, detail }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Read what was typed into the value, or mark it as not a date. */
  #commitTyped(): void {
    const text = this.#typed;
    if (text === null) return;
    this.#typed = null;
    this.#badInput = false;
    const lang = this.#lang;
    const s = text.trim();
    if (s === '') {
      this.#partial = null;
      this.#set('');
    } else if (this.type === 'range') {
      const parts = parseRange(s) ? s.split('/') : s.split(/\s*(?:–|—|\s-\s|\sto\s)\s*/);
      const [a, b = ''] = parts.map((p) => parseDate(p, lang));
      const bText = parts[1]?.trim() ?? '';
      if (a && (b || bText === '')) this.#setRange({ start: a, end: b ?? '' });
      else this.#badInput = true;
    } else if (this.type === 'datetime') {
      const m = /^(.*?)[\sT]+(\d{1,2}[:.]?\d{2})$/.exec(s);
      const date = parseDate(m ? m[1]! : s, lang);
      const time = m ? parseTime(m[2]!) : '00:00';
      if (date && time) this.#set(`${date}T${time}`);
      else this.#badInput = true;
    } else {
      const date = parseDate(s, lang);
      if (date) this.#set(date);
      else this.#badInput = true;
    }
    this.requestUpdate();
  }

  #setRange(r: Range): void {
    if (r.end && r.end < r.start) r = { start: r.end, end: r.start };
    this.#partial = r.end ? null : r;
    if (r.end) this.#set(formatRange(r));
    else this.requestUpdate();
  }

  // ----- the calendar -----

  #openCalendar(): void {
    if (this.#open || this.disabled) return;
    this.#commitTyped();
    this.#view = clamp(this.#selectedDay || todayIso(), this.min, this.max);
    this.#open = true;
    this.#focusGrid = true;
    this.requestUpdate();
  }

  #closeCalendar(toField = false): void {
    if (!this.#open) return;
    this.#open = false;
    this.#partial = null;
    this.requestUpdate();
    if (toField) this.renderRoot.querySelector<HTMLElement>('.toggle')?.focus();
  }

  #pick(day: IsoDate): void {
    if (isDisabled(day, this.min, this.max)) return;
    const w = this.#words;
    const lang = this.#lang;
    this.#typed = null;
    this.#badInput = false;
    this.#view = day;
    if (this.type === 'range') {
      const next = pickInRange(this.#range, day);
      this.#setRange(next);
      this.#say(next.end ? w.picked(`${formatDate(next.start, lang)} – ${formatDate(next.end, lang)}`) : w.rangeStarted(formatDate(day, lang)));
      if (next.end) this.#closeCalendar(true);
      else this.#focusGrid = true;
    } else if (this.type === 'datetime') {
      this.#set(`${day}T${splitWall(this.#wall)?.time ?? '00:00'}`);
      this.renderRoot.querySelector<HTMLElement>('input[type="time"]')?.focus();
    } else {
      this.#set(day);
      this.#say(w.picked(formatDate(day, lang)));
      this.#closeCalendar(true);
    }
    this.requestUpdate();
  }

  #setTime(text: string): void {
    const time = parseTime(text);
    const date = this.#selectedDay || clamp(todayIso(), this.min, this.max);
    if (time) this.#set(`${date}T${time}`);
  }

  #say(text: string): void {
    this.#said = text;
    this.requestUpdate();
  }

  #gridKey(event: KeyboardEvent, day: IsoDate): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.#pick(day);
      return;
    }
    const to = moveFocus(day, event.key, event.shiftKey, this.#first);
    if (to === null) return;
    event.preventDefault();
    this.#view = to;
    this.#focusGrid = true;
    this.requestUpdate();
  }

  #onFieldKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' && !this.#open) {
      event.preventDefault();
      this.#openCalendar();
    } else if (event.key === 'Enter') {
      this.#commitTyped();
    }
  }

  /** Focus leaving the whole element closes the calendar and reads what was typed. */
  #onFocusout(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && (next === this || this.shadowRoot?.contains(next))) return;
    this.#commitTyped();
    this.#closeCalendar();
  }

  static css = [
    fieldStyles,
    css`
      :host {
        position: relative;
        min-width: 14rem;
      }
      .control input[aria-invalid='true'] {
        color: var(--wa-color-danger-on-quiet);
      }
      .control:has(input[aria-invalid='true']) {
        border-color: var(--wa-color-danger-border-loud, var(--wa-color-danger-fill-loud));
      }
      .panel {
        padding: var(--wa-space-s);
        display: flex;
        flex-direction: column;
        gap: var(--wa-space-xs);
        outline: 0;
      }
      .nav {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--wa-space-xs);
      }
      .nav .heading {
        font-weight: var(--wa-font-weight-semibold);
      }
      .panel button {
        font: inherit;
        color: inherit;
        background: transparent;
        border: 0;
        border-radius: var(--wa-border-radius-s);
        padding: var(--wa-space-2xs) var(--wa-space-xs);
        cursor: pointer;
      }
      .panel button:hover {
        background: var(--wa-color-neutral-fill-quiet);
      }
      .panel button:focus-visible {
        outline: var(--wa-focus-ring);
      }
      table {
        border-collapse: collapse;
        table-layout: fixed;
      }
      th {
        font-weight: var(--wa-font-weight-semibold);
        font-size: var(--wa-font-size-xs);
        color: var(--wa-form-control-hint-color);
        padding-block-end: var(--wa-space-2xs);
      }
      td {
        width: 2.25rem;
        height: 2.25rem;
        padding: 0;
        text-align: center;
        border-radius: var(--wa-border-radius-s);
        cursor: pointer;
        font-variant-numeric: tabular-nums;
      }
      td:hover {
        background: var(--wa-color-neutral-fill-quiet);
      }
      td:focus-visible {
        outline: var(--wa-focus-ring);
        outline-offset: -2px;
      }
      td[data-outside] {
        color: var(--wa-form-control-placeholder-color);
      }
      td[data-today] {
        box-shadow: inset 0 0 0 1px var(--wa-color-brand-border-loud, var(--wa-color-brand-fill-loud));
      }
      td[data-in-range] {
        background: var(--wa-color-brand-fill-quiet);
        border-radius: 0;
      }
      td[aria-selected='true'] {
        background: var(--wa-color-brand-fill-loud);
        color: var(--wa-color-brand-on-loud);
      }
      td[aria-disabled='true'] {
        opacity: 0.35;
        cursor: not-allowed;
        text-decoration: line-through;
      }
      @media (forced-colors: active) {
        td[aria-selected='true'] {
          outline: 2px solid Highlight;
        }
        td[data-today] {
          outline: 1px dashed;
        }
      }
      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--wa-space-xs);
      }
      .footer label {
        display: flex;
        align-items: center;
        gap: var(--wa-space-xs);
      }
      .footer input[type='time'] {
        font: inherit;
        color: inherit;
        background: var(--wa-form-control-background-color);
        border: var(--wa-form-control-border-width) var(--wa-form-control-border-style) var(--wa-form-control-border-color);
        border-radius: var(--wa-form-control-border-radius);
        padding: var(--wa-space-3xs) var(--wa-space-2xs);
      }
      .error {
        color: var(--wa-color-danger-on-quiet);
        font-size: var(--wa-font-size-s);
      }
      wa-popup::part(popup) {
        z-index: var(--wa-z-index-dropdown, 900);
      }
    `,
  ];

  render() {
    const words = this.#words;
    const lang = this.#lang;
    const open = this.#open && !this.disabled;
    const problem = this.#problem();
    const showError = this.#badInput || (problem !== null && !problem.flags.valueMissing);
    const text = this.#typed ?? this.#shown;
    const toggleLabel = this.type === 'range' ? words.chooseRange : words.chooseDate;
    const describedBy = [this.hint ? 'hint' : '', showError ? 'error' : ''].filter(Boolean).join(' ');
    return html`
      <div class="field" part="field" @focusout=${this.#onFocusout}>
        ${this.label ? html`<label class="label" part="label" for="input">${this.label}</label>` : nothing}
        <wa-popup placement="bottom-start" flip shift distance="4" ?active=${open}>
          <div class="control" part="control" slot="anchor">
            <input
              id="input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              aria-invalid=${showError ? 'true' : nothing}
              aria-required=${this.required ? 'true' : nothing}
              aria-describedby=${describedBy || nothing}
              ?disabled=${this.disabled}
              .value=${text}
              @input=${(e: Event) => {
                this.#typed = (e.target as HTMLInputElement).value;
                this.#badInput = false;
              }}
              @keydown=${this.#onFieldKeydown}
              @blur=${() => this.#commitTyped()}
            />
            <button
              type="button"
              class="toggle"
              part="toggle"
              aria-haspopup="dialog"
              aria-expanded=${open ? 'true' : 'false'}
              aria-controls="${this.#id}-dialog"
              aria-label=${toggleLabel}
              ?disabled=${this.disabled}
              @click=${() => (open ? this.#closeCalendar(true) : this.#openCalendar())}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2" /><path d="M2 7h12M5 1.5v3M11 1.5v3" /></svg>
            </button>
          </div>
          ${open ? this.#calendar(words, lang) : html`<div id="${this.#id}-dialog" hidden></div>`}
        </wa-popup>
        ${this.hint ? html`<div class="hint" id="hint" part="hint">${this.hint}</div>` : nothing}
        ${showError ? html`<div class="error" id="error" part="error">${problem?.message}</div>` : nothing}
        <div class="visually-hidden" role="status" aria-live="polite">${this.#said}</div>
      </div>
    `;
  }

  #calendar(words: DateInputLabels, lang: string) {
    const view = this.#view;
    const grid = monthGrid(view, this.#first);
    const heading = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${view.slice(0, 7)}-01T00:00:00Z`));
    const longDay = new Intl.DateTimeFormat(lang, { dateStyle: 'full', timeZone: 'UTC' });
    const shortWeekday = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
    const longWeekday = new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' });
    const weekday = (n: number, f: Intl.DateTimeFormat) => f.format(new Date(Date.UTC(2023, 0, 1 + n))); // 1 Jan 2023 is a Sunday
    const today = todayIso();
    const range = this.type === 'range' ? this.#range : null;
    const selected = this.type === 'range' ? '' : this.#selectedDay;
    const month = view.slice(0, 7);
    const dialogLabel = this.type === 'range' ? words.chooseRange : words.chooseDate;
    return html`<div class="panel" part="panel" id="${this.#id}-dialog" role="dialog" aria-label=${this.label ? `${this.label}, ${dialogLabel}` : dialogLabel} tabindex="-1" lang=${lang}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.#closeCalendar(true);
        }
      }}>
      <div class="nav">
        <button type="button" aria-label=${words.previousMonth} @click=${() => this.#shift(-1)}>‹</button>
        <div class="heading" id="${this.#id}-heading" aria-live="polite">${heading}</div>
        <button type="button" aria-label=${words.nextMonth} @click=${() => this.#shift(1)}>›</button>
      </div>
      <table role="grid" aria-labelledby="${this.#id}-heading">
        <thead>
          <tr>
            ${weekOrder(this.#first).map((n) => html`<th scope="col" abbr=${weekday(n, longWeekday)}>${weekday(n, shortWeekday)}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${grid.map(
            (week) => html`<tr>
              ${week.map((day) => {
                const disabled = isDisabled(day, this.min, this.max);
                const isSelected = range ? day === range.start || day === range.end : day === selected;
                return html`<td
                  role="gridcell"
                  data-date=${day}
                  tabindex=${day === view ? '0' : '-1'}
                  aria-selected=${isSelected ? 'true' : 'false'}
                  aria-disabled=${disabled ? 'true' : nothing}
                  aria-current=${day === today ? 'date' : nothing}
                  aria-label=${longDay.format(new Date(`${day}T00:00:00Z`))}
                  ?data-outside=${day.slice(0, 7) !== month}
                  ?data-today=${day === today}
                  ?data-in-range=${range ? inRange(day, range) : false}
                  @click=${() => this.#pick(day)}
                  @keydown=${(e: KeyboardEvent) => this.#gridKey(e, day)}
                >
                  ${Number(day.slice(8))}
                </td>`;
              })}
            </tr>`,
          )}
        </tbody>
      </table>
      <div class="footer">
        <button type="button" @click=${() => this.#goToday()}>${words.today}</button>
        ${this.type === 'datetime'
          ? html`<label>${words.time}<input type="time" aria-label=${words.time} .value=${splitWall(this.#wall)?.time ?? ''} @change=${(e: Event) => this.#setTime((e.target as HTMLInputElement).value)} /></label>`
          : nothing}
        ${this.type === 'datetime' ? html`<button type="button" @click=${() => this.#closeCalendar(true)}>${words.done}</button>` : nothing}
        ${this.required || this.#submitted === '' ? nothing : html`<button type="button" @click=${() => this.#clear()}>${words.clear}</button>`}
      </div>
    </div>`;
  }

  #shift(months: number): void {
    this.#view = addMonths(this.#view, months);
    this.requestUpdate();
  }

  #goToday(): void {
    const today = clamp(todayIso(), this.min, this.max);
    if (this.type === 'datetime' || this.type === 'range') {
      this.#view = today;
      this.#focusGrid = true;
      this.requestUpdate();
    } else this.#pick(today);
  }

  #clear(): void {
    this.#partial = null;
    this.#set('');
    this.#closeCalendar(true);
  }
}

if (!customElements.get('sub-date-input')) customElements.define('sub-date-input', SubDateInput);

declare global {
  interface HTMLElementTagNameMap {
    'sub-date-input': SubDateInput;
  }
}
