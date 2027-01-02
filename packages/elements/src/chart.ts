/**
 * `<sub-chart>` — a bar or a line chart of one or more series, or a donut of one, drawn as SVG over
 * `chart-model.ts`, with the same numbers always available as a table.
 *
 * The platform has no read that aggregates. The app's own operation computes the series, behind its
 * own permission check, and the element takes that read as a function:
 *
 * ```ts
 * // An app's operation: the check first, then a COUNT/SUM over its own tables through ctx.sql.
 * 'order/by-month': async (ctx, input) => {
 *   assertAllowed(await ctx.check('order:read'));
 *   const rows = ctx.sql.query<{ month: string; total: string }>(`SELECT month, total FROM order_totals ORDER BY month`);
 *   return { series: [{ label: 'Revenue', points: rows.map((r) => ({ x: r.month, value: r.total })) }] };
 * },
 * ```
 *
 * Properties: `source` (`{ load(): Promise<{ series: [{ label, points: [{ x, value }] }] }> }`),
 * `kind` (`bar`, `line` or `donut`), `heading`, `format` (`number` or `money`) with `currency`, `max-series` (6, and never more than 6) and
 * `max-points` (60) and `labels`. Method: `reload()`.
 *
 * Values are decimal strings and are printed as written, every digit. Categories are in the source's `categories` order when it gives one, else ISO dates sorted, else first named. A drawing is approximate; the number shown
 * is exact. A donut takes one series, at most six categories and nothing below zero, and says why when
 * it cannot be drawn; it works out no total and no percentage. Colours are the theme's tokens (`--sub-series-1` … `--sub-series-6` override them), and no
 * series rests on colour: each has its own dash, mark or pattern and a legend entry. A chart past its
 * limits, or with nothing to draw, is not drawn and says so; the table always has every point.
 * A failed read is a wall or an error, never "No data".
 *
 * Words: `labels`, then the registry for `lang` (`registerChartLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/callout/callout.js';
import '@awesome.me/webawesome/dist/components/skeleton/skeleton.js';
import { css, html, nothing, svg, type PropertyValues, type TemplateResult } from 'lit';
import {
  DASHES,
  DEFAULT_LIMITS,
  MARKS,
  MAX_SERIES,
  limitsOf,
  ReadModel,
  donutOf,
  drawable,
  isolated,
  formatValue,
  labelEvery,
  layoutOf,
  tableOf,
  type ChartData,
  type ChartKind,
  type ChartSource,
  type Layout,
  type NumberFormat,
  type ReadState,
} from './chart-model.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export interface ChartLabels {
  loading: string;
  /** Nothing to draw: no series has a value. */
  empty: string;
  forbidden: string;
  couldNotLoad: string;
  tryAgain: string;
  showTable: string;
  hideTable: string;
  /** Said instead of a chart past its limits. */
  tooMany(series: number, points: number, most: { series: number; points: number }): string;
  /** A bar or line chart's text alternative. */
  summary(kind: Exclude<ChartKind, 'donut'>, series: number, points: number): string;
  /** A donut's text alternative. */
  donutSummary(slices: number): string;
  /** Said instead of a donut with more categories than it has patterns for. */
  tooManySlices(slices: number, most: number): string;
  /** Said instead of a donut of data that is not parts of one total. */
  notShares(why: 'series' | 'negative' | 'zero'): string;
  /** Said instead of a chart that names a category twice in one series. */
  duplicate(series: string, x: string): string;
  /** A re-read failed and the chart on screen is the previous one. */
  staleChart: string;
  category: string;
}

export const CHART_LABELS: Readonly<ChartLabels> = {
  loading: 'Loading',
  empty: 'No data.',
  forbidden: 'You may not see this chart.',
  couldNotLoad: 'Could not load the chart.',
  tryAgain: 'Try again',
  showTable: 'Show as table',
  hideTable: 'Hide table',
  tooMany: (series, points, most) => `Too many to draw: ${series} series (at most ${most.series}) and ${points} points (at most ${most.points}). The table has all of them.`,
  summary: (kind, series, points) => `${kind === 'bar' ? 'Bar' : 'Line'} chart, ${series} series, ${points} ${points === 1 ? 'point' : 'points'}. The same numbers are in the table.`,
  donutSummary: (slices) => `Donut chart, ${slices} ${slices === 1 ? 'slice' : 'slices'}. The same numbers are in the table.`,
  tooManySlices: (slices, most) => `Too many to draw: ${slices} slices (at most ${most}). The table has all of them.`,
  notShares: (why) =>
    why === 'series'
      ? 'Not drawn: a donut shows one series. The table has all of them.'
      : why === 'negative'
        ? 'Not drawn: a donut cannot show a value below zero. The table has every value.'
        : 'Not drawn: every value is zero. The table has them.',
  duplicate: (series, x) => `Not drawn: the series “${series}” has two points at “${x}”.`,
  staleChart: 'Could not refresh. This is the earlier data.',
  category: 'Category',
};

