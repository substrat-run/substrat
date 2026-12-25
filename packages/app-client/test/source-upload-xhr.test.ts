// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSourcePut } from '../src/source-upload.js';

class FakeXhr {
  static last: FakeXhr;
  headers: Record<string, string> = {};
  upload: { onprogress?: (e: { loaded: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  status = 0;
  method = '';
  url = '';
  body: unknown;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.onabort?.();
  }
  getResponseHeader(name: string) {
    return name.toLowerCase() === 'etag' ? '"abc"' : null;
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('the default transport', () => {
  it('PUTs the body with the answered headers (not the length), reports progress, and reads the ETag', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const seen: number[] = [];
    const body = new Blob(['abcd']);
    const done = defaultSourcePut({ url: 'https://s.example/p', headers: { 'content-length': '4', 'content-type': 'x/y', 'if-none-match': '*' }, body, signal: new AbortController().signal, onProgress: (n) => seen.push(n) });
    const x = FakeXhr.last;
    x.upload.onprogress?.({ loaded: 2 });
    x.status = 200;
    x.onload?.();
    await expect(done).resolves.toEqual({ status: 200, etag: '"abc"' });
    expect(x).toMatchObject({ method: 'PUT', url: 'https://s.example/p', body, headers: { 'content-type': 'x/y', 'if-none-match': '*' } });
    expect(x.headers).not.toHaveProperty('content-length');
    expect(seen).toEqual([2]);
  });

  it('rejects when the connection drops, and aborts the request when the signal fires', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const dropped = defaultSourcePut({ url: 'u', headers: {}, body: new Blob([]), signal: new AbortController().signal, onProgress: () => undefined });
    FakeXhr.last.onerror?.();
    await expect(dropped).rejects.toBeInstanceOf(TypeError);
    const stop = new AbortController();
    const aborted = defaultSourcePut({ url: 'u', headers: {}, body: new Blob([]), signal: stop.signal, onProgress: () => undefined });
    stop.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
  });
});
