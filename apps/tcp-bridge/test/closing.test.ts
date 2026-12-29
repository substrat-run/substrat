/**
 * Every way a connection can end, with and without a write hanging (a client that stopped reading),
 * against an app that answers the close, never answers, answers late or keeps sending. What is held:
 * the connection counts for as long as the bridge holds it, the bridge ends the connection to the app
 * when the app does not, the client sees the end once it reads again, a clean end still delivers
 * every byte, an end that stops a delivery short looks like a cut, and one app's stuck clients take no
 * more than the node's places. Judged from the client's and the app's side of the sockets, the bridge's
 * descriptors and /health, never from the log.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appWorld, sleep, stick, type Answer, type AppWorld, type ClientConn } from './app-world.js';

/** Whether the machine has an IPv6 loopback: the second source address an eviction needs. */
const ipv6 = await new Promise<boolean>((r) => {
  const s = net.createServer();
  s.once('error', () => r(false));
  s.listen(0, '::1', () => s.close(() => r(true)));
});
// closeMs is the default, longer than every deadline below: when the writer is not released, the bound is what ends the wait,
// and a test that allows less than it notices.
const LIMITS = { stallMs: 700, appCloseMs: 300, closeMs: 3000, drainMs: 400, pingMs: 300_000, idleMs: 600_000 };
/** An abrupt end lets go of the descriptor within about a second. */
const ABRUPT = 1500;
/** An end that first flushes: the flush limit, then the same second. */
const FLUSHED = LIMITS.stallMs + ABRUPT;

