import { describe, expect, it } from 'vitest';
import { ReadModel, categoriesOf, decimalOf, donutOf, drawable, formatValue, labelEvery, layoutOf, signOf, tableOf, trendOf, type ChartData } from '../src/chart-model.js';

const data = (...series: Array<[string, Array<[string, string | number | null]>]>): ChartData => ({ series: series.map(([label, pts]) => ({ label, points: pts.map(([x, value]) => ({ x, value })) })) });
const SIZE = { width: 640, height: 260 };

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

describe('numbers are decimal strings', () => {
  it('reads a limit that is not a finite count as the default, so six series stay the most', () => {
    const seven = data(...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((l): [string, Array<[string, number]>] => [l, [['x', 1]]]));
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 99]) expect(drawable(seven, { series: bad, points: 60 })).toMatchObject({ ok: false, reason: 'too-many' });
    expect(drawable(data(['a', [['x', 1]]]), { series: 6, points: Number.NaN })).toEqual({ ok: true });
  });

  it('reads a good that is neither up nor down as unset: no move is better or worse', () => {
    expect(trendOf('3', 'higher' as unknown as 'up', 'en')?.verdict).toBeNull();
    expect(trendOf('3', 'Up' as unknown as 'up', 'en')?.verdict).toBeNull();
    expect(trendOf('3', 'down', 'en')?.verdict).toBe('worse');
  });

  it('takes a decimal string or a finite number and nothing else', () => {
    expect(['1', '-2.50', '+3', 4.5, '0.1'].map(decimalOf)).toEqual(['1', '-2.50', '3', '4.5', '0.1']);
    expect(['', 'abc', '1e', '1,5', '.5', '1e999', null, undefined, NaN, Infinity].map(decimalOf)).toEqual(Array(10).fill(null));
  });

  it('prints from the string: no float error, no lost digits, a gap as a dash', () => {
    expect(formatValue('0.30', 'en')).toBe('0.30');
    expect(formatValue('12345678901234567890.12', 'en')).toBe('12,345,678,901,234,567,890.12');
    expect(formatValue('1234.50', 'en', 'money', 'USD')).toBe('$1,234.50');
    expect(formatValue(null, 'en')).toBe('—');
    expect(formatValue('abc', 'en')).toBe('—');
  });

  it('reads a sign from the string', () => {
    expect(['-0.0001', '0.00', '-0', '+7', 'x'].map(signOf)).toEqual([-1, 0, 0, 1, null]);
  });
});

describe('every digit is shown, and exponent forms are numbers', () => {
  it('does not round to Intl’s three fraction digits, and prints no negative zero', () => {
    expect(['0.0004', '-0.0004', '1.23456', '-0.0', '0'].map((v) => formatValue(v, 'en'))).toEqual(['0.0004', '-0.0004', '1.23456', '0.0', '0']);
    expect(formatValue('0.004', 'en', 'money', 'USD')).toBe('$0.004');
    expect(formatValue('5', 'en', 'money', 'USD')).toBe('$5.00');
    expect(trendOf('0.0004', 'up', 'en')).toEqual({ word: 'up', verdict: 'better', text: '+0.0004' });
  });

  it('expands an exponent into a plain decimal, from the digits and never through a float', () => {
    expect([1e21, 1e-7, '1e-7', '1.5E3', '-2.5e-3', 123e-9, '12e+2'].map(decimalOf)).toEqual(['1000000000000000000000', '0.0000001', '0.0000001', '1500', '-0.0025', '0.000000123', '1200']);
    expect(formatValue(1e-7, 'en')).toBe('0.0000001');
  });

  it('labels the axis and the points of tiny numbers from decimal strings', () => {
    const l = layoutOf(data(['a', [['x', '0.0000001'], ['y', '0.0000003']]]), 'bar', SIZE, 'en');
    expect(l.ticks.map((t) => t.text).every((t) => /^\d(\.\d+)?$/.test(t))).toBe(true);
    expect(l.ticks.some((t) => t.text === '0.0000003' || t.text === '0.0000004')).toBe(true);
    expect(l.series[0]!.values.map((v) => v!.text)).toEqual(['0.0000001', '0.0000003']);
    expect(drawable(data(['a', [['x', 1e-7]]]))).toEqual({ ok: true });
  });
});

