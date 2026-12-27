// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry, ActivitySource } from '../src/activity-model.js';
import type { SubActivity } from '../src/activity.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const entry = (id: string, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({ id, type: 'contract.signed', occurredAt: '2026-12-01T10:00:00.000Z', ...extra });

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/activity.js');
});

afterEach(() => document.body.replaceChildren());

async function shown(source: Partial<ActivitySource>, props: Partial<SubActivity> = {}): Promise<SubActivity> {
  const el = document.createElement('sub-activity') as SubActivity;
  Object.assign(el, { source: { load: async () => ({ entries: [], nextCursor: null }), ...source }, ...props });
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el;
}

describe('what is drawn', () => {
  const entries = [
    entry('1', { actor: 'principal-ulid-1' }),
    entry('2', { actor: 'principal-ulid-2', type: 'contract.mystery' }),
    entry('3', { actor: { system: 'sweeper' }, type: 'contract.signed' }),
    entry('4', { erased: true }),
  ];

  it('names only through resolveActor, labels a type through the app, and never shows a raw type or an id', async () => {
    const el = await shown(
      { load: async () => ({ entries, nextCursor: null }), resolveActor: (a) => (a === 'principal-ulid-1' ? 'Ada' : undefined) },
      { types: { 'contract.signed': 'signed the contract' } },
    );
    const text = el.shadowRoot!.querySelector('ol')!.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('Ada signed the contract');
    expect(text).toContain('Someone made a change');
    expect(text).toContain('Someone signed the contract');
    expect(text).toContain('This entry was erased.');
    const html = el.shadowRoot!.innerHTML;
    expect(html).not.toMatch(/principal-ulid|sweeper|contract\.mystery/);
    expect(el.shadowRoot!.querySelector('[title]')).toBeNull();
  });

  it('draws a name as text, never as markup', async () => {
    const el = await shown({ load: async () => ({ entries: [entry('1', { actor: 'p' })], nextCursor: null }), resolveActor: () => '<img src=x onerror=alert(1)>' });
    expect(el.shadowRoot!.querySelector('img')).toBeNull();
    expect(el.shadowRoot!.querySelector('strong')!.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('says nothing yet, a 403 wall and a failed read, each its own way', async () => {
    expect((await shown({})).shadowRoot!.textContent).toContain('Nothing has happened yet.');
    const wall = await shown({ load: () => Promise.reject(Object.assign(new Error('x'), { status: 403 })) });
    expect(wall.shadowRoot!.querySelector('wa-callout')!.getAttribute('variant')).toBe('warning');
    const broken = await shown({ load: () => Promise.reject(new Error('x')) });
    expect(broken.shadowRoot!.querySelector('wa-callout')!.getAttribute('variant')).toBe('danger');
  });

  it('shows earlier entries on request', async () => {
    const el = await shown({ load: async ({ cursor }) => (cursor ? { entries: [entry('2')], nextCursor: null } : { entries: [entry('1')], nextCursor: 'c' }) });
    el.shadowRoot!.querySelector<HTMLElement>('footer wa-button')!.click();
    await flush();
    await el.updateComplete;
    expect(el.shadowRoot!.querySelectorAll('li')).toHaveLength(2);
    expect(el.shadowRoot!.querySelector('footer')).toBeNull();
  });
});