async function within(p: Promise<unknown>, ms: number, what: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([p, new Promise((_, j) => (timer = setTimeout(() => j(new Error(`${what}: not within ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Until the bridge holds no descriptor for the connection and counts nothing: and never holds one while
 * /health says it is not there. `others` is how many connections are still meant to be open.
 */
async function nothingHeld(w: AppWorld, x: ClientConn | undefined, others: number, deadline: number): Promise<void> {
  for (const until = Date.now() + deadline; ; await sleep(40)) {
    const [h, held] = await Promise.all([w.health(), w.held()]);
    const here = x ? held.has(x.port) : held.size > others;
    if (here && h.open <= others) throw new Error('held by the bridge but not counted');
    if (!here && h.open <= others && h.buffered === 0) return;
    if (Date.now() > until) throw new Error(`still held after ${deadline} ms: open ${h.open - others}, buffered ${h.buffered}, descriptor ${here}`);
  }
}

/** After the path's own trigger: the connection is let go, and seen so from both sides. */
async function gone(w: AppWorld, x: ClientConn, stuck: boolean, reads = true, deadline = FLUSHED, others = 0): Promise<void> {
  await nothingHeld(w, x, others, deadline);
  await within(x.app.socketClosed, LIMITS.appCloseMs + 1000, 'the connection to the app');
  if (!stuck) return within(x.ended, 2000, 'the client seeing the end');
  if (reads) {
    x.c.resume(); // a client that never reads stays connected on its own side; once it reads it sees the end
    await within(x.ended, 2000, 'the client seeing the end once it reads');
  }
}

/** Sends `n` chunks of 32 KB, to be read late: the bridge queues what the client has not taken. */
function owe(x: ClientConn, n: number): number {
  for (let i = 0; i < n; i++) x.app.data(32768);
  return n * 32768;
}

/** An end that goes straight to the descriptor (abrupt) or first flushes what is queued. */
const TRIGGERS: Record<string, { go: (x: ClientConn) => void; abrupt: boolean }> = {
  'the client half-closes (eof, the app closes)': { abrupt: false, go: (x) => { x.app.closeOnEof = true; x.c.end(); } },
  'the client resets': { abrupt: true, go: (x) => { x.raw.resetAndDestroy(); x.c.destroy(); } },
  'the app closes': { abrupt: false, go: (x) => { x.app.streaming = false; x.app.close(); } },
  'the app is killed': { abrupt: false, go: (x) => x.app.s.resetAndDestroy() },
  'the app sends what is not a frame': { abrupt: true, go: (x) => x.app.text('{bad') },
};

describe.each<[Answer]>([['never'], ['answer']])('the app %s answers the close', (answer) => {
  let w: AppWorld;
  let near: ClientConn;
  beforeAll(async () => {
    w = await appWorld(LIMITS, answer);
    near = await w.connect(); // a healthy connection beside the others
  });
  afterAll(() => w?.stop());

  const entries = Object.entries(TRIGGERS).filter(([name]) => answer === 'never' || /half|closes$|not a frame/.test(name));
  // Each case is a connection or two; the stuck ones wait out the flush limit.
  describe.each([['free', false], ['with a write hanging', true]] as const)('%s', (_label, stuck) => {
    it.each(entries)('and %s: let go on both sides, nothing counted', { timeout: 20_000 }, async (name, { go, abrupt }) => {
      const x = await w.connect();
      if (stuck) await stick(x);
      go(x);
      await gone(w, x, stuck, !name.includes('resets'), abrupt || !stuck ? ABRUPT : FLUSHED, 1);
    });
  });

  if (answer === 'never')
    it('and a client that stops reading is closed at the stall limit', { timeout: 20_000 }, async () => {
      const x = await w.connect();
      await stick(x);
      await gone(w, x, true, true, FLUSHED, 1);
    });

  it('and the healthy connection beside them is undisturbed', async () => {
    const before = near.got();
    near.app.data(100);
    for (const until = Date.now() + 1000; near.got() === before; await sleep(20)) if (Date.now() > until) throw new Error('the neighbour got nothing');
    expect(near.end()).toBe('none');
  });
});

describe('an app that answers late, or keeps sending after the close', () => {
  it.each([['late'], ['flood']] as const)('%s: its connection is ended from the bridge', { timeout: 20_000 }, async (answer) => {
    const w = await appWorld(LIMITS, answer);
    try {
      const x = await w.connect();
      x.c.destroy();
      await within(x.app.socketClosed, LIMITS.appCloseMs + 2000, 'the connection to the app');
      await nothingHeld(w, x, 0, FLUSHED);
    } finally {
      await w.stop();
    }
  });
});

describe('an end that stops a delivery short looks like a cut', () => {
  // The client is stuck, so the queue really holds bytes (more than the sockets' buffers take) when the end comes.
  it.each([
    ['the app closes with 1011', (x: ClientConn) => x.app.close(1011)],
    ['the app closes with 1012', (x: ClientConn) => x.app.close(1012)],
    ['the app is lost', (x: ClientConn) => x.app.s.resetAndDestroy()],
  ] as const)('%s: every byte that was queued, then an end without a TLS close', { timeout: 20_000 }, async (_name, end) => {
    const w = await appWorld({ ...LIMITS, stallMs: 4000 }, 'never');
    try {
      const x = await w.connect();
      await stick(x);
      x.app.streaming = false;
      await sleep(100);
      const owed = x.app.sent;
      end(x);
      await sleep(200);
      x.c.resume();
      await within(x.ended, 3000, 'the end');
      await nothingHeld(w, x, 0, 3000);
      expect([x.got(), x.end()]).toEqual([owed, 'cut']);
    } finally {
      await w.stop();
    }
  });

  it('the app closes with no status code: the same bytes, and a clean end', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, stallMs: 4000 }, 'answer');
    try {
      const x = await w.connect();
      await stick(x);
      x.app.streaming = false;
      await sleep(100);
      const owed = x.app.sent;
      x.app.closeNoCode();
      await sleep(200);
      x.c.resume();
      await within(x.ended, 3000, 'the end');
      expect([x.got(), x.end()]).toEqual([owed, 'clean']);
    } finally {
      await w.stop();
    }
  });

  it('the app closes with 1000: the same bytes, and a clean end', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, stallMs: 4000 }, 'answer');
    try {
      const x = await w.connect();
      x.c.pause();
      const owed = owe(x, 4);
      await sleep(200);
      x.app.close(1000);
      x.c.resume();
      await within(x.ended, 3000, 'the end');
      expect([x.got(), x.end()]).toEqual([owed, 'clean']);
    } finally {
      await w.stop();
    }
  });

  it('a drain that runs out with the app not closed, even for a client owed nothing', { timeout: 20_000 }, async () => {
    const w = await appWorld(LIMITS, 'never');
    try {
      const x = await w.connect();
      await fetch(`http://127.0.0.1:${w.adminPort}/drain`, { method: 'POST' });
      await within(x.ended, LIMITS.drainMs + 2500, 'the end');
      expect(x.end()).toBe('cut');
    } finally {
      await w.stop();
    }
  });

  it('a flush that runs out of its limit', { timeout: 20_000 }, async () => {
    const w = await appWorld(LIMITS, 'answer');
    try {
      const x = await w.connect();
      await stick(x);
      x.app.close(1000);
      await nothingHeld(w, x, 0, FLUSHED);
      x.c.resume();
      await within(x.ended, 3000, 'the end');
      expect(x.end()).toBe('cut');
    } finally {
      await w.stop();
    }
  });

  // The node's buffer budget closes the slowest reader: one that is already flushing is cut at once, not at the flush limit.
  it('an eviction for the buffer budget while a clean end flushes', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, stallMs: 5000, bufferBudget: 150_000 }, 'answer');
    try {
      const first = await w.connect();
      await stick(first);
      first.app.streaming = false;
      first.app.close(1000); // flushing: the client has not read what is queued
      const second = await w.connect();
      // Its bytes take the node over its budget: the slowest, the first, goes. Not awaited with `stick`, which takes longer than the
      // connection's own check: the first has to read in between, so its hanging write goes through and the flush ends by itself.
      second.c.pause();
      second.app.streaming = true;
      second.app.pump();
      for (const until = Date.now() + ABRUPT + 1500; ((await w.health()) as { bufferEvicted?: number }).bufferEvicted! < 1; await sleep(10)) if (Date.now() > until) throw new Error('nothing was evicted');
      first.c.resume();
      await nothingHeld(w, first, 1, ABRUPT + 1500);
      await within(first.ended, 3000, 'the end');
      expect(first.end()).toBe('cut');
      expect(first.got()).toBeLessThan(first.app.sent);
    } finally {
      await w.stop();
    }
  });

  // A second source address is needed: a newcomer whose own source holds as much is refused rather than making room.
  it.skipIf(!ipv6)('an eviction for a newcomer while a clean end flushes: the newcomer is admitted at once, and the old connection is cut within the bound', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, stallMs: 5000, total: 2, preAuthShare: 1 }, 'answer', { signIn: 'required', ipv6: true });
    try {
      const old = [await w.connect(), await w.connect()];
      for (const x of old) {
        await stick(x);
        x.app.close(1000);
      }
      await w.connect('six'); // total full: the oldest of the source holding most goes
      for (const until = Date.now() + ABRUPT + 1500; ; await sleep(40)) {
        const held = await w.held();
        if (old.filter((x) => held.has(x.port)).length < 2) break;
        if (Date.now() > until) throw new Error('the evicted connection is still held');
      }
      expect((await w.health()).open).toBeLessThanOrEqual(2);
    } finally {
      await w.stop();
    }
  });
});

