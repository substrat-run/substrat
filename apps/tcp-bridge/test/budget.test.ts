/** The node-wide budget for buffered bytes: who is closed first, and that the counts stay true. docs/rfc/region-tcp-bridge.md §7. */
import { describe, expect, it } from 'vitest';
import { BufferBudget, type Holder } from '../src/budget.js';

function holder(b = { n: 0, since: 0 }) {
  const state = { ...b, evicted: false };
  const h: Holder = { buffered: () => state.n, slowSince: () => state.since, evict: () => void (state.evicted = true) };
  return { state, h };
}

describe('buffer budget', () => {
  it('closes the connection waiting longest first, and stops once the node is under the budget', () => {
    const bud = new BufferBudget(300);
    const slow = holder({ n: 0, since: 1_000 });
    const quick = holder({ n: 0, since: 9_000 });
    const idle = holder();
    bud.join('slow', slow.h);
    bud.join('quick', quick.h);
    bud.join('idle', idle.h);
    for (const [x, n] of [[slow, 200], [quick, 200]] as const) {
      x.state.n = n;
      bud.add(n, 10_000);
    }
    expect(slow.state.evicted).toBe(true);
    expect(quick.state.evicted).toBe(false);
    expect(bud.evicted).toBe(1);
    expect(bud.used).toBe(200); // the evicted connection's bytes are no longer counted
    quick.state.n += 50;
    bud.add(50, 10_000);
    expect(quick.state.evicted).toBe(false); // 250 of 300
  });

  it('breaks a tie by what is held, and counts a connection that ended exactly once', () => {
    const bud = new BufferBudget(100);
    const small = holder({ n: 40, since: 5 });
    const big = holder({ n: 90, since: 5 });
    bud.join('small', small.h);
    bud.join('big', big.h);
    bud.add(130, 10);
    expect(big.state.evicted).toBe(true);
    expect(small.state.evicted).toBe(false);
    bud.leave('big'); // already gone: no second subtraction
    bud.leave('small');
    bud.leave('small');
    expect(bud.used).toBe(0);
  });

  it('can evict the connection that just added the bytes, when it is the slowest', () => {
    const bud = new BufferBudget(100);
    const a = holder({ n: 0, since: 1 });
    bud.join('a', a.h);
    a.state.n = 150;
    bud.add(150, 5_000);
    expect(a.state.evicted).toBe(true);
    expect(bud.used).toBe(0);
  });
});