const PREFIX = 'sub-chart';

/** Register the chart's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerChartLabels(code: string, labels: Partial<ChartLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerChartLabels('en', CHART_LABELS);

/** The drawing is laid out at the width it is shown at, so its text stays one size however narrow the page. */
const sizeFor = (width: number) => ({ width, height: Math.round(Math.min(300, Math.max(190, width * 0.4))) });
let instances = 0;

/** A series' mark at a point. Shapes, so a marker is not told by colour. */
function mark(shape: (typeof MARKS)[number], x: number, y: number, colour: string): TemplateResult {
  const r = 4;
  switch (shape) {
    case 'square':
      return svg`<rect x=${x - r} y=${y - r} width=${2 * r} height=${2 * r} fill=${colour}></rect>`;
    case 'triangle':
      return svg`<path d="M${x} ${y - r - 1} L${x + r + 1} ${y + r} L${x - r - 1} ${y + r} Z" fill=${colour}></path>`;
    case 'diamond':
      return svg`<path d="M${x} ${y - r - 1} L${x + r + 1} ${y} L${x} ${y + r + 1} L${x - r - 1} ${y} Z" fill=${colour}></path>`;
    case 'cross':
      return svg`<path d="M${x - r} ${y - r} L${x + r} ${y + r} M${x + r} ${y - r} L${x - r} ${y + r}" stroke=${colour} stroke-width="2" fill="none"></path>`;
    case 'ring':
      return svg`<circle cx=${x} cy=${y} r=${r} fill="var(--wa-color-surface-default)" stroke=${colour} stroke-width="2"></circle>`;
    default:
      return svg`<circle cx=${x} cy=${y} r=${r} fill=${colour}></circle>`;
  }
}

export class SubChart extends SubstratElement {
  static properties = {
    source: { attribute: false },
    labels: { attribute: false },
    kind: {},
    heading: {},
    format: {},
    currency: {},
    maxSeries: { type: Number, attribute: 'max-series' },
    maxPoints: { type: Number, attribute: 'max-points' },
    view: { state: true },
    table: { state: true },
    width: { state: true },
  };

  declare source: ChartSource | undefined;
  declare labels: Partial<ChartLabels> | undefined;
  declare kind: ChartKind;
  declare heading: string | undefined;
  declare format: NumberFormat;
  declare currency: string | undefined;
  declare maxSeries: number;
  declare maxPoints: number;
  protected declare view: ReadState<ChartData> | undefined;
  protected declare table: boolean;
  protected declare width: number;

  readonly #translations = new LabelsController<ChartLabels>(this, PREFIX, CHART_LABELS);
  readonly #id = `sub-chart-${++instances}`;
  #model: ReadModel<ChartData> | undefined;

  constructor() {
    super();
    this.kind = 'bar';
    this.format = 'number';
    this.maxSeries = DEFAULT_LIMITS.series;
    this.maxPoints = DEFAULT_LIMITS.points;
    this.table = false;
    this.width = 640;
  }