describe('the node as a whole', () => {
  it('drain: a stuck client and a free one are both let go', { timeout: 20_000 }, async () => {
    const w = await appWorld(LIMITS, 'never');
    try {
      const [free, stuck] = [await w.connect(), await w.connect()];
      await stick(stuck);
      await fetch(`http://127.0.0.1:${w.adminPort}/drain`, { method: 'POST' });
      await gone(w, free, false, true, LIMITS.drainMs + FLUSHED);
      await gone(w, stuck, true, true, LIMITS.drainMs + FLUSHED);
    } finally {
      await w.stop();
    }
  });

  it('budget: the slowest reader is closed and its bytes are given back', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, bufferBudget: 65_536 }, 'never');
    try {
      const x = await w.connect();
      await stick(x);
      await gone(w, x, true, true, ABRUPT + 1000);
    } finally {
      await w.stop();
    }
  });

  it('idle: a silent connection is closed at the idle limit', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, idleMs: 600 }, 'never');
    try {
      await gone(w, await w.connect(), false, true, ABRUPT + 600);
    } finally {
      await w.stop();
    }
  });

  // A second source address is needed: a newcomer whose own source holds as much is refused rather than making room.
  it.skipIf(!ipv6)('evicted: a connection not yet signed in makes room, and is let go', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, total: 4, preAuthShare: 0.5 }, 'never', { signIn: 'required', ipv6: true });
    try {
      const first = [await w.connect(), await w.connect()];
      await w.connect('six'); // the share is full: the oldest of the source holding most goes
      await within(Promise.race(first.map((x) => x.ended)), 3000, 'the oldest not signed in being closed');
      const evicted = first.find((x) => x.c.destroyed)!;
      await within(evicted.app.socketClosed, LIMITS.appCloseMs + FLUSHED, 'its connection to the app');
    } finally {
      await w.stop();
    }
  });

  it.skipIf(!ipv6)('evicted with a write hanging: let go within a second of the eviction', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, total: 4, preAuthShare: 0.5 }, 'never', { signIn: 'required', ipv6: true });
    try {
      const first = [await w.connect(), await w.connect()];
      for (const x of first) await stick(x);
      await w.connect('six');
      for (const until = Date.now() + ABRUPT + 1500; ; await sleep(40)) {
        const held = await w.held();
        if (first.some((x) => !held.has(x.port))) break;
        if (Date.now() > until) throw new Error('the evicted connection is still held');
      }
    } finally {
      await w.stop();
    }
  });

  it("one app's stuck clients hold no more than the node's places, and another app gets them within the bound", { timeout: 30_000 }, async () => {
    const total = 3;
    const w = await appWorld({ ...LIMITS, total }, 'never');
    try {
      const a = await Promise.all(Array.from({ length: total }, () => w.connect()));
      await Promise.all(a.map(stick));
      await expect(w.connect(true)).rejects.toThrow('refused'); // full
      const t0 = Date.now();
      for (const x of a) {
        x.app.streaming = false;
        x.app.close();
      }
      let admitted = -1;
      while (admitted < 0 && Date.now() - t0 < FLUSHED + 2000) {
        const c = await w.connect(true).catch(() => null);
        if (c) admitted = Date.now() - t0;
        else await sleep(100);
      }
      expect(admitted).toBeGreaterThanOrEqual(0);
      expect(admitted).toBeLessThan(FLUSHED);
      expect((await w.health()).open).toBeLessThanOrEqual(total);
    } finally {
      await w.stop();
    }
  });
});

