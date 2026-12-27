import { describe, expect, it } from 'vitest';
import { AttachmentsModel, formatBytes, openAddress, previewOf, type AttachmentItem, type AttachmentSource, type AttachmentsDeps, type AttachmentsState } from '../src/attachments-model.js';

const item = (id: string, contentType = 'application/pdf'): AttachmentItem => ({ id, filename: `${id}.bin`, contentType, size: 10 });
const file = (name: string, size = 5): File => new File(['x'.repeat(size)], name, { type: 'application/pdf' });

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

const SECRET = 'https://app.example/api/attachment-uploads/c/1/sbup_SECRET';

function rig(options: { list?: () => Promise<AttachmentItem[]>; statuses?: Array<number | 'network'>; mint?: AttachmentSource['mintUpload'] } = {}) {
  let listed: AttachmentItem[] = [];
  const minted: string[] = [];
  const puts: Array<{ url: string; key: string }> = [];
  const seen: AttachmentsState[] = [];
  const statuses = [...(options.statuses ?? [])];
  const source: AttachmentSource = {
    list: options.list ?? (async () => listed),
    mintUpload: options.mint ?? (async (f) => (minted.push(f.name), { url: `${SECRET}${minted.length}` })),
    remove: async (id) => void (listed = listed.filter((i) => i.id !== id)),
  };
  let n = 0;
  const deps: AttachmentsDeps = {
    put: async (url, _file, key) => {
      puts.push({ url, key });
      const next = statuses.shift() ?? 201;
      if (next === 'network') throw new TypeError('Failed to fetch');
      if (next === 201) listed = [...listed, item(`f${puts.length}`)];
      return { status: next };
    },
    newKey: () => `key-${++n}`,
  };
  const model = new AttachmentsModel(source, deps, (s) => seen.push(s));
  return { model, minted, puts, seen, setListed: (items: AttachmentItem[]) => (listed = items) };
}

