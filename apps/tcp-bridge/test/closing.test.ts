/**
 * Every way a connection can end, with and without a write hanging (a client that stopped reading),
 * against an app that answers the close, never answers, answers late or keeps sending. What is held:
 * the connection counts for as long as the bridge holds it, the bridge ends the connection to the app
 * when the app does not, the client sees the end once it reads again, a clean end still delivers
 * every byte, and one app's stuck clients take no more than the node's places. Judged from the
 * client's and the app's side of the sockets and from /health, never from the log.
 */
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appWorld, sleep, stick, type Answer, type AppWorld, type ClientConn } from './app-world.js';

/** Whether the machine has an IPv6 loopback: the second source address the eviction needs. */
const ipv6 = await new Promise<boolean>((r) => {
  const s = net.createServer();
  s.once('error', () => r(false));
  s.listen(0, '::1', () => s.close(() => r(true)));
});
const LIMITS = { stallMs: 700, appCloseMs: 300, closeMs: 500, drainMs: 400, pingMs: 300_000, idleMs: 600_000 };
/** The longest a stuck connection may take to be let go: the flush limit, the close wait, and slack. */
const BOUND = LIMITS.stallMs + LIMITS.closeMs + 2000;

async function within(p: Promise<unknown>, ms: number, what: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([p, new Promise((_, j) => (timer = setTimeout(() => j(new Error(`${what}: not within ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Until the bridge holds no descriptor for the connection and counts nothing: and never holds one while
 * /health says it is not there. `others` is how many connections are still meant to be open.
 */
async function nothingHeld(w: AppWorld, x?: ClientConn, others = 0): Promise<void> {
  for (const until = Date.now() + BOUND; ; await sleep(40)) {
    const [h, held] = await Promise.all([w.health(), w.held()]);
    const here = x ? held.has(x.port) : held.size > others;
    if (here && h.open <= others) throw new Error('held by the bridge but not counted');
    if (!here && h.open <= others && h.buffered === 0) return;
    if (Date.now() > until) throw new Error(`still held: open ${h.open - others}, buffered ${h.buffered}, descriptor ${here}`);
  }
}

/** After the path's own trigger: the connection is let go, and seen so from both sides. */
async function gone(w: AppWorld, x: ClientConn, stuck: boolean, reads = true): Promise<void> {
  await nothingHeld(w, x);
  await within(x.app.socketClosed, LIMITS.appCloseMs + 1000, 'the connection to the app');
  if (!stuck) return within(x.ended, 2000, 'the client seeing the end');
  if (reads) {
    x.c.resume(); // a client that never reads stays connected on its own side; once it reads it sees the end
    await within(x.ended, 2000, 'the client seeing the end once it reads');
  }
}

type Trigger = (w: AppWorld, x: ClientConn) => void | Promise<void>;
const TRIGGERS: Record<string, Trigger> = {
  'the client half-closes (eof, the app closes)': (_w, x) => {
    x.app.closeOnEof = true;
    x.c.end();
  },
  'the client resets': (_w, x) => {
    (x.c as unknown as { _handle?: { reset?: (cb: () => void) => void } })._handle?.reset?.(() => {});
    x.c.destroy();
  },
  'the app closes': (_w, x) => {
    x.app.streaming = false;
    x.app.close();
  },
  'the app is killed': (_w, x) => {
    x.app.s.resetAndDestroy();
  },
  'the app sends what is not a frame': (_w, x) => x.app.text('{bad'),
};

describe.each<[Answer]>([['never'], ['answer']])('the app %s answers the close', (answer) => {
  let w: AppWorld;
  beforeAll(async () => {
    w = await appWorld(LIMITS, answer);
  });
  afterAll(() => w?.stop());

  const entries = Object.entries(TRIGGERS).filter(([name]) => answer === 'never' || /half|closes$|not a frame/.test(name));
  // Each case is a connection or two; the stuck ones wait out the flush limit.
  describe.each([['free', false], ['with a write hanging', true]] as const)('%s', (_label, stuck) => {
    it.each(entries)('and %s: let go on both sides, nothing counted', { timeout: 20_000 }, async (name, trigger) => {
      const x = await w.connect();
      if (stuck) await stick(x);
      await trigger(w, x);
      await gone(w, x, stuck, !name.includes('resets'));
    });
  });

  if (answer === 'never')
    it('and a client that stops reading is closed at the stall limit', { timeout: 20_000 }, async () => {
      const x = await w.connect();
      await stick(x);
      await gone(w, x, true);
    });
});

describe('an app that answers late, or keeps sending after the close', () => {
  it.each([['late'], ['flood']] as const)('%s: its connection is ended from the bridge', { timeout: 20_000 }, async (answer) => {
    const w = await appWorld(LIMITS, answer);
    try {
      const x = await w.connect();
      x.c.destroy();
      await within(x.app.socketClosed, LIMITS.appCloseMs + 2000, 'the connection to the app');
      await nothingHeld(w, x);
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
      await gone(w, free, false);
      await gone(w, stuck, true);
    } finally {
      await w.stop();
    }
  });

  it('budget: the slowest reader is closed and its bytes are given back', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, bufferBudget: 65_536 }, 'never');
    try {
      const x = await w.connect();
      await stick(x);
      await gone(w, x, true);
    } finally {
      await w.stop();
    }
  });

  it('idle: a silent connection is closed at the idle limit', { timeout: 20_000 }, async () => {
    const w = await appWorld({ ...LIMITS, idleMs: 600 }, 'never');
    try {
      await gone(w, await w.connect(), false);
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
      await within(evicted.app.socketClosed, LIMITS.appCloseMs + BOUND, 'its connection to the app');
    } finally {
      await w.stop();
    }
  });

  it('one app\'s stuck clients hold no more than the node\'s places, and another app gets them within the bound', { timeout: 30_000 }, async () => {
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
      while (admitted < 0 && Date.now() - t0 < BOUND + 2000) {
        const c = await w.connect(true).catch(() => null);
        if (c) admitted = Date.now() - t0;
        else await sleep(100);
      }
      expect(admitted).toBeGreaterThanOrEqual(0);
      expect(admitted).toBeLessThan(LIMITS.stallMs + LIMITS.closeMs + 1500);
      expect((await w.health()).open).toBeLessThanOrEqual(total);
    } finally {
      await w.stop();
    }
  });
});

describe('a clean end still delivers every byte', () => {
  it.each([['a client that reads slowly'], ['a client that is still sending'], ['after the client half-closed']] as const)('%s', { timeout: 20_000 }, async (kind) => {
    const w = await appWorld({ ...LIMITS, stallMs: 4000 }, 'answer');
    try {
      const x = await w.connect();
      const N = 6;
      let got = 0;
      let ended: 'no' | 'FIN' | 'error' = 'no';
      x.c.on('data', (d) => (got += d.length));
      x.c.on('end', () => ended === 'no' && (ended = 'FIN'));
      x.c.on('error', () => (ended = 'error'));
      if (kind.includes('slowly')) {
        x.c.pause();
        setTimeout(() => x.c.resume(), 1500);
      }
      if (kind.includes('half-closed')) {
        x.c.end('bye');
        await sleep(200);
      }
      for (let i = 0; i < N; i++) x.app.data(32768);
      if (kind.includes('sending')) for (let i = 0; i < 20; i++) x.c.write(Buffer.alloc(3000));
      x.app.close();
      await within(x.ended, 6000, 'the end');
      expect([got, ended]).toEqual([N * 32768, 'FIN']);
    } finally {
      await w.stop();
    }
  });
});
