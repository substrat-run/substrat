/**
 * What a chart and a stat tile know, with no DOM in it: a read that is a wall, a failure or data,
 * the limits past which a chart is not drawn, the geometry of a bar, line or donut chart, the table of
 * the same numbers, and a tile's trend.
 *
 * **Numbers are strings.** A value arrives as a decimal string (or a number, taken as its `String`)
 * and is printed from that string, through `Intl.NumberFormat` which takes a string whole, never from
 * a float it was turned into. `Number()` is used in one place only: to turn a value into a position
 * on the page, which is a drawing and is approximate. A value that is not a decimal is a gap, drawn
 * as none and printed as "—".
 *
 * Nothing is dropped silently. A chart over more series or points than its stated limits is not
 * drawn, says so, and the table has them all.
 */

/** A decimal: an optional sign, digits, an optional fraction, and an optional exponent (a number's `String` can have one). */
const DECIMAL = /^([-+]?)(\d+)(?:\.(\d+))?(?:[eE]([-+]?\d+))?$/;

export type Value = string | number | null | undefined;

/** `1.5e-7` as the plain decimal `0.00000015`, shifting the point in the digits, never through a float. */
function plain(sign: string, whole: string, fraction: string, exponent: number): string {
  let digits = whole + fraction;
  let point = whole.length + exponent;
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits;
    point = 1;
  } else if (point > digits.length) {
    digits += '0'.repeat(point - digits.length);
  }
  const int = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const frac = digits.slice(point);
  return `${sign === '-' ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

/** The value as a plain decimal string (an exponent expanded, a `+` dropped), or `null` when it is not one (a gap). */
export function decimalOf(value: Value): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : value.trim();
  const m = DECIMAL.exec(text);
  if (!m) return null;
  if (m[4] === undefined) return text.startsWith('+') ? text.slice(1) : text;
  const exponent = Number(m[4]);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 400) return null;
  return plain(m[1]!, m[2]!, m[3] ?? '', exponent);
}

const isZero = (decimal: string): boolean => /^[-+]?0+(\.0+)?$/.test(decimal);

/** Which way a decimal string points: its sign, not a float's. */
export function signOf(value: Value): -1 | 0 | 1 | null {
  const text = decimalOf(value);
  if (text === null) return null;
  return isZero(text) ? 0 : text.startsWith('-') ? -1 : 1;
}

export type ChartKind = 'bar' | 'line' | 'donut';
export type NumberFormat = 'number' | 'money';

/**
 * A value as a person reads it, from the string: every digit it has is shown (`0.0004` is `0.0004`,
 * `1.23456` is `1.23456`, `0.30` is `0.30`), and money keeps at least its currency's digits. `—` for a gap.
 * Intl takes the decimal string whole, so no float is in between.
 */
export function formatValue(value: Value, locale: string | undefined, format: NumberFormat = 'number', currency?: string): string {
  const decimal = decimalOf(value);
  if (decimal === null) return '—';
  const text = isZero(decimal) ? decimal.replace(/^-/, '') : decimal;
  const own = Math.min(100, text.split('.')[1]?.length ?? 0);
  const money = format === 'money' && currency;
  const options: Intl.NumberFormatOptions = money ? { style: 'currency', currency } : {};
  const floor = money ? new Intl.NumberFormat(locale, options).resolvedOptions().maximumFractionDigits ?? 2 : 0;
  options.minimumFractionDigits = Math.max(own, floor);
  options.maximumFractionDigits = Math.max(own, floor);
  return new Intl.NumberFormat(locale, options).format(text as unknown as number);
}

export interface ChartPoint {
  /** The category or time this point sits at. */
  x: string;
  value: Value;
}

export interface ChartSeries {
  label: string;
  points: ChartPoint[];
}

export interface ChartData {
  series: ChartSeries[];
  /** The order of the categories, left to right and top to bottom in the table. Absent, see `categoriesOf`. */
  categories?: string[];
}

export interface ChartSource {
  /** The app's read, behind its own permission check. A 403 is a wall. */
  load(): Promise<ChartData>;
}

export type ReadPhase = 'loading' | 'ready' | 'forbidden' | 'error';

export interface ReadState<T> {
  phase: ReadPhase;
  data: T | null;
  /** A re-read is under way over data already shown. */
  refreshing: boolean;
  /** A re-read failed; the data on screen stays. */
  problem: boolean;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

/**
 * One read, which of four things it came to — loading, data, a 403 wall, a failure — and never "no
 * data" for the last two. An answer to an older read never overwrites a newer one.
 */
export class ReadModel<T> {
  state: ReadState<T> = { phase: 'loading', data: null, refreshing: false, problem: false };
  #generation = 0;

  constructor(
    private readonly read: () => Promise<T>,
    private readonly onChange: (state: ReadState<T>) => void,
  ) {}

  #set(patch: Partial<ReadState<T>>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  async load(): Promise<void> {
    const generation = ++this.#generation;
    const shown = this.state.phase === 'ready';
    this.#set(shown ? { refreshing: true, problem: false } : { phase: 'loading', problem: false });
    try {
      const data = await this.read();
      if (generation !== this.#generation) return;
      this.#set({ phase: 'ready', data, refreshing: false, problem: false });
    } catch (error) {
      if (generation !== this.#generation) return;
      if (statusOf(error) === 403) this.#set({ phase: 'forbidden', data: null, refreshing: false, problem: false });
      else if (shown) this.#set({ refreshing: false, problem: true });
      else this.#set({ phase: 'error', data: null, refreshing: false, problem: false });
    }
  }
}

/** The most a chart draws unless told otherwise. Past either, it says so and the table has the rest. */
export const DEFAULT_LIMITS = { series: 6, points: 60 } as const;
export interface ChartLimits {
  series: number;
  points: number;
}

export type Drawable =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'too-many'; series: number; points: number }
  | { ok: false; reason: 'duplicate'; series: string; x: string }
  /** A donut shares one total out: it takes one series, nothing below zero and something above it. */
  | { ok: false; reason: 'not-shares'; why: 'series' | 'negative' | 'zero' };

/** The most series told apart without colour: six dashes, six marks, six bar patterns. */
export const MAX_SERIES = 6;

/** A series that names one category twice: which is not said, since either value could be the one meant. */
export function duplicateOf(data: ChartData): { series: string; x: string } | null {
  for (const s of data.series) {
    const seen = new Set<string>();
    for (const p of s.points) {
      if (seen.has(p.x)) return { series: s.label, x: p.x };
      seen.add(p.x);
    }
  }
  return null;
}

const ISO_DATE = /^\d{4}-\d{2}(-\d{2})?([T ]\d{2}:\d{2}.*)?$/;

/**
 * The categories in the order they are drawn. The source's `categories` come first, in its order, and
 * any category its points name that it left out follow. With none given, ISO dates and times
 * (`2026-01`, `2026-01-31`) are sorted ascending, since series that start at different times would
 * otherwise zig-zag; anything else keeps the order the series first name it.
 */
export function categoriesOf(data: ChartData): string[] {
  const seen = new Set<string>(data.categories ?? []);
  const given = seen.size;
  for (const s of data.series) for (const p of s.points) seen.add(p.x);
  const all = [...seen];
  if (given === 0 && all.length > 0 && all.every((x) => ISO_DATE.test(x))) return all.sort();
  return all;
}

/** The limits in force: a number that is not a finite count (a non-numeric attribute reads NaN) is the default, and series never pass six. */
export function limitsOf(limits: Partial<ChartLimits> = DEFAULT_LIMITS): ChartLimits {
  const count = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
  return { series: Math.min(count(limits.series, DEFAULT_LIMITS.series), MAX_SERIES), points: count(limits.points, DEFAULT_LIMITS.points) };
}

/**
 * Whether the data can be drawn: it names no category twice in a series, has a value somewhere, and is
 * within the limits. The series limit is never above `MAX_SERIES`, however it is asked for. A donut's
 * categories are its slices, each told apart by a pattern, so it takes at most `MAX_SERIES` of them.
 */
export function drawable(data: ChartData, rawLimits: Partial<ChartLimits> = DEFAULT_LIMITS, kind?: ChartKind): Drawable {
  const limits = limitsOf(rawLimits);
  const duplicate = duplicateOf(data);
  if (duplicate) return { ok: false, reason: 'duplicate', ...duplicate };
  const points = categoriesOf(data).length;
  const series = data.series.length;
  if (!data.series.some((s) => s.points.some((p) => decimalOf(p.value) !== null))) return { ok: false, reason: 'empty', series, points };
  if (kind === 'donut') {
    if (series > 1) return { ok: false, reason: 'not-shares', why: 'series' };
    const signs = data.series[0]!.points.map((p) => signOf(p.value));
    if (signs.includes(-1)) return { ok: false, reason: 'not-shares', why: 'negative' };
    if (points > Math.min(MAX_SERIES, limits.points)) return { ok: false, reason: 'too-many', series, points };
    if (!signs.includes(1)) return { ok: false, reason: 'not-shares', why: 'zero' };
    return { ok: true };
  }
  if (series > limits.series || points > limits.points) return { ok: false, reason: 'too-many', series, points };
  return { ok: true };
}

export interface Slice {
  /** The category this slice is. */
  x: string;
  /** The value as a plain decimal, or `null` for a gap. */
  value: string | null;
  /** The slice as an SVG path in a 200 by 200 box, clockwise from the top; `null` for a gap or a zero, which have no area. */
  path: string | null;
}

/** A point on the donut's ring: `turn` is the share of a full turn, clockwise from the top. */
const onRing = (turn: number, radius: number): string => {
  const angle = turn * 2 * Math.PI;
  return `${(100 + radius * Math.sin(angle)).toFixed(2)} ${(100 - radius * Math.cos(angle)).toFixed(2)}`;
};

/**
 * One slice per category of the first series, for data `drawable` accepts as a donut. Each arc is drawn
 * in two halves, so a single slice that is the whole ring still has an arc to follow.
 */
export function donutOf(data: ChartData): Slice[] {
  const values = new Map(data.series[0]?.points.map((p) => [p.x, decimalOf(p.value)] as const));
  const categories = categoriesOf(data);
  const total = categories.reduce((sum, x) => sum + Number(values.get(x) ?? 0), 0);
  let before = 0;
  return categories.map((x) => {
    const value = values.get(x) ?? null;
    const share = Number(value ?? 0) / total;
    if (!(share > 0)) return { x, value, path: null };
    const [from, mid, to] = [before, before + share / 2, before + share];
    before = to;
    const outer = `A96 96 0 0 1 ${onRing(mid, 96)} A96 96 0 0 1 ${onRing(to, 96)}`;
    const inner = `A58 58 0 0 0 ${onRing(mid, 58)} A58 58 0 0 0 ${onRing(from, 58)}`;
    return { x, value, path: `M${onRing(from, 96)} ${outer} L${onRing(to, 58)} ${inner} Z` };
  });
}

export interface TableData {
  head: string[];
  rows: Array<{ x: string; cells: Array<string | null> }>;
}

/** The same numbers as a table: one row per category, one column per series, the original strings. */
export function tableOf(data: ChartData): TableData {
  const lookup = data.series.map((s) => new Map(s.points.map((p) => [p.x, decimalOf(p.value)] as const)));
  return { head: data.series.map((s) => s.label), rows: categoriesOf(data).map((x) => ({ x, cells: lookup.map((m) => m.get(x) ?? null) })) };
}

/** Whether a point is on its own: no neighbour either side has a value, so a line has nothing to draw to it. */
export const isolated = (values: ReadonlyArray<unknown>, i: number): boolean => values[i] != null && values[i - 1] == null && values[i + 1] == null;

/** The distinguishing marks of series `i`, so no series rests on colour alone. */
export const DASHES = ['', '7 4', '2 4', '9 4 2 4', '1 5', '12 5'] as const;
export const MARKS = ['circle', 'square', 'triangle', 'diamond', 'cross', 'ring'] as const;
export type Mark = (typeof MARKS)[number];

export interface Tick {
  value: number;
  y: number;
  /** The label, made from a decimal string of the tick and never from a float's `String`. */
  text: string;
}

export interface Layout {
  width: number;
  height: number;
  /** The plot area. */
  plot: { left: number; right: number; top: number; bottom: number };
  /** y of the zero line. */
  zero: number;
  ticks: Tick[];
  categories: string[];
  /** x of each category's centre. */
  xs: number[];
  bandWidth: number;
  series: Array<{
    index: number;
    label: string;
    /** One per category; `null` is a gap. */
    values: Array<{ y: number; x: number; text: string; width: number; top: number; height: number } | null>;
  }>;
}

/** A tidy step for an axis: 1, 2 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
}

/**
 * Where everything goes. The domain always includes zero, so a negative value hangs below a baseline
 * and a flat series is not stretched into a drama; all-zero data gets a unit domain rather than a
 * division by zero. One point is a band across the plot.
 */
export function layoutOf(data: ChartData, kind: ChartKind, size: { width: number; height: number }, locale?: string, format: NumberFormat = 'number', currency?: string): Layout {
  const categories = categoriesOf(data);
  const plot = { left: 56, right: size.width - 12, top: 12, bottom: size.height - 32 };
  const numbers = data.series.flatMap((s) => s.points.map((p) => decimalOf(p.value))).filter((v): v is string => v !== null).map(Number);
  let min = Math.min(0, ...numbers);
  let max = Math.max(0, ...numbers);
  if (min === max) max = min + 1;
  const step = niceStep(max - min, 4);
  min = Math.floor(min / step) * step;
  max = Math.ceil(max / step) * step;
  const y = (v: number) => plot.bottom - ((v - min) / (max - min)) * (plot.bottom - plot.top);
  const ticks: Tick[] = [];
  // A tick is a multiple of the step, so the digits it needs are the step's: no float noise in its label.
  const places = Math.min(20, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  for (let v = min; v <= max + step / 2; v += step) {
    const value = Math.abs(v) < step / 1e6 ? 0 : v;
    ticks.push({ value, y: y(v), text: formatValue(value.toFixed(places), locale, format, currency) });
  }
  const bandWidth = (plot.right - plot.left) / Math.max(1, categories.length);
  const xs = categories.map((_, i) => plot.left + bandWidth * (i + 0.5));
  const group = data.series.length;
  const barWidth = Math.max(2, (bandWidth * 0.7) / Math.max(1, group));
  const zero = y(0);
  return {
    width: size.width,
    height: size.height,
    plot,
    zero,
    ticks,
    categories,
    xs,
    bandWidth,
    series: data.series.map((s, index) => {
      const byX = new Map(s.points.map((p) => [p.x, p.value] as const));
      return {
        index,
        label: s.label,
        values: categories.map((c, i) => {
          const text = decimalOf(byX.get(c));
          if (text === null) return null;
          const py = y(Number(text));
          const cx = kind === 'bar' ? xs[i]! - (barWidth * group) / 2 + barWidth * (index + 0.5) : xs[i]!;
          return { x: cx, y: py, text: formatValue(text, locale, format, currency), width: barWidth, top: Math.min(py, zero), height: Math.abs(zero - py) };
        }),
      };
    }),
  };
}

/** Every `n`th category label, so labels do not run into each other. */
export const labelEvery = (categories: number, width: number): number => Math.max(1, Math.ceil(categories / Math.max(1, Math.floor(width / 64))));

export type TrendWord = 'up' | 'down' | 'flat';

export interface Trend {
  word: TrendWord;
  /** `better` or `worse` when the app said which way is good, and the move is not flat; otherwise null. */
  verdict: 'better' | 'worse' | null;
  /** The change as printed: a sign and the magnitude from the string. */
  text: string;
}

/** A tile's trend. Up is not always good, so a verdict needs the app to say which way is. */
export function trendOf(delta: Value, good: 'up' | 'down' | undefined, locale?: string, format: NumberFormat = 'number', currency?: string): Trend | null {
  const text = decimalOf(delta);
  const sign = signOf(delta);
  if (text === null || sign === null) return null;
  const word: TrendWord = sign > 0 ? 'up' : sign < 0 ? 'down' : 'flat';
  const magnitude = formatValue(text.replace(/^[-+]/, ''), locale, format, currency);
  const shown = sign === 0 ? magnitude : `${sign > 0 ? '+' : '−'}${magnitude}`;
  return { word, verdict: (good === 'up' || good === 'down') && word !== 'flat' ? (word === good ? 'better' : 'worse') : null, text: shown };
}

export interface TileData {
  value: Value;
  /** The change since the last period, as a signed decimal. */
  delta?: Value;
}

export interface TileSource {
  load(): Promise<TileData>;
}
