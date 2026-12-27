// @vitest-environment jsdom
/** The words, replaceable and layered on the registry. Its own file: a registered translation is page-wide. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubAttachments } from '../src/attachments.js';

let module: typeof import('../src/attachments.js');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  module = await import('../src/attachments.js');
});

afterEach(() => document.body.replaceChildren());

async function empty(lang?: string, labels?: SubAttachments['labels']): Promise<string> {
  const el = document.createElement('sub-attachments') as SubAttachments;
  if (lang) el.setAttribute('lang', lang);
  if (labels) el.labels = labels;
  el.source = { list: async () => [], mintUpload: async () => ({ url: '' }) };
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el.shadowRoot!.querySelector('p')!.textContent!.trim();
}

describe('the words', () => {
  it('say English by default, take the element’s own labels first, then the language registered', async () => {
    const english = module.ATTACHMENTS_LABELS.empty;
    expect(await empty()).toBe(english);
    expect(await empty(undefined, { empty: 'Nothing here' })).toBe('Nothing here');
    module.registerAttachmentsLabels('sv', { empty: 'Inga filer.' });
    expect(await empty('sv')).toBe('Inga filer.');
    expect(await empty('sv', { empty: 'Egen text' })).toBe('Egen text');
    expect(await empty('de')).toBe(english);
  });
});
