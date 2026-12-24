import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { ulid, type OperationContext } from '@substrat-run/kernel';
import { engineHarness, type EngineHarness } from '@substrat-run/engine-test-kit';
import {
  ASSISTANT_PERM as PERM,
  assistantModule,
  createThread,
  eraseSenderMessages,
  readEvents,
  sendMessage,
  senderMessages,
  unattributedMessages,
} from '../src/index.js';

/**
 * Erasing one sender's messages from a record its owner keeps for many people (#4379): the
 * in-scope path a host composes when it cannot run the kernel's erasure, as the studio's
 * control-plane-less scope cannot. What it reaches is exactly what an erasure of the sender
 * would: their `user-message` rows, and nothing the thread's owner wrote.
 */

async function refusal(p: Promise<unknown>): Promise<{ code: string; reason: unknown } | null> {
  try {
    await p;
    return null;
  } catch (err) {
    const e = err as { code?: string; extensions?: { reason?: unknown } };
    return { code: e.code ?? 'unknown', reason: e.extensions?.reason };
  }
}

describe("engine-assistant: erasing a sender's messages in place", () => {
  let h: EngineHarness;
  let host: Awaited<ReturnType<EngineHarness['mintPrincipal']>>;
  beforeEach(async () => {
    h = await engineHarness({ modules: [assistantModule], attachments: true });
    host = await h.mintPrincipal([PERM.run]);
  });
  afterEach(async () => {
    await h.close();
  });

  /** The harness's own principal owns every thread these steps make, as the studio's recorder does. */
  const owned = <T,>(fn: (ctx: OperationContext) => T | Promise<T>) => h.run(fn);
  const turn = async (threadId: string, text: string, sender?: string) => {
    await owned((ctx) => sendMessage(ctx, { threadId, text, ...(sender ? { sender } : {}) }));
    await host.stub.invoke('assistant/acquire-run', { threadId, runId: `r-${text}` });
    await host.stub.invoke('assistant/append-events', {
      threadId,
      runId: `r-${text}`,
      events: [{ t: 'host-event', kind: 'note', text: `answer to ${text}` }, { t: 'turn-finish', reason: 'done' }],
    });
    await host.stub.invoke('assistant/release-run', { threadId, runId: `r-${text}` });
  };
  const read = (threadId: string) => owned((ctx) => readEvents(ctx, { threadId }).events as AssistantStreamEvent[]);

  it("counts a sender's messages per thread and the messages no one can be named for, then erases theirs and nothing else", async () => {
    const ada = ulid();
    const bea = ulid();
    const a = await owned((ctx) => createThread(ctx, { title: 'a' }));
    const b = await owned((ctx) => createThread(ctx, { title: 'b' }));
    await turn(a.id, 'ada one', ada);
    await turn(a.id, 'old one');
    await turn(a.id, 'ada two', ada);
    await turn(b.id, 'bea one', bea);
    await turn(b.id, 'ada three', ada);

    expect(await owned((ctx) => senderMessages(ctx, { sender: ada }))).toEqual({
      threads: [
        { threadId: a.id, messages: 2, files: 0 },
        { threadId: b.id, messages: 1, files: 0 },
      ].sort((x, y) => x.threadId.localeCompare(y.threadId)),
      next: null,
    });
    // A message from before senders were recorded is counted as nobody's, never guessed to be Ada's.
    expect(await owned((ctx) => unattributedMessages(ctx))).toEqual({ messages: 1 });

    expect(await owned((ctx) => eraseSenderMessages(ctx, { threadId: a.id, sender: ada }))).toEqual({ erased: 2 });
    const left = await read(a.id);
    expect(left.filter((e) => e.t === 'user-message' && e.text.startsWith('ada'))).toEqual([]);
    // The answers to Ada stay: they are the thread owner's record, and so does the unattributed message.
    expect(left.map((e) => (e.t === 'user-message' ? `msg:${e.text}` : e.t === 'host-event' ? e.text : e.t))).toEqual([
      'turn-start',
      'answer to ada one',
      'turn-finish',
      'msg:old one',
      'turn-start',
      'answer to old one',
      'turn-finish',
      'turn-start',
      'answer to ada two',
      'turn-finish',
    ]);
    // Thread b is untouched until it is asked for, so a pass stopped after thread a loses nothing.
    expect((await read(b.id)).filter((e) => e.t === 'user-message')).toHaveLength(2);
    expect(await owned((ctx) => senderMessages(ctx, { sender: ada }))).toEqual({ threads: [{ threadId: b.id, messages: 1, files: 0 }], next: null });

    const [erased] = h.eventsOfType('assistant.sender-erased');
    // Ids and a count: the event names neither the sender nor anything they wrote.
    expect(erased!.payload).toEqual({ threadId: a.id, messages: 2 });
    expect(JSON.stringify(erased)).not.toContain(ada);
    expect(erased).toMatchObject({ piiClass: 'pseudonymous', entity: { entityId: a.id } });

    // A repeat erases nothing and emits nothing.
    expect(await owned((ctx) => eraseSenderMessages(ctx, { threadId: a.id, sender: ada }))).toEqual({ erased: 0 });
    expect(h.eventsOfType('assistant.sender-erased')).toHaveLength(1);
  });

  it("pages a sender's threads, and reaches only the caller's own", async () => {
    const ada = ulid();
    const threads: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = await owned((ctx) => createThread(ctx, {}));
      await turn(t.id, `ada ${i}`, ada);
      threads.push(t.id);
    }
    threads.sort();
    const first = await owned((ctx) => senderMessages(ctx, { sender: ada, limit: 2 }));
    expect(first).toEqual({ threads: threads.slice(0, 2).map((threadId) => ({ threadId, messages: 1, files: 0 })), next: threads[1] });
    const second = await owned((ctx) => senderMessages(ctx, { sender: ada, after: first.next!, limit: 2 }));
    expect(second).toEqual({ threads: [{ threadId: threads[2], messages: 1, files: 0 }], next: null });

    // Somebody else sees none of the owner's threads and erases nothing in them.
    expect(await h.run((ctx) => senderMessages(ctx, { sender: ada }), [PERM.use])).toEqual({ threads: [], next: null });
    expect(await h.run((ctx) => eraseSenderMessages(ctx, { threadId: threads[0]!, sender: ada }), [PERM.use])).toEqual({ erased: 0 });
    expect(await h.run((ctx) => unattributedMessages(ctx), [PERM.use])).toEqual({ messages: 0 });
    expect((await read(threads[0]!)).filter((e) => e.t === 'user-message')).toHaveLength(1);
  });

  it('refuses, deleting nothing, while a message of the sender still lists a stored file', async () => {
    const ada = ulid();
    const t = await owned((ctx) => createThread(ctx, {}));
    const storage = await h.host.attachments(host.principal, h.tenant, h.scope);
    // A file the thread holds, listed on Ada's message.
    const uploaded = await storage.upload({
      entity: { entityType: 'assistant-thread', entityId: t.id },
      filename: 'notes.csv',
      contentType: 'text/csv',
      visibility: 'internal',
      body: new TextEncoder().encode('a,b\n'),
    });
    await owned((ctx) => sendMessage(ctx, { threadId: t.id, text: 'see file', sender: ada, attachmentIds: [uploaded.id] }));
    expect(await owned((ctx) => senderMessages(ctx, { sender: ada }))).toEqual({ threads: [{ threadId: t.id, messages: 1, files: 1 }], next: null });
    expect(await refusal(owned((ctx) => eraseSenderMessages(ctx, { threadId: t.id, sender: ada })))).toEqual({
      code: 'conflict',
      reason: 'sender_has_files',
    });
    expect((await read(t.id)).filter((e) => e.t === 'user-message')).toHaveLength(1);
  });

  it('takes a sender as a data subject id', async () => {
    await expect(owned((ctx) => senderMessages(ctx, { sender: 'person@issuer' }))).rejects.toThrow(/sender/);
  });
});
