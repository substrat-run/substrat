// @vitest-environment jsdom
/** The detail's words, replaceable and layered on the registry. Its own file: a registered translation is page-wide. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubEntityDetail } from '../src/entity-detail.js';

let module: typeof import('../src/entity-detail.js');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  module = await import('../src/entity-detail.js');
});

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('lang');
});

async function gone(lang?: string, labels?: SubEntityDetail['labels']): Promise<string> {
  const el = document.createElement('sub-entity-detail') as SubEntityDetail;
  if (lang) el.setAttribute('lang', lang);
  el.load = () => Promise.reject(Object.assign(new Error('x'), { status: 404 }));
  if (labels) el.labels = labels;
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el.shadowRoot!.querySelector('wa-callout')!.textContent!.trim();
}

describe('the detail’s words', () => {
  it('say English by default, take the element’s own labels first, then the language registered', async () => {
    expect(await gone()).toBe('This record was not found.');
    expect(await gone(undefined, { notFound: 'Nothing here' })).toBe('Nothing here');
    module.registerEntityDetailLabels('sv', { notFound: 'Posten finns inte.' });
    expect(await gone('sv')).toBe('Posten finns inte.');
    expect(await gone('sv', { notFound: 'Egen text' })).toBe('Egen text');
    expect(await gone('de')).toBe('This record was not found.');
  });
});
