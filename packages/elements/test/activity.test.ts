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
  const entries: ActivityEntry[] = [
    entry('1', { who: 'Ada' }),
    entry('2', { type: 'contract.mystery' }),
    { ...entry('3', { who: 'Bo' }), actor: 'principal-ulid-3' } as ActivityEntry,
    entry('4', { erased: true }),
  ];

  it('draws the words it is given, labels a type through the app, and never shows a raw type or an actor', async () => {
    const el = await shown({ load: async () => ({ entries, nextCursor: null }) }, { types: { 'contract.signed': 'signed the contract' } });
    const text = el.shadowRoot!.querySelector('ol')!.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('Ada signed the contract');
    expect(text).toContain('Someone made a change');
    expect(text).toContain('Bo signed the contract');
    expect(text).toContain('This entry was erased.');
    expect(el.shadowRoot!.innerHTML).not.toMatch(/principal-ulid|contract\.mystery/);
    expect(el.shadowRoot!.querySelector('[title]')).toBeNull();
  });

  it('draws a name as text, never as markup', async () => {
    const el = await shown({ load: async () => ({ entries: [entry('1', { who: '<img src=x onerror=alert(1)>' })], nextCursor: null }) });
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

describe('the comment box', () => {
  const box = (el: SubActivity) => el.shadowRoot!.querySelector('textarea');
  const send = async (el: SubActivity, text: string) => {
    box(el)!.value = text;
    box(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    await el.updateComplete;
  };

  it('is drawn only when the source can save one, and draws what is written as text', async () => {
    expect(box(await shown({}))).toBeNull();
    const el = await shown({ comment: async (text) => entry('9', { who: 'Ada', comment: text }) });
    await send(el, '<img src=x onerror=alert(1)>');
    expect(el.shadowRoot!.querySelector('img')).toBeNull();
    expect(el.shadowRoot!.querySelector('li .body')!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(box(el)!.value).toBe('');
    expect(el.shadowRoot!.querySelector('.composer [role=status]')!.textContent).toBe('Comment added.');
  });

  it('keeps the text of a comment that was not saved, and says so', async () => {
    const el = await shown({ comment: () => Promise.reject(new Error('x')) });
    await send(el, 'Keep me');
    expect(box(el)!.value).toBe('Keep me');
    expect(el.shadowRoot!.querySelector('.composer wa-callout')!.textContent).toContain('Could not add the comment.');
  });

  it('starts empty for another record, and leaves its box alone when the earlier save lands', async () => {
    let save!: (e: ActivityEntry) => void;
    const el = await shown({ comment: () => new Promise((resolve) => (save = resolve)) });
    await send(el, 'For the first record');
    el.source = { load: async () => ({ entries: [], nextCursor: null }), comment: async () => entry('2') };
    await el.updateComplete;
    await flush();
    await el.updateComplete;
    expect(box(el)!.value).toBe('');
    box(el)!.value = 'For the second';
    save(entry('1', { comment: 'For the first record' }));
    await flush();
    await el.updateComplete;
    expect(box(el)!.value).toBe('For the second');
    expect(el.shadowRoot!.querySelector('li')).toBeNull();
  });
});