describe('a clean end still delivers every byte', () => {
  // On a bad result the bridge's own close line says which side ended it: its reason and the bytes it sent.
  const bridgeClose = (logFile: string) => readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes('"event":"close"')).join('\n');
  it.each([
    ['a client that reads slowly'],
    ['a client that is still sending'],
    ['after the client half-closed'],
    ['a client with much unread data on its way, still sending'],
  ] as const)('%s', { timeout: 20_000 }, async (kind) => {
    const dir = mkdtempSync(join(tmpdir(), 'bridge-end-'));
    const logFile = join(dir, 'bridge.log');
    const w = await appWorld({ ...LIMITS, stallMs: 4000 }, 'answer', { logFile });
    try {
      const x = await w.connect();
      const N = 6;
      const unread = kind.includes('unread');
      if (kind.includes('slowly') || unread) {
        x.c.pause();
        setTimeout(() => x.c.resume(), 1500);
      }
      if (kind.includes('half-closed')) {
        x.c.end('bye');
        await sleep(200);
      }
      for (let i = 0; i < N; i++) x.app.data(32768);
      if (kind.includes('sending')) for (let i = 0; i < 20; i++) x.c.write(Buffer.alloc(3000));
      // Hundreds of kB the client has already written when the app ends: at the close, inbound data is certainly unread.
      if (unread) for (let i = 0; i < 40; i++) x.c.write(Buffer.alloc(16384));
      x.app.close();
      const ended = await within(x.ended, 6000, 'the end').then(() => true, () => false);
      const result = [x.got(), x.end()];
      // A short delivery names which side ended it: the bridge's close line has its reason and the bytes it sent.
      if (!ended || result[0] !== N * 32768 || result[1] !== 'clean') console.error(`ended ${ended}, client saw ${JSON.stringify(result)}; bridge: ${bridgeClose(logFile)}`);
      expect(ended, 'the connection ended').toBe(true);
      expect(result).toEqual([N * 32768, 'clean']);
    } finally {
      await w.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a clean end gives up on a client that never stops sending', () => {
  it('ends at the linger bound, with every byte delivered', { timeout: 20_000 }, async () => {
    const logFile = join(mkdtempSync(join(tmpdir(), 'bridge-bound-')), 'bridge.log');
    const w = await appWorld({ ...LIMITS, lingerMs: 500 }, 'answer', { logFile });
    let writer: ReturnType<typeof setInterval> | undefined;
    try {
      const x = await w.connect();
      writer = setInterval(() => x.c.write(Buffer.alloc(16384)), 10);
      for (let i = 0; i < 6; i++) x.app.data(32768);
      x.app.close();
      await within(x.ended, 5000, 'the end');
      expect([x.got(), x.end()]).toEqual([6 * 32768, 'clean']);
      // The bridge read and discarded until the bound: its close line's `ms` is the connection's whole age, and the `linger-bound` line is what shows the reading ran to its bound.
      let ms = 0;
      for (let i = 0; i < 50 && !ms; i++) {
        ms = Number(/"event":"close".*"ms":(\d+)/.exec(readFileSync(logFile, 'utf8'))?.[1] ?? 0);
        if (!ms) await sleep(100);
      }
      expect(readFileSync(logFile, 'utf8')).toContain('"event":"linger-bound"');
      expect(ms).toBeGreaterThan(400);
      expect(ms).toBeLessThan(500 + 2500);
    } finally {
      clearInterval(writer);
      await w.stop();
    }
  });
});

describe('the flush limit covers the flush, not the reading after it', () => {
  it('a slow complete delivery to a client that keeps sending is clean, not a cut', { timeout: 20_000 }, async () => {
    // The flush takes about 500 ms of the 1500 ms limit; the client sends for 2 s more, so the reading outlasts the limit.
    const w = await appWorld({ ...LIMITS, stallMs: 1500, lingerMs: 4000 }, 'answer');
    let writer: ReturnType<typeof setInterval> | undefined;
    try {
      const x = await w.connect();
      x.c.pause();
      setTimeout(() => x.c.resume(), 500);
      writer = setInterval(() => x.c.write(Buffer.alloc(1024)), 10);
      setTimeout(() => clearInterval(writer), 2000);
      for (let i = 0; i < 6; i++) x.app.data(32768);
      x.app.close();
      await within(x.ended, 8000, 'the end');
      expect([x.got(), x.end()]).toEqual([6 * 32768, 'clean']);
    } finally {
      clearInterval(writer);
      await w.stop();
    }
  });
});
