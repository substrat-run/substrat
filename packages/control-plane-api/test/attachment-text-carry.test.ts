import { describe, expect, it } from 'vitest';
import { scopeId } from '@substrat-run/contracts';
import { ulid, type AttachmentTextCarryPage, type AttachmentTextCarryRow, type LoadMarker } from '@substrat-run/kernel';
import { ControlPlaneError, VerticalClient } from '../src/index.js';
import { beginTextCarry, finishTextCarry, type TextCarryEnds } from '../src/vertical-client.js';

/**
 * #5260: the attachment text of a scope carried onto another script goes with the load, a page at a
 * time, instead of being extracted again. These hold the platform's half: what it asks of each end,
 * and what it does when an end cannot, or stops part way. The stores' half is adapter-cloudflare's
 * `attachment-text-carry.test.ts`.
 */
const s = scopeId.parse(ulid());
const row = (id: string): AttachmentTextCarryRow => ({
  attachmentId: id, status: 'indexed', extractor: 'text', body: id, bodyBytes: 1, truncated: false, detail: null, updatedAt: 'now', sha256: 'a'.repeat(64),
});
const marker = (n: number): LoadMarker => ({ loadStamp: 'st', revision: String(n) });

/** A source serving the pages in order; `fail` makes the call for that page throw. */
function source(pages: AttachmentTextCarryPage[], opts: { fail?: number; predates?: boolean } = {}) {
  const asked: (string | null)[] = [];
  const end: TextCarryEnds['source'] = {
    exportAttachmentTextPage: async (_s, after) => {
      asked.push(after);
      const i = after === null ? 0 : pages.findIndex((p) => p.rows.at(-1)?.attachmentId === after) + 1;
      if (opts.predates) return 'predates';
      if (opts.fail === i) throw new ControlPlaneError(503, 'gone');
      return pages[i]!;
    },
  };
  return { end, asked };
}

/** A destination recording each take, answering a marker that moves with every one. */
function dest(opts: { predates?: boolean; changedAt?: number; unfenced?: boolean } = {}) {
  const takes: { rows: number; first: boolean; last: boolean; expect?: LoadMarker }[] = [];
  const end: TextCarryEnds['dest'] = {
    loadMarker: async () => (opts.unfenced ? 'unfenced' : marker(0)),
    takeAttachmentText: async (_s, rows, o) => {
      takes.push({ rows: rows.length, first: o.first, last: o.last, ...(o.expect ? { expect: o.expect } : {}) });
      if (opts.predates) return 'predates';
      if (opts.changedAt === takes.length - 1) return 'changed';
      return { taken: rows.length, queued: o.last ? 1 : 0, marker: marker(takes.length) };
    },
  };
  return { end, takes };
}

const pages = (): AttachmentTextCarryPage[] => [
  { rows: [row('a1')], next: 'a1' },
  { rows: [row('a2')], next: 'a2' },
  { rows: [row('a3')], next: null },
];

