// @vitest-environment jsdom
/** The two framework parts over one store: what is drawn, which read, and that leaving ends the asking. */
import { html, LitElement } from 'lit';
import { act as reactAct, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connect, start, type Connection } from '../src/index.js';
import { live } from '../src/lit.js';
import { queryStore } from '../src/query.js';
import { useLive } from '../src/react.js';
import { fakeApp, list, wait, type Row } from './fake-app.js';

let app: ReturnType<typeof fakeApp>;
let connection: Connection;
beforeEach(() => {
  vi.useFakeTimers();
  app = fakeApp();
  connection = connect(app);
  start(queryStore(connection));
});
afterEach(() => {
  connection.close();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const text = (state: { status: string; data: Row[] | undefined }) => state.data?.map((r) => r.text).join() ?? state.status;

class ListView extends LitElement {
  static override properties = { listId: {} };
  declare listId: string | undefined;
  items = live(this, () => (this.listId === undefined ? undefined : list(this.listId)));
  override render() {
    return html`${text(this.items)}`;
  }
}
customElements.define('list-view', ListView);

it('a Lit element shows its read, follows a changed property and stops when it is taken away', async () => {
  const view = document.createElement('list-view') as ListView;
  const drawn = () => view.shadowRoot!.textContent;
  document.body.append(view);
  await view.updateComplete;
  expect(drawn()).toBe('idle');
  view.listId = 'L';
  await view.updateComplete;
  expect(drawn()).toBe('loading');
  await wait();
  expect(drawn()).toBe('Milk');
  view.listId = 'M';
  await view.updateComplete;
  expect(drawn()).toBe('loading');
  await wait();
  view.remove();
  connection.stale();
  await wait();
  expect(app.requests).toHaveLength(2);
  document.body.append(view);
  await wait();
  expect(app.requests).toHaveLength(3);
});

it('a React component does the same, with a read made anew in every render', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const View = ({ listId }: { listId?: string }) => text(useLive(listId === undefined ? undefined : list(listId)));
  const at = document.body.appendChild(document.createElement('div'));
  const root = createRoot(at);
  const settle = () => reactAct(() => wait().then(() => {}));
  const draw = async (props: { listId?: string }) => {
    await reactAct(async () => root.render(createElement(StrictMode, null, createElement(View, props))));
    await settle();
  };
  await draw({});
  expect(at.textContent).toBe('idle');
  await draw({ listId: 'L' });
  expect(at.textContent).toBe('Milk');
  await draw({ listId: 'L' });
  expect(app.requests).toHaveLength(1);
  await reactAct(async () => root.unmount());
  connection.stale();
  await wait();
  expect(app.requests).toHaveLength(1);
});