/** A decimal as (sign, digits, scale) with the trailing zeros trimmed, so two spellings of one value compare equal. */
function canon(text: string): string {
  const neg = text.startsWith('-');
  const [w = '', f = ''] = text.replace(/^[-+]/, '').split('.');
  const digits = (w + f).replace(/^0+/, '');
  const scale = f.length - (w + f).length + (w + f).replace(/^0+/, '').length;
  const trimmed = digits.replace(/0+$/, '');
  const drop = digits.length - trimmed.length;
  return trimmed === '' ? '0' : `${neg ? '-' : ''}${trimmed}e${drop - f.length}`.replace(/e(-?\d+)$/, (_, e) => `e${e}`) + (scale ? '' : '');
}

describe('what is printed reads back as the value that was given', () => {
  // A deterministic spread: tiny, huge, negative, exponent, trailing zeros, long fractions, money-sized.
  const rng = (() => { let x = 12345; return () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648; })();
  const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rng() * 10)).join('');
  const samples: string[] = [];
  for (let i = 0; i < 400; i++) {
    const whole = digits(1 + Math.floor(rng() * 24)).replace(/^0+(?=\d)/, '');
    const fraction = rng() < 0.7 ? digits(1 + Math.floor(rng() * 14)) : '';
    const sign = rng() < 0.4 ? '-' : '';
    const exp = rng() < 0.2 ? `e${rng() < 0.5 ? '-' : '+'}${Math.floor(rng() * 25)}` : '';
    samples.push(`${sign}${whole}${fraction ? `.${fraction}` : ''}${exp}`);
  }
  samples.push('0.0004', '-0.0004', '1.23456', '1234.50', '0.10', '100', '1e21', '1e-7', '99999999999999999999.99', '-0.0000000001', '0.30000000000000004');

  it('the comparison tells values apart, and spellings of one value together', () => {
    expect(canon('0.0004')).not.toBe(canon('0'));
    expect(canon('1.235')).not.toBe(canon('1.23456'));
    expect(canon('12.50')).toBe(canon('12.5'));
    expect(canon('-5')).not.toBe(canon('5'));
  });

  const back = (printed: string) => printed.replace(/[^\d.,-]/g, '').replace(/,/g, '').replace(/^-0(\.0*)?$/, '0$1');

  it.each([['number', undefined], ['money', 'USD'], ['money', 'JPY']] as const)('in %s format (%s)', (format, currency) => {
    for (const sample of samples) {
      const exact = decimalOf(sample)!;
      const printed = formatValue(sample, 'en', format, currency);
      expect(canon(back(printed)), `${sample} -> ${printed}`).toBe(canon(exact.replace(/^-(0(\.0*)?)$/, '$1')));
    }
  });
});

describe('the order of categories', () => {
  it('sorts ISO dates when series start at different times, so a line does not zig-zag', () => {
    const d = data(['A', [['2026-01', '1'], ['2026-03', '3']]], ['B', [['2026-02', '2']]]);
    expect(categoriesOf(d)).toEqual(['2026-01', '2026-02', '2026-03']);
    expect(tableOf(d).rows.map((r) => r.x)).toEqual(['2026-01', '2026-02', '2026-03']);
  });

  it('keeps first-seen order for other labels, and the source’s own order when it gives one', () => {
    expect(categoriesOf(data(['A', [['north', '1'], ['south', '2']]], ['B', [['east', '3']]]))).toEqual(['north', 'south', 'east']);
    const given: ChartData = { ...data(['A', [['2026-01', '1'], ['2026-03', '3']]], ['B', [['2026-02', '2']]]), categories: ['2026-03', '2026-02'] };
    expect(categoriesOf(given)).toEqual(['2026-03', '2026-02', '2026-01']);
  });
});

