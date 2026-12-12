import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connect, start, type Connection } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';

/**
 * The desk's three live pages on `@substrat-run/app-client` (#4361 row 8). What is pinned here is what a
 * person sees: a change the scope signals shows without a reload, a write is followed by a re-read, and a
 * walked list keeps its depth. The server half (`POST /api/reads`, the signal socket) is the vertical
 * host's and the kernel's, tested there.
 */
const writes = vi.hoisted(() => ({ resolve: vi.fn() }));
// Every other method a page reaches (the staff and contact directories, say) answers an empty page.
const client = vi.hoisted(
  () =>
    new Proxy(writes as Record<string, unknown>, {
      get: (target, name: string) => (target[name] ??= vi.fn(async () => ({ entries: [], next: null, total: 0 }))),
    }),
);
vi.mock('../src/api.js', async (original) => ({ ...(await original<typeof import('../src/api.js')>()), api: client }));
const { Inbox } = await import('../src/views/Inbox.js');
const { ConversationView } = await import('../src/views/Conversation.js');
const { Portal } = await import('../src/views/Portal.js');

const at = '2026-12-01T00:00:00.000Z';
const conversation = (id: string, subject: string, state = 'open') => ({
  id, contact_id: 'k1', channel: 'email', subject, state, assignee: null, priority: 'normal',
  snoozed_until: null, snoozed_at: null, snoozed_ms: null, first_public_reply_at: null, first_assigned_at: null,
  resolved_at: null, first_response_due_at: null, resolution_due_at: null, first_response_breached_at: null,
  resolution_breached_at: null, auto_tagged_at: null, no_reply_notified_at: null, no_reply_waiting_since: null,
  no_reply_candidate_at: null, no_reply_notified_message_id: null, merged_into: null, follows: null,
  created_at: at, updated_at: at, quarantine: null, suspended_at: null, suspicion: null,
});
const message = (id: string, body_text: string) => ({
  id, conversation_id: 'c1', author_kind: 'contact', author_principal: null, visibility: 'public', body_text,
  body_html: null, email_message_id: null, email_in_reply_to: null, delivered_at: null, author_contact_id: 'k1',
  third_party_contact_id: null, withdrawn_at: null, cited_article_ids: null, created_at: at, citations: [],
});

/** The scope, as far as the pages can tell. */
let world: { inbox: ReturnType<typeof conversation>[]; thread: ReturnType<typeof message>[]; state: string };
const PAGE = 2;
/** Every read the pages asked for, with how many pages of it. */
let asked: { operation: string; pages: number }[];

const askReads = async (body: unknown) => {
  const { reads } = body as { reads: { id: string; operation: string; pages?: number }[] };
  const answers = reads.map(({ id, operation, pages = 1 }) => {
    asked.push({ operation, pages });
    const rows = (all: unknown[]) => {
      const result = all.slice(0, PAGE * pages);
      return { id, result, more: all.length > result.length, total: all.length, token: JSON.stringify(result) };
    };
    const one = (result: unknown) => ({ id, result, token: JSON.stringify(result) });
    switch (operation.replace('ticket0/', '')) {
      case 'list-conversations': return rows(world.inbox);
      case 'list-messages':
      case 'my-messages': return rows(world.thread);
      case 'list-turns': return rows([]);
      case 'get-conversation': return one(conversation('c1', 'Printer on fire', world.state));
      case 'list-tags':
      case 'list-conversation-tags': return one({ tags: [] });
      case 'get-csat': return one({ csat: null });
      case 'list-participants': return one({ participants: [] });
      case 'breaching-soon': return one({ withinMinutes: 60, rows: [] });
      default: return { id, problem: { status: 404, detail: `no ${operation} here` } };
    }
  });
  return new Response(JSON.stringify({ v: 1, answers }));
};

let container: HTMLDivElement;
let root: Root;
let connection: Connection;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
const shown = () => container.textContent ?? '';
const draw = async (page: React.ReactNode) => {
  await act(async () => root.render(page));
  await settle();
};
const press = (label: string) =>
  act(async () => {
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`no "${label}" button on the page`);
    button.click();
  });

// jsdom does not scroll; the conversation scrolls its newest message into view.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  world = { inbox: [conversation('c1', 'Printer on fire')], thread: [message('m1', 'It is smoking')], state: 'open' };
  asked = [];
  writes.resolve.mockReset();
  connection = connect({ askReads });
  start(queryStore(connection));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  connection.close();
  container.remove();
  vi.useRealTimers();
});

const caps = { money: false, configure: false, inbox: true, signups: false };
const session = { principal: 'p1', display: 'Ada' };

it('inbox: a conversation the scope signals shows without a reload, and a re-read keeps the pages walked', async () => {
  world.inbox = [conversation('c1', 'Printer on fire'), conversation('c2', 'Wifi down'), conversation('c3', 'Keyboard sticky')];
  await draw(<Inbox caps={caps} session={session} go={() => {}} />);
  expect(shown()).toContain('Wifi down');
  expect(shown()).not.toContain('Keyboard sticky');

  await press('Load more');
  await settle();
  expect(shown()).toContain('Keyboard sticky');

  world.inbox = [conversation('c4', 'Refund please'), ...world.inbox];
  connection.stale();
  await settle();
  expect(shown()).toContain('Refund please');
  expect(asked.filter((r) => r.operation === 'ticket0/list-conversations').at(-1)?.pages).toBe(2);
});

it('conversation: a message the scope signals shows, and a write is followed by a re-read', async () => {
  await draw(<ConversationView id="c1" caps={caps} session={session} go={() => {}} />);
  expect(shown()).toContain('It is smoking');

  world.thread = [...world.thread, message('m2', 'Now it is out')];
  connection.stale();
  await settle();
  expect(shown()).toContain('Now it is out');

  writes.resolve.mockImplementation(async () => {
    world.state = 'resolved';
    return {};
  });
  await press('Resolve');
  await settle();
  expect(writes.resolve).toHaveBeenCalledWith({ conversationId: 'c1' });
  // Resolved: the screen read the conversation again, and offers Resolve no more.
  expect([...container.querySelectorAll('button')].map((b) => b.textContent?.trim())).not.toContain('Resolve');
});

it('conversation: a contact a failed lookup could not name is asked for again at the next re-read', async () => {
  const kim = { id: 'k1', external_id: null, principal: null, email: null, display_name: 'Kim Ash', verified_at: null, created_at: at };
  (writes as Record<string, unknown>).getContact = vi.fn().mockRejectedValueOnce(new Error('blip')).mockResolvedValue(kim);
  await draw(<ConversationView id="c1" caps={caps} session={session} go={() => {}} />);
  expect(shown()).toContain('It is smoking');
  expect(shown()).not.toContain('Kim Ash');

  // Nothing about the conversation changed; the re-read alone is what asks again.
  connection.stale();
  await settle();
  expect(shown()).toContain('Kim Ash');
});

it("portal: a reply on the customer's conversation shows without a reload", async () => {
  await draw(<Portal view={{ name: 'portal-conversation', id: 'c1' }} go={() => {}} session={session} />);
  expect(shown()).toContain('It is smoking');
  world.thread = [...world.thread, { ...message('m2', 'We are on it'), author_kind: 'agent' }];
  connection.stale();
  await settle();
  expect(shown()).toContain('We are on it');
});
