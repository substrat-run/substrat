/**
 * `<sub-stat-tile>` — one number, its label and optionally how it moved. A renderer over
 * `chart-model.ts`.
 *
 * Properties: `label`, `value` and `delta` (decimal strings, printed as written), `delta-label` (what
 * the change is against, "since last month"), `format` (`number` or `money`) with `currency`, `good`
 * (`up` or `down`: which way is better) and `source` (`{ load(): Promise<{ value, delta? }> }`, the
 * app's own read, which then supplies `value` and `delta`).
 *
 * The trend is an arrow and a word, never colour alone. Up is not always good, so the arrow is
 * neutral and says only "up" or "down" until the app says which way is `good`; then it also says
 * "better" or "worse", and only then is it coloured. A 403 on `source` is a wall and a failure is
 * an error, never an empty number.
 *
 * Words: `labels`, then the registry for `lang` (`registerStatTileLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/skeleton/skeleton.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { ReadModel, formatValue, trendOf, type NumberFormat, type ReadState, type TileData, type TileSource, type Value } from './chart-model.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export interface StatTileLabels {
  loading: string;
  forbidden: string;
  couldNotLoad: string;
  tryAgain: string;
  up: string;
  down: string;
  flat: string;
  better: string;
  worse: string;
  /** A re-read failed and the number on screen is the earlier one. */
  stale: string;
}

export const STAT_TILE_LABELS: Readonly<StatTileLabels> = {
  loading: 'Loading',
  forbidden: 'You may not see this.',
  couldNotLoad: 'Could not load.',
  tryAgain: 'Try again',
  up: 'up',
  down: 'down',
  flat: 'unchanged',
  better: 'better',
  worse: 'worse',
  stale: 'Could not refresh. This is the earlier number.',
};

const PREFIX = 'sub-stat-tile';

/** Register the tile's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerStatTileLabels(code: string, labels: Partial<StatTileLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerStatTileLabels('en', STAT_TILE_LABELS);

const ARROW = { up: '▲', down: '▼', flat: '■' } as const;

export class SubStatTile extends SubstratElement {
  static properties = {
    source: { attribute: false },
    labels: { attribute: false },
    label: {},
    value: {},
    delta: {},
    deltaLabel: { attribute: 'delta-label' },
    format: {},
    currency: {},
    good: {},
    view: { state: true },
  };

  declare source: TileSource | undefined;
  declare labels: Partial<StatTileLabels> | undefined;
  declare label: string | undefined;
  declare value: Value;
  declare delta: Value;
  declare deltaLabel: string | undefined;
  declare format: NumberFormat;
  declare currency: string | undefined;
  declare good: 'up' | 'down' | undefined;
  protected declare view: ReadState<TileData> | undefined;

  readonly #translations = new LabelsController<StatTileLabels>(this, PREFIX, STAT_TILE_LABELS);
  #model: ReadModel<TileData> | undefined;

  constructor() {
    super();
    this.format = 'number';
  }

  /** Read the number again. */
  async reload(): Promise<void> {
    await this.#model?.load();
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (!changed.has('source')) return;
    const source = this.source;
    if (!source) {
      this.#model = undefined;
      this.view = undefined;
      return;
    }
    const model: ReadModel<TileData> = new ReadModel(() => source.load(), (state) => {
      if (this.#model === model) this.view = state;
    });
    this.#model = model;
    this.view = model.state;
    void model.load();
  }

  static css = css`
    :host {
      display: block;
      font-family: var(--wa-font-family-body);
      color: var(--wa-color-text-normal);
    }
    .tile {
      padding: var(--wa-space-m);
      border: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
      border-radius: var(--wa-border-radius-m);
      background: var(--wa-color-surface-default);
    }
    .label {
      font-size: var(--wa-font-size-s);
      color: var(--wa-color-text-quiet);
    }
    .value {
      font-size: var(--wa-font-size-2xl);
      font-weight: var(--wa-font-weight-semibold);
      font-variant-numeric: tabular-nums;
      line-height: 1.2;
    }
    .trend {
      display: flex;
      flex-wrap: wrap;
      gap: 0 var(--wa-space-2xs);
      align-items: baseline;
      font-size: var(--wa-font-size-s);
      color: var(--wa-color-text-quiet);
    }
    .trend .better {
      color: var(--wa-color-success-on-quiet, var(--wa-color-text-normal));
    }
    .trend .worse {
      color: var(--wa-color-danger-on-quiet, var(--wa-color-text-normal));
    }
    .stale {
      font-size: var(--wa-font-size-xs);
      color: var(--wa-color-danger-on-quiet, var(--wa-color-text-normal));
    }
    wa-skeleton {
      height: 2.4rem;
    }
    .vh {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  render() {
    const words = this.#translations.resolve(this.#lang, this.labels);
    const lang = this.#lang;
    const state = this.view;
    if (state && state.phase !== 'ready') return html`<div class="tile">${this.#head()}${this.#status(state, words, lang)}</div>`;
    const data: TileData = state?.data ?? { value: this.value, delta: this.delta };
    const trend = trendOf(data.delta, this.good, lang, this.format, this.currency);
    return html`<div class="tile" part="tile">
      ${this.#head()}
      ${state?.problem ? html`<div class="stale" role="status">${words.stale}</div>` : nothing}
      <div class="value">${formatValue(data.value, lang, this.format, this.currency)}</div>
      ${trend
        ? html`<div class="trend">
            <span aria-hidden="true">${ARROW[trend.word]}</span>
            <span class=${trend.verdict ?? ''}>${trend.text}</span>
            <span>${words[trend.word]}${trend.verdict ? html`, ${words[trend.verdict]}` : nothing}</span>
            ${this.deltaLabel ? html`<span>${this.deltaLabel}</span>` : nothing}
          </div>`
        : nothing}
    </div>`;
  }

  #head() {
    return this.label ? html`<div class="label">${this.label}</div>` : nothing;
  }

  #status(state: ReadState<TileData>, words: StatTileLabels, lang: string) {
    if (state.phase === 'forbidden') return html`<div role="status" class="label">${words.forbidden}</div>`;
    if (state.phase === 'error') {
      return html`<div role="alert" class="label">${words.couldNotLoad} <wa-button lang=${lang} size="s" appearance="plain" @click=${() => this.reload()}>${words.tryAgain}</wa-button></div>`;
    }
    return html`<div role="status"><span class="vh">${words.loading}…</span><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton></div>`;
  }
}

if (!customElements.get('sub-stat-tile')) customElements.define('sub-stat-tile', SubStatTile);

declare global {
  interface HTMLElementTagNameMap {
    'sub-stat-tile': SubStatTile;
  }
}