const settle = async (model: AttachmentsModel) => {
  for (let i = 0; i < 20 && model.state.uploads.some((u) => u.state === 'queued' || u.state === 'uploading'); i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('which files are previewed', () => {
  it('only a type exactly on the fixed list, never an unknown, empty, parameterised or active one', () => {
    expect(['image/png', 'image/webp', 'audio/mpeg', 'video/mp4'].map(previewOf)).toEqual(['image', 'image', 'audio', 'video']);
    expect(['', 'image/svg+xml', 'text/html', 'application/pdf', 'image/png; charset=binary', 'IMAGE/PNG', ' image/png', 'image/x-unknown', '__proto__', 'constructor'].map(previewOf)).toEqual(Array(10).fill(null));
  });

  it('draws an address only through the one rule', () => {
    const source: AttachmentSource = { list: async () => [], mintUpload: async () => ({ url: '' }), openUrl: (id) => (id === 'bad' ? 'javascript:alert(1)' : `/f/${id}`) };
    expect([openAddress(source, '/api/attachments', 'a'), openAddress(source, '/api/attachments', 'bad')]).toEqual(['/f/a', undefined]);
    expect(openAddress({ list: async () => [], mintUpload: async () => ({ url: '' }) }, '/api/attachments/', 'a b')).toBe('/api/attachments/a%20b');
  });

  it('says a size in the locale’s words', () => {
    expect([formatBytes(482, 'en'), formatBytes(1500, 'en'), formatBytes(5 * 1024 ** 2, 'en')]).toEqual(['482 byte', '1.5 kB', '5 MB']);
  });
});

describe('the list', () => {
  it('shows files, or tells a 403 wall from a failed read', async () => {
    const ok = rig();
    ok.setListed([item('a')]);
    await ok.model.load();
    expect(ok.model.state).toMatchObject({ phase: 'ready', items: [{ id: 'a' }] });
    const wall = rig({ list: () => Promise.reject(new Refusal(403)) });
    await wall.model.load();
    expect(wall.model.state.phase).toBe('forbidden');
    const broken = rig({ list: () => Promise.reject(new Refusal(500)) });
    await broken.model.load();
    expect(broken.model.state.phase).toBe('error');
  });

  it('never lets an older answer overwrite a newer one', async () => {
    const answers: Array<(items: AttachmentItem[]) => void> = [];
    const { model } = rig({ list: () => new Promise((resolve) => answers.push(resolve)) });
    const first = model.load();
    const second = model.load();
    answers[1]!([item('new')]);
    await second;
    answers[0]!([item('old')]);
    await first;
    expect(model.state.items.map((i) => i.id)).toEqual(['new']);
  });

  it('keeps the list on screen when a re-read fails', async () => {
    let fail = false;
    const { model, setListed } = rig({ list: async () => (fail ? Promise.reject(new Refusal(500)) : [item('a')]) });
    setListed([]);
    await model.load();
    fail = true;
    await model.load();
    expect(model.state).toMatchObject({ phase: 'ready', items: [{ id: 'a' }], problem: { kind: 'failed' } });
  });
});

describe('an upload', () => {
  it('mints right before each file, sends it whole, reads the list again and forgets the line', async () => {
    const { model, minted, puts } = rig();
    await model.load();
    model.add([file('a.pdf'), file('b.pdf')]);
    await settle(model);
    expect(minted).toEqual(['a.pdf', 'b.pdf']);
    expect(puts.map((p) => p.url)).toEqual([`${SECRET}1`, `${SECRET}2`]);
    expect(new Set(puts.map((p) => p.key)).size).toBe(2);
    expect(model.state.items.map((i) => i.id)).toEqual(['f1', 'f2']);
    expect(model.state.uploads).toEqual([]);
  });

  it.each([
    [413, 'too-large'],
    [415, 'type'],
    [403, 'forbidden'],
    [500, 'failed'],
  ] as const)('says a %s as %s, and one file’s failure does not stop the next', async (status, reason) => {
    const { model } = rig({ statuses: [status, 201] });
    await model.load();
    model.add([file('a.pdf'), file('b.pdf')]);
    await settle(model);
    expect(model.state.uploads).toMatchObject([{ name: 'a.pdf', state: 'failed', reason }]);
    expect(model.state.items.map((i) => i.id)).toEqual(['f2']);
  });

  it('mints once more on a 410, and a second 410 is a failure', async () => {
    const once = rig({ statuses: [410, 201] });
    await once.model.load();
    once.model.add([file('a.pdf')]);
    await settle(once.model);
    expect(once.minted).toHaveLength(2);
    expect(once.model.state.uploads).toEqual([]);
    const twice = rig({ statuses: [410, 410] });
    await twice.model.load();
    twice.model.add([file('a.pdf')]);
    await settle(twice.model);
    expect(twice.minted).toHaveLength(2);
    expect(twice.model.state.uploads).toMatchObject([{ state: 'failed', reason: 'expired' }]);
  });

  it('says a lost network, and a retry sends to the same link with the same key', async () => {
    const { model, minted, puts } = rig({ statuses: ['network', 201] });
    await model.load();
    model.add([file('a.pdf')]);
    await settle(model);
    expect(model.state.uploads).toMatchObject([{ state: 'failed', reason: 'network' }]);
    model.retry(model.state.uploads[0]!.key);
    await settle(model);
    expect(minted).toHaveLength(1);
    expect(puts[1]).toEqual(puts[0]);
    expect(model.state.uploads).toEqual([]);
  });

  it('says a refused mint: 403 as may-not, a lost network as network', async () => {
    const forbidden = rig({ mint: () => Promise.reject(new Refusal(403)) });
    forbidden.model.add([file('a.pdf')]);
    await settle(forbidden.model);
    expect(forbidden.model.state.uploads[0]!.reason).toBe('forbidden');
    const offline = rig({ mint: () => Promise.reject(new TypeError('Failed to fetch')) });
    offline.model.add([file('a.pdf')]);
    await settle(offline.model);
    expect(offline.model.state.uploads[0]!.reason).toBe('network');
  });

  it('refuses a file over the courtesy cap without minting', async () => {
    const { model, minted } = rig();
    model.add([file('big.pdf', 50)], { maxBytes: 10 });
    expect(model.state.uploads[0]).toMatchObject({ state: 'failed', reason: 'too-large' });
    expect(minted).toEqual([]);
  });

  it('never has the link anywhere a person, an event or a log could see it', async () => {
    const { model, seen } = rig({ statuses: ['network', 410, 410, 413] });
    await model.load();
    model.add([file('a.pdf')]);
    await settle(model);
    model.retry(model.state.uploads[0]!.key);
    await settle(model);
    expect(JSON.stringify(seen)).not.toContain('sbup_');
    expect(JSON.stringify(model.state)).not.toContain('SECRET');
  });

  it('takes a queued file out of the line, and a finished line away', async () => {
    const { model } = rig();
    model.add([file('a.pdf'), file('b.pdf')]);
    const b = model.state.uploads[1]!.key;
    model.dismiss(b);
    await settle(model);
    expect(model.state.items.map((i) => i.id)).toEqual(['f1']);
  });
});

describe('a remove', () => {
  it('removes, then reads again', async () => {
    const { model, setListed } = rig();
    setListed([item('a'), item('b')]);
    await model.load();
    expect(await model.remove('a')).toBe(true);
    expect(model.state.items.map((i) => i.id)).toEqual(['b']);
  });

  it('says a 403 is about this file, and reads again before telling a person it went stale', async () => {
    const refused = new AttachmentsModel({ list: async () => [item('a')], mintUpload: async () => ({ url: '' }), remove: () => Promise.reject(new Refusal(403)) }, { put: async () => ({ status: 201 }), newKey: () => 'k' }, () => undefined);
    await refused.load();
    expect(await refused.remove('a')).toBe(false);
    expect(refused.state).toMatchObject({ phase: 'ready', problem: { kind: 'refused' } });
    let reads = 0;
    const stale = new AttachmentsModel({ list: async () => (++reads, [item('a')]), mintUpload: async () => ({ url: '' }), remove: () => Promise.reject(new Refusal(404)) }, { put: async () => ({ status: 201 }), newKey: () => 'k' }, () => undefined);
    await stale.load();
    await stale.remove('a');
    expect(reads).toBe(2);
    expect(stale.state.problem).toEqual({ kind: 'stale' });
  });
});

describe('a retry after a lost reply', () => {
  const lost = (extra: Partial<AttachmentItem> = {}) => {
    const r = rig({ statuses: ['network', 201] });
    return { ...r, storeIt: () => r.setListed([{ id: 's1', filename: 'a.pdf', contentType: 'application/pdf', size: 5, ...extra }]) };
  };

  it('does not send again when the list already holds the file', async () => {
    const { model, puts, storeIt } = lost();
    await model.load();
    model.add([file('a.pdf')]);
    await settle(model);
    expect(model.state.uploads[0]).toMatchObject({ state: 'failed', reason: 'network' });
    storeIt();
    model.retry(model.state.uploads[0]!.key);
    await settle(model);
    expect(puts).toHaveLength(1);
    expect(model.state.uploads).toEqual([]);
    expect(model.state.items.map((i) => i.id)).toEqual(['s1']);
  });

  it('sends again when the list holds nothing like it, or cannot be read', async () => {
    const other = lost({ size: 99 });
    await other.model.load();
    other.model.add([file('a.pdf')]);
    await settle(other.model);
    other.storeIt();
    other.model.retry(other.model.state.uploads[0]!.key);
    await settle(other.model);
    expect(other.puts).toHaveLength(2);
    let fail = false;
    const r = rig({ statuses: ['network', 201], list: async () => (fail ? Promise.reject(new Refusal(500)) : []) });
    await r.model.load();
    r.model.add([file('a.pdf')]);
    await settle(r.model);
    fail = true;
    r.model.retry(r.model.state.uploads[0]!.key);
    await settle(r.model);
    expect(r.puts).toHaveLength(2);
  });

  it('tells the owner how each file ended, with no link', async () => {
    const seen: unknown[] = [];
    const m = new AttachmentsModel({ list: async () => [], mintUpload: async () => ({ url: SECRET }) }, { put: async () => ({ status: 413 }), newKey: () => 'k' }, () => undefined, { outcome: (o) => seen.push(o) });
    await m.load();
    m.add([file('a.pdf'), file('big.pdf', 50)], { maxBytes: 10 });
    await settle(m);
    expect(seen).toEqual([{ kind: 'failed', name: 'big.pdf', reason: 'too-large' }, { kind: 'failed', name: 'a.pdf', reason: 'too-large' }]);
    expect(JSON.stringify(seen)).not.toContain('SECRET');
  });
});
