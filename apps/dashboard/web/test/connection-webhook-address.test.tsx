import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ConnectionWebhookAddress } from '../src/views/ConnectionWebhookAddress';
import { buttons } from './wa';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/** #4806: the address holds a mark, so the page asks for it only when a person does, and drops it when they hide it. */
it.each([
  ['the address', 'https://cp.test/connectors/webhooks/c1.mark', 'https://cp.test/connectors/webhooks/c1.mark'],
  ['that the connection takes no webhook', null, 'This connection takes no webhook.'],
])('asks for the address when a person does, shows %s, and drops it when hidden', async (_what, address, shown) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const asked = vi.fn(async (_url: RequestInfo | URL) => Response.json({ address }));
  vi.stubGlobal('fetch', asked);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () => root.render(<ConnectionWebhookAddress teamId="t1" connectionId="c1" />));
  expect(asked).not.toHaveBeenCalled();
  const press = () => act(async () => buttons().find((b) => b.textContent!.includes('ebhook address'))!.click());
  await press();
  expect(String(asked.mock.calls[0]![0])).toContain('/integrations/connections/c1/webhook-address');
  expect(container.textContent).toContain(shown);
  await press();
  expect(container.textContent).not.toContain(shown);
  act(() => root.unmount());
});
