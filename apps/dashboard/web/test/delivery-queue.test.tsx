import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDeliveryQueue } from '../src/views/AppDeliveryQueue';
import { teamApi, type AppRow } from '../src/lib/api';
import { MOCK_BROKER_QUEUE } from '../src/lib/mock-delivery-queue';
import { button } from './wa';

/**
 * Data › Delivery's queue card (#3877): each receiver's state in words, why each message waits, and
 * a waiting message's content on demand; an app not on the broker says so rather than showing an
 * empty queue. The route and its gate are the worker's `broker-dead-letters-route.test.ts`.
 */
const app = { name: 'Shop', app_scope_id: 'app-scope' } as AppRow;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const render = async () => {
  await act(async () => root.render(<AppDeliveryQueue teamId="team-q" app={app} canManage />));
};

describe('the delivery queue card (#3877)', () => {
  it('says what each receiver is doing and why each message waits, and opens a message on demand', async () => {
    const read = vi.spyOn(teamApi('team-q'), 'readAppBrokerQueue').mockResolvedValue(MOCK_BROKER_QUEUE);
    await render();
    expect(read).toHaveBeenCalledWith({ scopeId: 'app-scope' });
    const text = container.textContent ?? '';
    expect(text).toContain('4 messages waiting');
    expect(text).toContain('1 receiver paused');
    expect(text).toMatch(/Paused after 5 failures in a row; one message is tried in \d+m/);
    expect(text).toContain('Waiting behind an earlier message with the same ordering key');
    expect(text).toMatch(/Failed, tried again in under a minute/);
    expect(text).toContain('webhook answered 503: upstream unavailable');
    expect(text).not.toContain('closedBy');

    await act(async () => button('Show message', container)!.click());
    expect(container.textContent).toContain('"closedBy": "Ada"');
  });

  it('an app not on the broker says so, rather than an empty queue', async () => {
    vi.spyOn(teamApi('team-q'), 'readAppBrokerQueue').mockResolvedValue({
      ...MOCK_BROKER_QUEUE,
      available: false,
      totals: { depth: 0, oldestAt: null, pausedReceivers: 0, deadLetters: 0 },
      receivers: [],
      deliveries: [],
    });
    await render();
    expect(container.textContent).toContain('does not deliver through the platform’s broker yet');
    expect(container.textContent).not.toContain('Nothing is waiting');
  });
});
