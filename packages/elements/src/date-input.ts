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
 *   a form submits for one, or null for a time that does not exist) or `start` and `end` (a range); then a plain `change`. A range fires
 *   once both ends are picked.
 *
 * ## Typing
 *
 * The field is a text input that reads a date in the page's language (`3/4/2026` is 4 March in
 * `en-US`, 3 April in `en-GB`) and always as ISO. It is read when the person leaves the field or
 * presses Enter, and the form sees it as it is typed: a submit or `checkValidity()` before that
 * agrees with the screen. Text that is not a date stays in the box, marked, and **submits nothing**
 * (`badInput`) until it is fixed or the value is set some other way (a pick, a form reset or
 * restore, the host); then the box shows the value again. A range with only its start, typed or
 * half picked, is the same: nothing is submitted, never the earlier range. A date typed into a
 * datetime keeps its time.
 *
 * ## A datetime
 *
 * A value given as an instant is submitted as exactly that instant, seconds and the second of a
 * repeated hour included; it is shown in the browser's zone. Only a wall time the person typed or
 * picked is turned into one, in the browser's zone: the **earlier** of the two times in the hour a
 * clock repeats, and a time in the hour it skips (`02:30` the night it goes to 03:00) is refused
 * (`badInput`, "That time does not exist here"), not moved. `min` and `max` compare the day only.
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
import { live } from 'lit/directives/live.js';
import {
  addMonths,
  clamp,
  formatDate,
  formatRange,
  inRange,
  isDate,
  isDisabled,
  monthGrid,
  moveFocus,
  parseDate,
  parseRange,
  parseTime,
  pickInRange,
  splitWall,
  toInstant,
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
  /** A range with a start and no end. */
  rangeIncomplete: string;
  /** A time the clocks skip (the hour they go forward). */
  skippedTime: string;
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
  rangeIncomplete: 'Choose the end date',
  skippedTime: 'That time does not exist here',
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
  #defaultRead = false;
  #formDisabled = false;
  #flip = false;

  /** Disabled by its own attribute or by a disabled fieldset around it. */
  get #off(): boolean {
    return this.disabled || this.#formDisabled;
  }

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
    this.#syncForm();
    return this.internals.validity;
  }
  get validationMessage(): string {
    this.#syncForm();
    return this.internals.validationMessage;
  }
  /** What is typed counts at once: the form is brought up to date with the text before it answers. */
  checkValidity(): boolean {
    this.#syncForm();
    return this.internals.checkValidity();
  }
  reportValidity(): boolean {
    this.#syncForm();
    return this.internals.reportValidity();
  }
  formResetCallback(): void {
    this.value = this.#defaultValue; // willUpdate drops what was typed or half picked
    this.#typed = null;
    this.#badInput = false;
    this.#partial = null;
    this.requestUpdate();
  }
  /** A disabled `<fieldset>` disables it without writing the `disabled` attribute, so enabling the fieldset again can undo it. */
  formDisabledCallback(disabled: boolean): void {
    this.#formDisabled = disabled;
    if (disabled) this.#closeCalendar();
    this.requestUpdate();
  }
  formStateRestoreCallback(state: string | File | FormData | null): void {
    if (typeof state === 'string') this.value = state;
  }

  connectedCallback(): void {
    super.connectedCallback();
    // `value` reflects, so only the first connection sees the author's own.
    if (!this.#defaultRead) this.#defaultValue = this.getAttribute('value') ?? '';
    this.#defaultRead = true;
  }

  /**
   * The UTC instant of a datetime, or null for any other type, an incomplete one, or a time the zone
   * skips. A value given as an instant is that instant exactly (seconds and all, and the second of
   * a repeated hour stays the second); only a wall time the person chose is turned into one, and
   * the earlier of a repeated hour's two is taken.
   */
  get instant(): string | null {
    return this.type === 'datetime' ? toInstant(this.value) : null;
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

  /** What the form submits for a value of this type: the day, the instant, or the interval. */
  #submittedOf(value: string): string {
    if (this.type === 'datetime') return toInstant(value) ?? '';
    if (this.type === 'range') return parseRange(value)?.end ? value : '';
    return isDate(value) ? value : '';
  }

  /** Read typed text as a value of this type: the value, or null when it is not one. */
  #parseTyped(text: string): string | null {
    const lang = this.#lang;
    const s = text.trim();
    if (s === '') return '';
    if (this.type === 'range') {
      const parts = parseRange(s) ? s.split('/') : s.split(/\s*(?:–|—|\s-\s|\sto\s)\s*/);
      if (parts.length !== 2) return null; // a start alone is not a range, and a third part is not ignored
      const [a, b] = parts.map((p) => parseDate(p, lang));
      if (!a || !b) return null;
      return formatRange(b < a ? { start: b, end: a } : { start: a, end: b });
    }
    if (this.type === 'datetime') {
      const m = /^(.*?)[\sT]+(\d{1,2}[:.]\d{2})$/.exec(s);
      const date = parseDate(m ? m[1]! : s, lang);
      // A date typed alone keeps the time the field already has.
      const time = m ? parseTime(m[2]!) : (splitWall(wallOf(this.value) ?? '')?.time ?? '00:00');
      return date && time ? `${date}T${time}` : null;
    }
    return parseDate(s, lang);
  }

  /**
   * What the form sees now: the typed text read as it stands (so a submit before the field was left
   * still agrees with what is on screen), else the committed value. A bad entry, a range with only
   * its start and a time the zone skips submit nothing, never an older value.
   */
  #effective(): { value: string; flag: 'bad' | 'incomplete' | 'skipped' | null } {
    let value = this.value;
    if (this.#typed !== null) {
      const parsed = this.#parseTyped(this.#typed);
      if (parsed === null) return { value: '', flag: 'bad' };
      value = parsed;
    } else if (this.#partial) return { value: '', flag: 'incomplete' };
    if (this.type === 'datetime' && value !== '' && toInstant(value) === null) return { value: '', flag: splitWall(value) ? 'skipped' : 'bad' };
    return { value, flag: null };
  }

  // ----- validity -----

  #problem(): { flags: ValidityStateFlags; message: string } | null {
    const w = this.#words;
    const { value, flag } = this.#effective();
    if (flag === 'bad') return { flags: { badInput: true }, message: this.type === 'range' ? w.notARange : w.notADate };
    if (flag === 'incomplete') return { flags: { badInput: true }, message: w.rangeIncomplete };
    if (flag === 'skipped') return { flags: { badInput: true }, message: w.skippedTime };
    if (this.required && this.#submittedOf(value) === '') return { flags: { valueMissing: true }, message: w.required };
    let days: string[] = [];
    if (this.type === 'range') days = [parseRange(value)?.start, parseRange(value)?.end].filter((d): d is string => Boolean(d));
    else if (this.type === 'datetime') days = [splitWall(wallOf(value) ?? '')?.date].filter((d): d is string => Boolean(d));
    else if (isDate(value)) days = [value];
    const lang = this.#lang;
    if (this.min && isDate(this.min) && days.some((d) => d < this.min!)) return { flags: { rangeUnderflow: true }, message: w.before(formatDate(this.min, lang)) };
    if (this.max && isDate(this.max) && days.some((d) => d > this.max!)) return { flags: { rangeOverflow: true }, message: w.after(formatDate(this.max, lang)) };
    return null;
  }

  /** Hand the form what it should submit and how valid that is. Synchronous, so it can be called from an event handler or a validity read. */
  #syncForm(): void {
    const internals = this.internals;
    if (!internals?.setFormValue) return;
    const submitted = this.#submittedOf(this.#effective().value);
    internals.setFormValue(submitted === '' ? null : submitted);
    const problem = this.#problem();
    internals.setValidity(problem?.flags ?? {}, problem?.message ?? '', this.renderRoot.querySelector<HTMLElement>('input') ?? undefined);
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has('value') || changed.has('type')) {
      // A value set from outside, or from a form reset or restore, replaces whatever was being typed
      // or half picked: what is on screen follows the value, and a bad entry does not outlive it.
      // Our own commits have already cleared them.
      if (changed.has('type')) this.#open = false;
      this.#partial = null;
      this.#typed = null;
      this.#badInput = false;
    }
  }

  protected updated(): void {
    this.#syncForm();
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

  /**
   * Read what was typed into the value. A text that is not one stays in the box, marked, and
   * submits nothing, until it is fixed or the value is chosen some other way.
   */
  #commitTyped(): void {
    const text = this.#typed;
    if (text === null) return;
    const value = this.#parseTyped(text);
    if (value === null) {
      this.#badInput = true;
    } else {
      this.#typed = null;
      this.#badInput = false;
      this.#partial = null;
      this.#set(value);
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
    if (this.#open || this.#off) return;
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
      this.#say(w.picked(formatDate(day, lang)));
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
    // The same words twice are no change to a live region: alternate an invisible mark.
    this.#flip = !this.#flip;
    this.#said = this.#flip ? text : `${text}\u200b`;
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
    } else if (event.key === 'Escape' && this.#open) {
      event.preventDefault();
      event.stopPropagation();
      this.#closeCalendar(true);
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
        td[data-in-range] {
          border-block: 1px solid Highlight;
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
    const open = this.#open && !this.#off;
    const problem = this.#problem();
    const showError = this.#badInput || (problem !== null && !problem.flags.valueMissing && !problem.flags.badInput) || problem?.message === words.skippedTime;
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
              ?disabled=${this.#off}
              .value=${live(text)}
              @input=${(e: Event) => {
                this.#typed = (e.target as HTMLInputElement).value;
                this.#badInput = false;
                this.#syncForm();
                this.requestUpdate();
              }}
              @focus=${() => this.#closeCalendar()}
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
              ?disabled=${this.#off}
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
                const isSelected = range ? Boolean(range.start && day >= range.start && day <= (range.end || range.start)) : day === selected;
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
        ${this.required || (this.value === '' && this.#typed === null) ? nothing : html`<button type="button" @click=${() => this.#clear()}>${words.clear}</button>`}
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
