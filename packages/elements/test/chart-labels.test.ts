// @vitest-environment jsdom
/** The words, replaceable and layered on the registry. Its own file: a registered translation is page-wide. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubChart } from '../src/chart.js';

let module: typeof import('../src/chart.js');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  module = await import('../src/chart.js');
});

afterEach(() => document.body.replaceChildren());

async function empty(lang?: string, labels?: SubChart['labels']): Promise<string> {
  const el = document.createElement('sub-chart') as SubChart;
  if (lang) el.setAttribute('lang', lang);
  if (labels) el.labels = labels;
  el.source = { load: async () => ({ series: [] }) };
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el.shadowRoot!.querySelector('p')!.textContent!.trim();
}

describe('the words', () => {
  it('say English by default, take the element’s own labels first, then the language registered', async () => {
    const english = module.CHART_LABELS.empty;
    expect(await empty()).toBe(english);
    expect(await empty(undefined, { empty: 'Nothing here' })).toBe('Nothing here');
    module.registerChartLabels('sv', { empty: 'Inga data.' });
    expect(await empty('sv')).toBe('Inga data.');
    expect(await empty('sv', { empty: 'Egen text' })).toBe('Egen text');
    expect(await empty('de')).toBe(english);
  });
});