  readonly #resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(([entry]) => {
    const w = Math.round(entry?.contentRect.width ?? 0);
    if (w >= 1) this.width = Math.min(960, Math.max(280, w));
  });

  connectedCallback(): void {
    super.connectedCallback();
    this.#resize?.observe(this);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#resize?.disconnect();
  }

  /** Read the chart again. */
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
    // A replaced model's late answers are not drawn over the new one's.
    const model: ReadModel<ChartData> = new ReadModel(() => source.load(), (state) => {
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
      --_s1: var(--sub-series-1, var(--wa-color-brand-fill-loud));
      --_s2: var(--sub-series-2, var(--wa-color-neutral-fill-loud));
      --_s3: var(--sub-series-3, color-mix(in oklab, var(--wa-color-brand-fill-loud) 55%, var(--wa-color-text-normal)));
      --_s4: var(--sub-series-4, color-mix(in oklab, var(--wa-color-neutral-fill-loud) 65%, var(--wa-color-brand-fill-loud)));
      --_s5: var(--sub-series-5, color-mix(in oklab, var(--wa-color-brand-fill-loud) 60%, var(--wa-color-neutral-fill-loud)));
      --_s6: var(--sub-series-6, var(--wa-color-text-normal));
    }
    h3 {
      margin: 0;
      font-size: var(--wa-font-size-m);
      font-weight: var(--wa-font-weight-semibold);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--wa-space-m);
      margin-block-end: var(--wa-space-s);
    }
    svg.plot {
      width: 100%;
      height: auto;
      display: block;
    }
    svg.plot.donut {
      width: min(100%, 14rem);
      margin-inline: auto;
    }
    .axis,
    .grid {
      stroke: var(--wa-color-surface-border);
    }
    .zero {
      stroke: var(--wa-color-text-quiet);
    }
    text {
      fill: var(--wa-color-text-quiet);
      font-size: 11px;
      font-family: inherit;
    }
    text.value {
      fill: var(--wa-color-text-normal);
      font-weight: 600;
    }
    ul.legend {
      list-style: none;
      display: flex;
      flex-wrap: wrap;
      gap: var(--wa-space-xs) var(--wa-space-m);
      margin: var(--wa-space-xs) 0 0;
      padding: 0;
      font-size: var(--wa-font-size-s);
    }
    ul.legend li {
      display: inline-flex;
      align-items: center;
      gap: var(--wa-space-2xs);
    }
    table {
      border-collapse: collapse;
      width: 100%;
      font-size: var(--wa-font-size-s);
      font-variant-numeric: tabular-nums;
      margin-block-start: var(--wa-space-s);
    }
    th,
    td {
      text-align: end;
      padding: var(--wa-space-2xs) var(--wa-space-s);
      border-block-end: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
    }
    th:first-child,
    td:first-child {
      text-align: start;
    }
    .quiet {
      color: var(--wa-color-text-quiet);
    }
    wa-callout {
      margin-block-end: var(--wa-space-s);
    }
    wa-skeleton {
      height: 8rem;
      margin-block-end: var(--wa-space-s);
    }
    .vh {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    @media (forced-colors: active) {
      .axis,
      .grid,
      .zero {
        stroke: CanvasText;
      }
      text {
        fill: CanvasText;
      }
    }
  `;

  render() {
    const state = this.view;
    if (!state) return nothing;
    const words = this.#translations.resolve(this.#lang, this.labels);
    const lang = this.#lang;
    return html`<section part="chart" aria-label=${this.heading ?? nothing} aria-busy=${state.phase === 'loading' || state.refreshing ? 'true' : 'false'}>
      ${state.phase === 'ready' && state.data ? this.#ready(state.data, state.problem, words, lang) : this.#status(state, words, lang)}
    </section>`;
  }

  #status(state: ReadState<ChartData>, words: ChartLabels, lang: string) {
    if (state.phase === 'forbidden') return html`<wa-callout lang=${lang} variant="warning" size="s" role="status">${words.forbidden}</wa-callout>`;
    if (state.phase === 'error') {
      return html`<wa-callout lang=${lang} variant="danger" size="s" role="alert">
        <strong>${words.couldNotLoad}</strong>
        <wa-button lang=${lang} size="s" appearance="outlined" @click=${() => this.reload()}>${words.tryAgain}</wa-button>
      </wa-callout>`;
    }
    return html`<div role="status"><span class="vh">${words.loading}…</span><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton></div>`;
  }

  #ready(data: ChartData, stale: boolean, words: ChartLabels, lang: string) {
    // Anything but `line` or `donut` draws bars, in the summary as well as the plot.
    const kind: ChartKind = this.kind === 'line' || this.kind === 'donut' ? this.kind : 'bar';
    const limits = { series: this.maxSeries, points: this.maxPoints };
    const verdict = drawable(data, limits, kind);
    // Not drawn, but every number of it can still be listed.
    const listed = verdict.ok || verdict.reason === 'too-many' || verdict.reason === 'not-shares';
    const tableId = `${this.#id}-table`;
    return html`
      ${stale ? html`<wa-callout lang=${lang} variant="danger" size="s" role="status">${words.staleChart}</wa-callout>` : nothing}
      <header>
        ${this.heading ? html`<h3>${this.heading}</h3>` : html`<span></span>`}
        ${verdict.ok
          ? html`<wa-button lang=${lang} size="s" appearance="plain" aria-expanded=${this.table ? 'true' : 'false'} aria-controls=${tableId} @click=${() => (this.table = !this.table)}
              >${this.table ? words.hideTable : words.showTable}</wa-button
            >`
          : nothing}
      </header>
      ${verdict.ok
        ? kind === 'donut'
          ? this.#donut(data, words, lang)
          : this.#plot(data, layoutOf(data, kind, sizeFor(this.width), lang, this.format, this.currency), words, lang, kind)
        : verdict.reason === 'empty'
          ? html`<p class="quiet" role="status">${words.empty}</p>`
          : verdict.reason === 'duplicate'
            ? html`<p class="quiet" role="alert">${words.duplicate(verdict.series, verdict.x)}</p>`
            : verdict.reason === 'not-shares'
              ? html`<p class="quiet" role="status">${words.notShares(verdict.why)}</p>`
              : html`<p class="quiet" role="status">${kind === 'donut'
                  ? words.tooManySlices(verdict.points, Math.min(MAX_SERIES, limitsOf(limits).points))
                  : words.tooMany(verdict.series, verdict.points, limitsOf(limits))}</p>`}
      ${listed ? this.#table(data, tableId, words, lang, !verdict.ok || this.table) : nothing}
    `;
  }

  #colour(index: number): string {
    return `var(--_s${(index % 6) + 1})`;
  }

  /** A bar pattern for series `i`, which no other series shares and which reads without colour. */
  #pattern(i: number): TemplateResult {
    const c = this.#colour(i);
    const id = `${this.#id}-p${i}`;
    const tint = svg`<rect width="6" height="6" fill=${c} fill-opacity="0.3"></rect>`;
    switch (i % 6) {
      case 1:
        return svg`<pattern id=${id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">${tint}<rect width="2.5" height="6" fill=${c}></rect></pattern>`;
      case 2:
        return svg`<pattern id=${id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">${tint}<rect width="2.5" height="6" fill=${c}></rect></pattern>`;
      case 3:
        return svg`<pattern id=${id} width="6" height="6" patternUnits="userSpaceOnUse">${tint}<rect width="6" height="2.5" fill=${c}></rect></pattern>`;
      case 4:
        return svg`<pattern id=${id} width="6" height="6" patternUnits="userSpaceOnUse">${tint}<circle cx="3" cy="3" r="1.6" fill=${c}></circle></pattern>`;
      case 5:
        return svg`<pattern id=${id} width="6" height="6" patternUnits="userSpaceOnUse">${tint}<rect width="2" height="6" fill=${c}></rect><rect width="6" height="2" fill=${c}></rect></pattern>`;
      default:
        return svg`<pattern id=${id} width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill=${c}></rect></pattern>`;
    }
  }

  /** A ring of the first series' categories, each with the pattern and legend swatch a bar series would have. */
  #donut(data: ChartData, words: ChartLabels, lang: string) {
    const slices = donutOf(data);
    const fill = (i: number) => (i === 0 ? this.#colour(i) : `url(#${this.#id}-p${i})`);
    // A gap or a zero has no slice: the legend lists it, and the ring's name does not count it.
    const drawn = slices.filter((s) => s.path).length;
    // A lone slice has no neighbour to be separated from, and a stroke would cut the ring at the top.
    const separated = drawn > 1;
    return html`
      <svg class="plot donut" viewBox="0 0 200 200" role="img" aria-label=${words.donutSummary(drawn)}>
        <defs>
          ${slices.map((_, i) => this.#pattern(i))}
        </defs>
        ${slices.map((s, i) => (s.path ? svg`<path d=${s.path} fill=${fill(i)} stroke=${separated ? 'var(--wa-color-surface-default)' : 'none'} stroke-width="2"></path>` : nothing))}
      </svg>
      <ul class="legend">
        ${slices.map(
          (s, i) => html`<li>
            <svg width="28" height="12" aria-hidden="true">${svg`<rect x="2" y="1" width="24" height="10" fill=${fill(i)} stroke=${this.#colour(i)}></rect>`}</svg>
            <span>${s.x}</span>
            <span class="quiet">${formatValue(s.value, lang, this.format, this.currency)}</span>
          </li>`,
        )}
      </ul>
    `;
  }

  #plot(data: ChartData, layout: Layout, words: ChartLabels, lang: string, kind: Exclude<ChartKind, 'donut'>) {
    const { plot } = layout;
    const every = labelEvery(layout.categories.length, plot.right - plot.left);
    const bars = kind === 'bar';
    const single = layout.categories.length === 1;
    return html`
      <svg class="plot" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label=${words.summary(kind, data.series.length, layout.categories.length)}>
        <defs>
          ${data.series.map((_, i) => this.#pattern(i))}
        </defs>
        ${layout.ticks.map(
          (t) => svg`<line class=${t.value === 0 ? 'zero' : 'grid'} x1=${plot.left} x2=${plot.right} y1=${t.y} y2=${t.y} stroke-dasharray=${t.value === 0 ? '' : '2 3'}></line>
            <text x=${plot.left - 6} y=${t.y + 4} text-anchor="end">${t.text}</text>`,
        )}
        ${layout.categories.map((c, i) => (i % every === 0 ? svg`<text x=${layout.xs[i]!} y=${plot.bottom + 18} text-anchor="middle">${c}</text>` : nothing))}
        ${layout.series.map((s) => {
          const colour = this.#colour(s.index);
          if (bars) {
            return svg`${s.values.map((v) =>
              v
                ? svg`<rect x=${v.x - v.width / 2} y=${v.top} width=${v.width} height=${Math.max(v.height, 1)} fill=${s.index === 0 ? colour : `url(#${this.#id}-p${s.index})`} stroke=${colour} stroke-width="1"></rect>
                    ${single ? svg`<text class="value" x=${v.x} y=${v.y < layout.zero ? v.y - 6 : v.y + 14} text-anchor="middle">${v.text}</text>` : nothing}`
                : nothing,
            )}`;
          }
          // A line is broken at a gap, never drawn across it.
          const path = s.values.map((v, i) => (v ? `${s.values[i - 1] ? 'L' : 'M'}${v.x} ${v.y}` : '')).join(' ');
          const dash = DASHES[s.index % DASHES.length]!;
          return svg`<path d=${path} fill="none" stroke=${colour} stroke-width="2" stroke-dasharray=${dash} stroke-linejoin="round"></path>
            ${s.values.map((v, i) => (v && (layout.categories.length <= 24 || single || isolated(s.values, i)) ? mark(MARKS[s.index % MARKS.length]!, v.x, v.y, colour) : nothing))}
            ${single && s.values[0] ? svg`<text class="value" x=${s.values[0].x} y=${s.values[0].y - 10} text-anchor="middle">${s.values[0].text}</text>` : nothing}`;
        })}
      </svg>
      <ul class="legend">
        ${data.series.map((s, i) => {
          const colour = this.#colour(i);
          return html`<li>
            <svg width="28" height="12" aria-hidden="true">
              ${bars
                ? svg`<rect x="2" y="1" width="24" height="10" fill=${i === 0 ? colour : `url(#${this.#id}-p${i})`} stroke=${colour}></rect>`
                : svg`<line x1="0" x2="28" y1="6" y2="6" stroke=${colour} stroke-width="2" stroke-dasharray=${DASHES[i % DASHES.length]!}></line>${mark(MARKS[i % MARKS.length]!, 14, 6, colour)}`}
            </svg>
            <span>${s.label}</span>
          </li>`;
        })}
      </ul>
    `;
  }

  #table(data: ChartData, id: string, words: ChartLabels, lang: string, shown: boolean) {
    const t = tableOf(data);
    return html`<table id=${id} class=${shown ? '' : 'vh'}>
      <caption class="vh">${this.heading ?? ''}</caption>
      <thead>
        <tr>
          <th scope="col">${words.category}</th>
          ${t.head.map((h) => html`<th scope="col">${h}</th>`)}
        </tr>
      </thead>
      <tbody>
        ${t.rows.map((r) => html`<tr><th scope="row">${r.x}</th>${r.cells.map((c) => html`<td>${formatValue(c, lang, this.format, this.currency)}</td>`)}</tr>`)}
      </tbody>
    </table>`;
  }
}

if (!customElements.get('sub-chart')) customElements.define('sub-chart', SubChart);

declare global {
  interface HTMLElementTagNameMap {
    'sub-chart': SubChart;
  }
}
