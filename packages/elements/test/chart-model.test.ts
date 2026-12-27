import { describe, expect, it } from 'vitest';
import { ReadModel, categoriesOf, decimalOf, drawable, formatValue, labelEvery, layoutOf, signOf, tableOf, trendOf, type ChartData } from '../src/chart-model.js';

const data = (...series: Array<[string, Array<[string, string | number | null]>]>): ChartData => ({ series: series.map(([label, pts]) => ({ label, points: pts.map(([x, value]) => ({ x, value })) })) });
const SIZE = { width: 640, height: 260 };

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

describe('numbers are decimal strings', () => {
  it('takes a decimal string or a finite number and nothing else', () => {
    expect(['1', '-2.50', '+3', 4.5, '0.1'].map(decimalOf)).toEqual(['1', '-2.50', '+3', '4.5', '0.1']);
    expect(['', 'abc', '1e3', '1,5', '.5', null, undefined, NaN, Infinity].map(decimalOf)).toEqual(Array(9).fill(null));
  });

  it('prints from the string: no float error, no lost digits, a gap as a dash', () => {
    expect(formatValue('0.30', 'en')).toBe('0.3');
    expect(formatValue('12345678901234567890.12', 'en')).toBe('12,345,678,901,234,567,890.12');
    expect(formatValue('1234.50', 'en', 'money', 'USD')).toBe('$1,234.50');
    expect(formatValue(null, 'en')).toBe('—');
    expect(formatValue('abc', 'en')).toBe('—');
  });

  it('reads a sign from the string', () => {
    expect(['-0.0001', '0.00', '-0', '+7', 'x'].map(signOf)).toEqual([-1, 0, 0, 1, null]);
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
    expect(trendOf('0.00', 'up', 'en')).toEqual({ word: 'flat', verdict: null, text: '0' });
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
