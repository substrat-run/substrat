// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChartData } from '../src/chart-model.js';
import type { SubChart } from '../src/chart.js';
import type { SubStatTile } from '../src/stat-tile.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const series = (label: string, pts: Array<[string, string | null]>) => ({ label, points: pts.map(([x, value]) => ({ x, value })) });

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/chart.js');
  await import('../src/stat-tile.js');
});

afterEach(() => document.body.replaceChildren());

async function chart(load: () => Promise<ChartData>, props: Partial<SubChart> = {}): Promise<SubChart> {
  const el = document.createElement('sub-chart') as SubChart;
  Object.assign(el, { source: { load }, ...props });
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el;
}

describe('the chart', () => {
  const two = async (): Promise<ChartData> => ({ series: [series('Revenue', [['jan', '1000.10'], ['feb', '-20']]), series('Cost', [['jan', '300'], ['feb', '400']])] });

  it('is an image with a text alternative, and the same numbers as a real table, from the strings', async () => {
    const el = await chart(two, { heading: 'Money', format: 'money', currency: 'USD' });
    const svg = el.shadowRoot!.querySelector('svg.plot')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toContain('2 series');
    const table = el.shadowRoot!.querySelector('table')!;
    expect([...table.querySelectorAll('thead th')].map((t) => t.textContent)).toEqual(['Category', 'Revenue', 'Cost']);
    expect([...table.querySelectorAll('tbody tr')[0]!.children].map((c) => c.textContent)).toEqual(['jan', '$1,000.10', '$300.00']);
    expect(table.classList.contains('vh')).toBe(true);
  });

  it('shows the table to everyone on request, and says it is expanded', async () => {
    const el = await chart(two);
    const button = el.shadowRoot!.querySelector<HTMLElement>('header wa-button')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('table')!.classList.contains('vh')).toBe(false);
    expect(el.shadowRoot!.querySelector('header wa-button')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('tells each series apart by more than colour: a legend entry, a dash, a mark or a pattern', async () => {
    const bars = await chart(two);
    expect(bars.shadowRoot!.querySelectorAll('ul.legend li')).toHaveLength(2);
    expect(bars.shadowRoot!.querySelectorAll('pattern')).toHaveLength(2);
    expect([...bars.shadowRoot!.querySelectorAll('svg.plot rect')].some((r) => (r.getAttribute('fill') ?? '').startsWith('url(#'))).toBe(true);
    const lines = await chart(two, { kind: 'line' });
    const paths = [...lines.shadowRoot!.querySelectorAll('svg.plot path[stroke-dasharray]')];
    expect(new Set(paths.map((p) => p.getAttribute('stroke-dasharray'))).size).toBe(2);
    expect(lines.shadowRoot!.querySelectorAll('svg.plot circle, svg.plot rect[width="8"]').length).toBeGreaterThan(0);
  });

  it('draws a donut as one patterned slice per category, named with its value in the legend', async () => {
    const el = await chart(async () => ({ series: [series('Orders', [['open', '1000'], ['done', '250'], ['late', '0']])] }), { kind: 'donut' });
    const svg = el.shadowRoot!.querySelector('svg.plot.donut')!;
    expect(svg.getAttribute('aria-label')).toContain('Donut chart, 3 slices');
    const fills = [...svg.querySelectorAll(':scope > path')].map((p) => p.getAttribute('fill')!);
    expect(fills).toHaveLength(2);
    expect(new Set(fills).size).toBe(2);
    expect([...el.shadowRoot!.querySelectorAll('ul.legend li')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['open 1,000', 'done 250', 'late 0']);
  });

  it('does not draw a donut of data that is not parts of a total, says why, and lists it', async () => {
    const el = await chart(async () => ({ series: [series('a', [['x', '5'], ['y', '-1']])] }), { kind: 'donut' });
    expect(el.shadowRoot!.querySelector('svg.plot')).toBeNull();
    expect(el.shadowRoot!.textContent).toContain('a donut cannot show a value below zero');
    expect(el.shadowRoot!.querySelector('table')!.classList.contains('vh')).toBe(false);
  });

  it('draws no series in success, warning or danger', async () => {
    const el = await chart(async () => ({ series: Array.from({ length: 6 }, (_, i) => series(`s${i}`, [['x', '1']])) }));
    expect(el.shadowRoot!.innerHTML + (el.constructor as unknown as { css: { cssText: string } }).css.cssText).not.toMatch(/--_s\d:[^;]*(success|warning|danger)/);
  });

  it('says No data for an empty series and does not draw axes', async () => {
    for (const load of [async () => ({ series: [] }), async () => ({ series: [series('a', [])] })]) {
      const el = await chart(load);
      expect(el.shadowRoot!.textContent).toContain('No data.');
      expect(el.shadowRoot!.querySelector('svg.plot')).toBeNull();
    }
  });

  it('draws one point labelled with its value', async () => {
    const el = await chart(async () => ({ series: [series('a', [['x', '12.50']])] }));
    expect(el.shadowRoot!.querySelector('svg.plot text.value')!.textContent).toBe('12.50');
  });

  it('past its limits is not drawn, says so, and the table holds every point', async () => {
    const big = async (): Promise<ChartData> => ({ series: [series('a', Array.from({ length: 5 }, (_, i) => [`x${i}`, String(i)] as [string, string]))] });
    const el = await chart(big, { maxPoints: 3 });
    expect(el.shadowRoot!.querySelector('svg.plot')).toBeNull();
    expect(el.shadowRoot!.textContent).toContain('Too many to draw: 1 series (at most 6) and 5 points (at most 3)');
    const table = el.shadowRoot!.querySelector('table')!;
    expect(table.classList.contains('vh')).toBe(false);
    expect(table.querySelectorAll('tbody tr')).toHaveLength(5);
  });

  it('tells a 403 wall and a failed load from no data', async () => {
    const wall = await chart(() => Promise.reject(Object.assign(new Error('x'), { status: 403 })));
    expect(wall.shadowRoot!.querySelector('wa-callout')!.getAttribute('variant')).toBe('warning');
    expect(wall.shadowRoot!.textContent).not.toContain('No data');
    const broken = await chart(() => Promise.reject(new Error('x')));
    expect(broken.shadowRoot!.querySelector('wa-callout')!.getAttribute('variant')).toBe('danger');
    expect(broken.shadowRoot!.textContent).not.toContain('No data');
  });
});

describe('what tells a series apart, and what is refused', () => {
  const many = (n: number, pts = 3): ChartData => ({ series: Array.from({ length: n }, (_, i) => series(`s${i}`, Array.from({ length: pts }, (_, j) => [`x${j}`, String(i + j + 1)] as [string, string]))) });

  it('gives six bar series six patterns that differ without colour', async () => {
    const el = await chart(async () => many(6));
    const shapes = [...el.shadowRoot!.querySelectorAll('pattern')].map((p) => [p.getAttribute('patternTransform') ?? '', [...p.children].map((c) => `${c.tagName}${c.getAttribute('width') ?? ''}x${c.getAttribute('height') ?? ''}${c.getAttribute('r') ?? ''}`).join(',')].join('|'));
    expect(shapes).toHaveLength(6);
    expect(new Set(shapes).size).toBe(6);
  });

  it('refuses more than six series in words, however max-series is set', async () => {
    const el = await chart(async () => many(7), { maxSeries: 12 });
    expect(el.shadowRoot!.querySelector('svg.plot')).toBeNull();
    expect(el.shadowRoot!.textContent).toContain('7 series (at most 6)');
    expect(el.shadowRoot!.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
  });

  it('gives a point alone among gaps its mark, past 24 categories too', async () => {
    const pts: Array<[string, string | null]> = Array.from({ length: 30 }, (_, i) => [`x${String(i).padStart(2, '0')}`, null]);
    pts[10] = ['x10', '5'];
    pts[20] = ['x20', '6'];
    pts[21] = ['x21', '7'];
    const el = await chart(async () => ({ series: [series('a', pts)] }), { kind: 'line' });
    expect(el.shadowRoot!.querySelectorAll('svg.plot circle')).toHaveLength(1);
  });

  it('refuses a series that names a category twice, in words, and draws nothing', async () => {
    const el = await chart(async () => ({ series: [series('Revenue', [['jan', '1'], ['jan', '2']])] }));
    expect(el.shadowRoot!.querySelector('svg.plot')).toBeNull();
    expect(el.shadowRoot!.querySelector('[role=alert]')!.textContent).toContain('“Revenue” has two points at “jan”');
  });
});

describe('the tile', () => {
  async function tile(props: Partial<SubStatTile>): Promise<SubStatTile> {
    const el = document.createElement('sub-stat-tile') as SubStatTile;
    Object.assign(el, props);
    document.body.append(el);
    await flush();
    await el.updateComplete;
    return el;
  }
  const trend = (el: SubStatTile) => el.shadowRoot!.querySelector('.trend')!.textContent!.replace(/\s+/g, ' ').trim();

  it('draws the number from its string and a trend as arrow and word', async () => {
    const el = await tile({ label: 'Revenue', value: '1234567.80', delta: '12.5', deltaLabel: 'since last month', format: 'money', currency: 'USD' });
    expect(el.shadowRoot!.querySelector('.value')!.textContent).toBe('$1,234,567.80');
    expect(trend(el)).toBe('▲ +$12.50 up since last month');
  });

  it('is neutral without a good direction, and says better or worse with one', async () => {
    const neutral = await tile({ value: '5', delta: '2' });
    expect(neutral.shadowRoot!.querySelector('.better, .worse')).toBeNull();
    expect(trend(neutral)).not.toMatch(/better|worse/);
    const worse = await tile({ value: '5', delta: '2', good: 'down' });
    expect(trend(worse)).toContain('up, worse');
    expect(worse.shadowRoot!.querySelector('.worse')).not.toBeNull();
  });

  it('a source supplies the number, and a 403 or a failure is not a blank number', async () => {
    const ok = await tile({ source: { load: async () => ({ value: '3', delta: '-1' }) } });
    expect(ok.shadowRoot!.querySelector('.value')!.textContent).toBe('3');
    expect(trend(ok)).toContain('▼');
    const wall = await tile({ source: { load: () => Promise.reject(Object.assign(new Error('x'), { status: 403 })) } });
    expect(wall.shadowRoot!.textContent).toContain('You may not see this.');
    expect(wall.shadowRoot!.querySelector('.value')).toBeNull();
    const broken = await tile({ source: { load: () => Promise.reject(new Error('x')) } });
    expect(broken.shadowRoot!.querySelector('[role=alert]')).not.toBeNull();
  });

  it('says its number is old after a failed refresh', async () => {
    let fail = false;
    const el = await tile({ source: { load: async () => (fail ? Promise.reject(new Error('x')) : { value: '3' }) } });
    expect(el.shadowRoot!.querySelector('.stale')).toBeNull();
    fail = true;
    await el.reload();
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('.stale')!.textContent).toContain('earlier number');
    expect(el.shadowRoot!.querySelector('.value')!.textContent).toBe('3');
  });

  it('prints a value that is not a decimal as a dash', async () => {
    expect((await tile({ value: 'n/a' })).shadowRoot!.querySelector('.value')!.textContent).toBe('—');
  });
});