describe('what can be drawn', () => {
  it('an empty series, no points and nothing but gaps are empty, not a chart', () => {
    expect(drawable(data())).toMatchObject({ ok: false, reason: 'empty' });
    expect(drawable(data(['a', []]))).toMatchObject({ ok: false, reason: 'empty' });
    expect(drawable(data(['a', [['x', null], ['y', 'n/a']]]))).toMatchObject({ ok: false, reason: 'empty' });
    expect(drawable(data(['a', [['x', '0']]]))).toEqual({ ok: true });
  });

  it('past the stated limits it is not drawn, and says how many it had', () => {
    const many = data(...Array.from({ length: 3 }, (_, i): [string, Array<[string, string]>] => [`s${i}`, Array.from({ length: 5 }, (_, j) => [`x${j}`, '1'] as [string, string])]));
    expect(drawable(many, { series: 2, points: 10 })).toEqual({ ok: false, reason: 'too-many', series: 3, points: 5 });
    expect(drawable(many, { series: 3, points: 4 })).toEqual({ ok: false, reason: 'too-many', series: 3, points: 5 });
    expect(drawable(many, { series: 3, points: 5 })).toEqual({ ok: true });
  });

  it('the table has every point and the original strings, in the order first named', () => {
    const d = data(['A', [['jan', '1.10'], ['feb', '2']]], ['B', [['feb', '3.00'], ['mar', 4]]]);
    expect(categoriesOf(d)).toEqual(['jan', 'feb', 'mar']);
    expect(tableOf(d)).toEqual({ head: ['A', 'B'], rows: [{ x: 'jan', cells: ['1.10', null] }, { x: 'feb', cells: ['2', '3.00'] }, { x: 'mar', cells: [null, '4'] }] });
  });
});

describe('the drawing', () => {
  it('one point is a band across the plot with its value labelled', () => {
    const l = layoutOf(data(['a', [['x', '5']]]), 'bar', SIZE, 'en');
    expect(l.categories).toEqual(['x']);
    expect(l.series[0]!.values[0]).toMatchObject({ text: '5' });
    expect(l.xs[0]).toBeCloseTo((l.plot.left + l.plot.right) / 2);
  });

  it('negative values hang below a zero baseline and the axis includes zero', () => {
    const l = layoutOf(data(['a', [['x', '-5'], ['y', '10']]]), 'bar', SIZE, 'en');
    const [neg, pos] = l.series[0]!.values;
    expect(neg!.top).toBeCloseTo(l.zero);
    expect(neg!.y).toBeGreaterThan(l.zero);
    expect(pos!.y).toBeLessThan(l.zero);
    expect(l.ticks.some((t) => t.value === 0)).toBe(true);
    expect(Math.min(...l.ticks.map((t) => t.value))).toBeLessThanOrEqual(-5);
  });

  it('all zero, and all equal, get a sane domain with finite positions', () => {
    for (const v of ['0', '7']) {
      const l = layoutOf(data(['a', [['x', v], ['y', v]]]), 'line', SIZE, 'en');
      expect(l.series[0]!.values.every((p) => Number.isFinite(p!.y))).toBe(true);
      expect(l.ticks.length).toBeGreaterThan(1);
    }
  });

  it('a gap is a gap, not a zero', () => {
    const l = layoutOf(data(['a', [['x', '1'], ['y', null], ['z', '3']]]), 'line', SIZE, 'en');
    expect(l.series[0]!.values.map((v) => v === null)).toEqual([false, true, false]);
  });

  it('money is labelled from the string, and bars of a group sit side by side', () => {
    const l = layoutOf(data(['a', [['x', '1234.50']]], ['b', [['x', '2']]]), 'bar', SIZE, 'en', 'money', 'USD');
    expect(l.series[0]!.values[0]!.text).toBe('$1,234.50');
    expect(l.series[0]!.values[0]!.x).toBeLessThan(l.series[1]!.values[0]!.x);
  });

  it('spaces its category labels out as the plot narrows', () => {
    expect(labelEvery(5, 600)).toBe(1);
    expect(labelEvery(60, 600)).toBeGreaterThan(1);
  });
});