describe('the attachment text a carry brings along (#5260)', () => {
  it('takes every page after the load: the first replaces, the last queues the rest, each fenced on the marker before it', async () => {
    const src = source(pages());
    const first = await beginTextCarry(src.end, s);
    expect(first).toEqual(pages()[0]);
    const d = dest();
    expect(await finishTextCarry({ source: src.end, dest: d.end }, s, first!)).toEqual({ pages: 3, rows: 3, queued: 1 });
    expect(src.asked).toEqual([null, 'a1', 'a2']);
    expect(d.takes).toEqual([
      { rows: 1, first: true, last: false, expect: marker(0) },
      { rows: 1, first: false, last: false, expect: marker(1) },
      { rows: 1, first: false, last: true, expect: marker(2) },
    ]);
  });

  it('a scope with no text still takes once, so every attachment is queued by the last take', async () => {
    const empty = { rows: [], next: null };
    const d = dest({ unfenced: true });
    await finishTextCarry({ source: source([empty]).end, dest: d.end }, s, empty);
    expect(d.takes).toEqual([{ rows: 0, first: true, last: true }]);
  });

  it.each([
    ['predates the route', { predates: true }],
    ['cannot be read now', { fail: 0 }],
  ])('a source that %s carries nothing: the load queues extraction as it always did', async (_n, opts) => {
    expect(await beginTextCarry(source(pages(), opts).end, s)).toBeNull();
    expect(await beginTextCarry({} as TextCarryEnds['source'], s)).toBeNull();
  });

  it('a source lost part way ends the carry with what it brought, and the rest is queued', async () => {
    const src = source(pages(), { fail: 1 });
    const d = dest();
    const out = await finishTextCarry({ source: src.end, dest: d.end }, s, pages()[0]!);
    expect(out).toEqual({ pages: 1, rows: 1, queued: 1 });
    expect(d.takes).toEqual([
      { rows: 1, first: true, last: false, expect: marker(0) },
      { rows: 0, first: false, last: true, expect: marker(1) },
    ]);
  });

  it('a destination built before the take already queued its own, and nothing is left to do', async () => {
    const d = dest({ predates: true });
    expect(await finishTextCarry({ source: source(pages()).end, dest: d.end }, s, pages()[0]!)).toBe('predates');
    expect(d.takes).toHaveLength(1);
  });

  it('a store loaded or written since its marker refuses the carry (409) rather than binding over it', async () => {
    const d = dest({ changedAt: 1 });
    const out = await finishTextCarry({ source: source(pages()).end, dest: d.end }, s, pages()[0]!).catch((e: unknown) => e);
    expect(out).toBeInstanceOf(ControlPlaneError);
    expect((out as ControlPlaneError).status).toBe(409);
  });
});

describe('the client calls (#5260)', () => {
  const client = (answer: (url: string, init?: RequestInit) => Response, calls: { url: string; body?: unknown }[] = []) =>
    new VerticalClient({
      platformSecret: 'secret',
      fetch: async (url, init) => {
        calls.push({ url: String(url), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        return answer(String(url), init);
      },
    });

  it('reads a page after an attachment id, and says predates for a deployment without the route', async () => {
    const calls: { url: string }[] = [];
    const page = { rows: [row('a1')], next: null };
    expect(await client(() => Response.json(page), calls).exportAttachmentTextPage(s, 'a0')).toEqual(page);
    const url = new URL(calls[0]!.url);
    expect([url.pathname, url.searchParams.get('scopeId'), url.searchParams.get('after')]).toEqual(['/internal/attachment-text', s, 'a0']);
    expect(await client(() => Response.json({ error: 'redeploy it' }, { status: 501 })).exportAttachmentTextPage(s, null)).toBe('predates');
    await expect(client(() => Response.json({ rows: 'x' })).exportAttachmentTextPage(s, null)).rejects.toMatchObject({ status: 502 });
  });

  it('takes a page with its fence, and reads the three answers', async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const taken = { taken: 1, queued: 2, marker: marker(5) };
    expect(await client(() => Response.json(taken), calls).takeAttachmentText(s, [row('a1')], { first: true, last: false, expect: marker(4) })).toEqual(taken);
    expect(calls[0]!.body).toMatchObject({ scopeId: s, first: true, last: false, expect: marker(4), rows: [{ attachmentId: 'a1' }] });
    expect(await client(() => Response.json({ refused: 'changed' })).takeAttachmentText(s, [], { first: true, last: true })).toBe('changed');
    expect(await client(() => Response.json({}, { status: 501 })).takeAttachmentText(s, [], { first: true, last: true })).toBe('predates');
  });

  it('asks the load to leave extraction to the carry only when it carries', async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const c = client(() => Response.json({ tables: 1 }), calls);
    await c.restoreScope(ulid() as never, s, [], { sourceScopeId: s, exact: true, carriesAttachmentText: true });
    await c.restoreScope(ulid() as never, s, [], { sourceScopeId: s, exact: true });
    expect(calls.map((x) => (x.body as { carriesAttachmentText?: boolean }).carriesAttachmentText)).toEqual([true, undefined]);
  });
});
