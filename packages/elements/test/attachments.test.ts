// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AttachmentItem, AttachmentSource } from '../src/attachments-model.js';
import type { SubAttachments } from '../src/attachments.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const item = (id: string, filename: string, contentType: string): AttachmentItem => ({ id, filename, contentType, size: 2048 });

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/attachments.js');
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
});

async function shown(items: AttachmentItem[], props: Partial<SubAttachments> = {}, source: Partial<AttachmentSource> = {}): Promise<SubAttachments> {
  const el = document.createElement('sub-attachments') as SubAttachments;
  Object.assign(el, { source: { list: async () => items, mintUpload: async () => ({ url: 'https://x.example/sbup_SECRET' }), ...source }, ...props });
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el;
}

describe('what is drawn for each file', () => {
  const items = [
    item('1', '<b>pic</b>.png', 'image/png'),
    item('2', 'song.mp3', 'audio/mpeg'),
    item('3', 'clip.mp4', 'video/mp4'),
    item('4', 'logo.svg', 'image/svg+xml'),
    item('5', 'page.html', 'text/html'),
    item('6', 'x.png', ''),
    item('7', 'y.png', 'image/png; charset=x'),
  ];

  it('previews only the listed types, with lazy sized images and players that load nothing', async () => {
    const el = await shown(items);
    const root = el.shadowRoot!;
    expect([...root.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/api/attachments/1']);
    const img = root.querySelector('img')!;
    expect([img.getAttribute('loading'), img.getAttribute('width'), img.getAttribute('height')]).toEqual(['lazy', '56', '56']);
    expect(root.querySelector('audio')!.getAttribute('preload')).toBe('none');
    expect(root.querySelector('video')!.getAttribute('preload')).toBe('none');
    expect(root.querySelectorAll('img, audio, video, iframe, object, embed')).toHaveLength(3);
    expect(root.querySelectorAll('a[download]')).toHaveLength(7);
  });

  it('draws a file name as text, never as markup', async () => {
    const el = await shown(items);
    const link = el.shadowRoot!.querySelector('a')!;
    expect(link.textContent).toBe('<b>pic</b>.png');
    expect(el.shadowRoot!.querySelector('b')).toBeNull();
  });

  it('draws no link for an address the rule refuses', async () => {
    const el = await shown([item('1', 'a.pdf', 'application/pdf')], {}, { openUrl: () => 'javascript:alert(1)' });
    expect(el.shadowRoot!.querySelector('a')).toBeNull();
    expect(el.shadowRoot!.textContent).toContain('a.pdf');
  });
});

describe('what a person is offered', () => {
  it('hides the upload and remove controls until told, and says nothing is there when empty', async () => {
    const el = await shown([]);
    expect(el.shadowRoot!.querySelector('input[type=file]')).toBeNull();
    expect(el.shadowRoot!.textContent).toContain('No files');
    const withFile = await shown([item('1', 'a.pdf', 'application/pdf')]);
    expect(withFile.shadowRoot!.textContent).not.toContain('Remove');
    withFile.canWrite = true;
    withFile.canRemove = true;
    await withFile.updateComplete;
    expect(withFile.shadowRoot!.querySelector('input[type=file]')).not.toBeNull();
    expect(withFile.shadowRoot!.textContent).toContain('Remove');
  });

  it('tells a 403 wall from a failed read', async () => {
    const wall = await shown([], {}, { list: () => Promise.reject(Object.assign(new Error('x'), { status: 403 })) });
    expect(wall.shadowRoot!.querySelector('wa-callout')!.getAttribute('variant')).toBe('warning');
    const broken = await shown([], {}, { list: () => Promise.reject(Object.assign(new Error('x'), { status: 500 })) });
    expect(broken.shadowRoot!.querySelector('wa-callout')!.getAttribute('variant')).toBe('danger');
  });

  it('asks twice before a remove, and the event carries only the id', async () => {
    let listed = [item('1', 'a.pdf', 'application/pdf')];
    const el = await shown(listed, { canRemove: true }, { list: async () => listed, remove: async () => void (listed = []) });
    const seen: unknown[] = [];
    el.addEventListener('sub-attachment-removed', (e) => seen.push((e as CustomEvent).detail));
    el.shadowRoot!.querySelector<HTMLElement>('wa-button')!.click();
    await el.updateComplete;
    expect(seen).toEqual([]);
    expect(el.shadowRoot!.querySelector('[role=alert]')).not.toBeNull();
    el.shadowRoot!.querySelector<HTMLElement>('wa-button[variant=danger]')!.click();
    await flush();
    expect(seen).toEqual([{ id: '1' }]);
  });
});

describe('an upload through the element', () => {
  it('puts the whole file to the minted link without credentials, says it with the event, and leaks no link', async () => {
    let listed: AttachmentItem[] = [];
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      listed = [item('9', 'a.pdf', 'application/pdf')];
      return new Response('{}', { status: 201 });
    });
    const el = await shown([], { canWrite: true }, { list: async () => listed });
    const events: unknown[] = [];
    el.addEventListener('sub-attachment-uploaded', (e) => events.push((e as CustomEvent).detail));
    const input = el.shadowRoot!.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'a.pdf', { type: 'application/pdf' })] });
    input.dispatchEvent(new Event('change'));
    await flush();
    await flush();
    await el.updateComplete;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('sbup_SECRET');
    expect(calls[0]!.url).toContain('filename=a.pdf');
    expect(calls[0]!.init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(events).toEqual([{ name: 'a.pdf', source: el.source }]);
    expect(el.shadowRoot!.innerHTML).not.toContain('sbup_');
    expect(el.shadowRoot!.textContent).toContain('a.pdf');
  });
});

describe('a file added before the element is bound to another record', () => {
  it('still reaches the app, naming the source it was added under, and the new record shows none of it', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 413 }));
    const first: AttachmentSource = { list: async () => [], mintUpload: async () => ({ url: 'https://x.example/sbup_SECRET' }) };
    const el = await shown([], { canWrite: true });
    el.source = first;
    await flush();
    const events: Array<{ name: string; reason: string; source: unknown }> = [];
    el.addEventListener('sub-attachment-failed', (e) => events.push((e as CustomEvent).detail));
    const input = el.shadowRoot!.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'lost.pdf', { type: 'application/pdf' })] });
    input.dispatchEvent(new Event('change'));
    el.source = { list: async () => [], mintUpload: async () => ({ url: '' }) };
    await flush();
    await flush();
    await el.updateComplete;
    expect(events).toEqual([{ name: 'lost.pdf', reason: 'too-large', source: first }]);
    expect(el.shadowRoot!.textContent).not.toContain('lost.pdf');
    expect(JSON.stringify(events.map((e) => e.name))).not.toContain('sbup_');
  });
});

describe('before the list is read', () => {
  it('takes no file while the list is loading, forbidden or failed', async () => {
    const mints: string[] = [];
    const el = await shown([], { canWrite: true }, { list: () => Promise.reject(Object.assign(new Error('x'), { status: 403 })), mintUpload: async (f) => (mints.push(f.name), { url: '' }) });
    const drop = new Event('drop', { cancelable: true }) as Event & { dataTransfer?: unknown };
    drop.dataTransfer = { files: [new File(['x'], 'a.pdf')], types: ['Files'] };
    el.shadowRoot!.querySelector('section')!.dispatchEvent(drop);
    await flush();
    expect(mints).toEqual([]);
  });
});