describe('a trend', () => {
  it('is neutral until the app says which way is good, then better or worse', () => {
    expect(trendOf('12.5', undefined, 'en')).toEqual({ word: 'up', verdict: null, text: '+12.5' });
    expect(trendOf('-3', undefined, 'en')).toEqual({ word: 'down', verdict: null, text: '−3' });
    expect(trendOf('12.5', 'up', 'en')).toMatchObject({ verdict: 'better' });
    expect(trendOf('12.5', 'down', 'en')).toMatchObject({ verdict: 'worse' });
    expect(trendOf('-3', 'down', 'en')).toMatchObject({ verdict: 'better' });
    expect(trendOf('0.00', 'up', 'en')).toEqual({ word: 'flat', verdict: null, text: '0.00' });
  });

  it('says nothing for a delta that is not a decimal, and prints money from the string', () => {
    expect(trendOf('n/a', 'up')).toBeNull();
    expect(trendOf(undefined, 'up')).toBeNull();
    expect(trendOf('-1200.10', undefined, 'en', 'money', 'USD')).toMatchObject({ text: '−$1,200.10' });
  });
});

describe('a read', () => {
  it('tells a 403 wall and a failure from data, never as no data', async () => {
    const wall = new ReadModel(() => Promise.reject(new Refusal(403)), () => undefined);
    await wall.load();
    expect(wall.state).toMatchObject({ phase: 'forbidden', data: null });
    const broken = new ReadModel(() => Promise.reject(new Refusal(500)), () => undefined);
    await broken.load();
    expect(broken.state).toMatchObject({ phase: 'error', data: null });
  });

  it('keeps data on screen when a re-read fails, and an older answer never overwrites a newer', async () => {
    let fail = false;
    const kept = new ReadModel(async () => (fail ? Promise.reject(new Refusal(500)) : 'a'), () => undefined);
    await kept.load();
    fail = true;
    await kept.load();
    expect(kept.state).toMatchObject({ phase: 'ready', data: 'a', problem: true });
    const answers: Array<(v: string) => void> = [];
    const m = new ReadModel<string>(() => new Promise((r) => answers.push(r)), () => undefined);
    const first = m.load();
    const second = m.load();
    answers[1]!('new');
    await second;
    answers[0]!('old');
    await first;
    expect(m.state.data).toBe('new');
  });
});

describe('a donut', () => {
  const one = (...values: Array<string | null>) => data(['a', values.map((v, i): [string, string | null] => [`x${i}`, v])]);

  it('takes one series of parts, at most six, and says which rule the data breaks', () => {
    const verdict = (d: ChartData) => drawable(d, undefined, 'donut');
    expect(verdict(data(['a', [['x', '1']]], ['b', [['x', '1']]]))).toEqual({ ok: false, reason: 'not-shares', why: 'series' });
    expect(verdict(one('5', '-1'))).toEqual({ ok: false, reason: 'not-shares', why: 'negative' });
    expect(verdict(one('0', null, '0.00'))).toEqual({ ok: false, reason: 'not-shares', why: 'zero' });
    expect(verdict(one('1', '1', '1', '1', '1', '1', '1'))).toMatchObject({ ok: false, reason: 'too-many', points: 7 });
    expect(verdict(one('1', '1', '1', '1', '1', '1'))).toEqual({ ok: true });
  });

  it('shares the ring out clockwise from the top, with no area for a gap or a zero', () => {
    const slices = donutOf(one('1', null, '0', '3'));
    expect(slices.map((s) => s.value)).toEqual(['1', null, '0', '3']);
    expect(slices.map((s) => s.path !== null)).toEqual([true, false, false, true]);
    // A quarter: from the top to three o'clock, where the three quarters begin.
    expect(slices[0]!.path).toMatch(/^M100\.00 4\.00 A96 96 0 0 1 .+ 196\.00 100\.00 L158\.00 100\.00 /);
    expect(slices[3]!.path).toMatch(/^M196\.00 100\.00 /);
    // The whole ring is two arcs a side, never one whose ends coincide.
    expect(donutOf(one('7'))[0]!.path).toContain('A96 96 0 0 1 100.00 196.00 A96 96 0 0 1 100.00 4.00');
  });
});
