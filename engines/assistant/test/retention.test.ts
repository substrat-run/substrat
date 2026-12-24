import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, type PrincipalId } from '@substrat-run/contracts';
import type { AssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { ulid, type ScopeStub } from '@substrat-run/kernel';
import { engineHarness, type EngineHarness } from '@substrat-run/engine-test-kit';
import { ASSISTANT_PERM as PERM, assistantModule, type Thread } from '../src/index.js';
import { assistantFiles } from '../src/files.js';

/**
 * What a host keeps, and for how long: a message's sender, which an erasure of that person
 * reaches, and the whole-thread delete a retention purge runs (#4379).
 */

type Who = { principal: PrincipalId; stub: ScopeStub };

async function refusal(p: Promise<unknown>): Promise<{ code: string; reason: unknown } | null> {
  try {
    await p;
    return null;
  } catch (err) {
    const e = err as { code?: string; extensions?: { reason?: unknown } };
    return { code: e.code ?? 'unknown', reason: e.extensions?.reason };
  }
}

describe('engine-assistant: a sender, and deleting a thread', () => {
  let h: EngineHarness;
  let owner: Who;
  let other: Who;
  let host: Who;
  beforeEach(async () => {
    h = await engineHarness({ modules: [assistantModule], attachments: true });
    // The owner of a shared record (a team's) writes for whoever typed, and purges.
    owner = await h.mintPrincipal([PERM.use, PERM.delete]);
    other = await h.mintPrincipal([PERM.use, PERM.delete]);
    host = await h.mintPrincipal([PERM.run]);
  });
  afterEach(async () => {
    await h.close();
  });

  const read = async (threadId: string) =>
    (await owner.stub.invoke<{ events: AssistantStreamEvent[] }>('assistant/read-events', { threadId })).events;
  /** One finished turn: the message, then the host's answer and a rest. */
  const turn = async (threadId: string, text: string, sender?: string) => {
    await owner.stub.invoke('assistant/send-message', { threadId, text, ...(sender ? { sender } : {}) });
    await host.stub.invoke('assistant/acquire-run', { threadId, runId: `r-${text}` });
    await host.stub.invoke('assistant/append-events', {
      threadId,
      runId: `r-${text}`,
      events: [{ t: 'host-event', kind: 'note', text: 'answered' }, { t: 'turn-finish', reason: 'done' }],
    });
    await host.stub.invoke('assistant/release-run', { threadId, runId: `r-${text}` });
  };

  it("erasing a message's sender deletes their message rows and nothing else; a message with no sender is not reached", async () => {
    const t = await owner.stub.invoke<Thread>('assistant/create-thread', {});
    const ada = ulid();
    const bea = ulid();
    await turn(t.id, 'from ada', ada);
    await turn(t.id, 'from bea', bea);
    await turn(t.id, 'from nobody');

    const staff = platformActorId.parse(ulid());
    const receipt = await h.host.admin.shredSubject(staff, h.tenant, h.scope, dataSubjectId.parse(ada));
    expect(receipt.verticalRows).toEqual(
      expect.arrayContaining([expect.objectContaining({ entityType: 'assistant-event', mode: 'delete', rows: 1 })]),
    );

    const left = await read(t.id);
    // Ada's user-message is gone; the turn it opened keeps its start and its answer, as the
    // thread's own record, and so does everyone else's turn.
    expect(left.map((e) => (e.t === 'user-message' ? `msg:${e.text}` : e.t))).toEqual([
      'turn-start',
      'host-event',
      'turn-finish',
      'msg:from bea',
      'turn-start',
      'host-event',
      'turn-finish',
      'msg:from nobody',
      'turn-start',
      'host-event',
      'turn-finish',
    ]);
    expect(JSON.stringify(left)).not.toContain('from ada');
  });

  it('erasing the sender of the newest message leaves the next message numbered after it', async () => {
    const t = await owner.stub.invoke<Thread>('assistant/create-thread', {});
    const ada = ulid();
    await turn(t.id, 'first');
    const sent = await owner.stub.invoke<{ lastSeq: number }>('assistant/send-message', { threadId: t.id, text: 'last', sender: ada });
    await h.host.admin.shredSubject(platformActorId.parse(ulid()), h.tenant, h.scope, dataSubjectId.parse(ada));
    // The turn the erased message opened still closes, and the next one starts above it.
    await host.stub.invoke('assistant/acquire-run', { threadId: t.id, runId: 'r-last' });
    await host.stub.invoke('assistant/append-events', { threadId: t.id, runId: 'r-last', events: [{ t: 'turn-error', code: 'stopped', message: 'stopped' }] });
    await host.stub.invoke('assistant/release-run', { threadId: t.id, runId: 'r-last' });
    const next = await owner.stub.invoke<{ firstSeq: number }>('assistant/send-message', { threadId: t.id, text: 'after' });
    expect(next.firstSeq).toBeGreaterThan(sent.lastSeq);
  });

  it('a sender is a data subject id, as an erasure takes one', async () => {
    const t = await owner.stub.invoke<Thread>('assistant/create-thread', {});
    // Refused by the input schema (an HTTP caller sees `validation_failed`), before anything is written.
    await expect(owner.stub.invoke('assistant/send-message', { threadId: t.id, text: 'hi', sender: 'person@issuer' })).rejects.toThrow(/sender/);
    expect(await read(t.id)).toEqual([]);
  });

  it('the owner deletes a whole thread under assistant:delete, even mid-turn, and a repeat deletes nothing', async () => {
    const t = await owner.stub.invoke<Thread>('assistant/create-thread', { title: 'Project' });
    await turn(t.id, 'first', ulid());
    // The studio stopped mid-turn: a lease held and a turn never brought to rest.
    await owner.stub.invoke('assistant/send-message', { threadId: t.id, text: 'second' });
    await host.stub.invoke('assistant/acquire-run', { threadId: t.id, runId: 'r-stuck' });
    await host.stub.invoke('assistant/append-events', {
      threadId: t.id,
      runId: 'r-stuck',
      events: [{ t: 'tool-input', callId: 'c1', tool: 'write', input: {} }],
    });
    const keep = await owner.stub.invoke<Thread>('assistant/create-thread', {});
    await turn(keep.id, 'kept');

    expect(await owner.stub.invoke('assistant/delete-thread', { threadId: t.id })).toEqual({ deleted: true });
    expect((await refusal(owner.stub.invoke('assistant/get-thread', { threadId: t.id })))?.code).toBe('not_found');
    expect((await refusal(read(t.id)))?.code).toBe('not_found');
    expect((await read(keep.id)).map((e) => e.t)).toEqual(['user-message', 'turn-start', 'host-event', 'turn-finish']);
    // The run's lease and the tool call went with it: nothing is left naming the thread.
    expect((await refusal(host.stub.invoke('assistant/acquire-run', { threadId: t.id, runId: 'r-late' })))?.code).toBe('not_found');

    const [deleted] = h.eventsOfType('assistant.thread-deleted');
    expect(deleted!.payload).toEqual({ threadId: t.id });
    expect(deleted).toMatchObject({ piiClass: 'pseudonymous', subjectId: owner.principal, entity: { entityId: t.id } });

    expect(await owner.stub.invoke('assistant/delete-thread', { threadId: t.id })).toEqual({ deleted: false });
    expect(h.eventsOfType('assistant.thread-deleted')).toHaveLength(1);
  });

  it('only the owner deletes, only with assistant:delete, and never a thread whose files are still stored', async () => {
    const t = await owner.stub.invoke<Thread>('assistant/create-thread', {});
    const user = await h.mintPrincipal([PERM.use]);
    const mine = await user.stub.invoke<Thread>('assistant/create-thread', {});
    expect((await refusal(user.stub.invoke('assistant/delete-thread', { threadId: mine.id })))?.code).toBe('permission_denied');
    // Somebody else's thread reads as absent, for them: nothing is deleted.
    expect(await other.stub.invoke('assistant/delete-thread', { threadId: t.id })).toEqual({ deleted: false });
    expect(await owner.stub.invoke<Thread>('assistant/get-thread', { threadId: t.id })).toMatchObject({ id: t.id });

    const storage = await h.host.attachments(host.principal, h.tenant, h.scope);
    const file = await assistantFiles(owner.stub, storage).upload({
      threadId: t.id,
      filename: 'notes.csv',
      body: new TextEncoder().encode('a,b\n1,2\n'),
    });
    expect(await refusal(owner.stub.invoke('assistant/delete-thread', { threadId: t.id }))).toEqual({
      code: 'conflict',
      reason: 'thread_has_files',
    });
    await storage.remove(file.id);
    expect(await owner.stub.invoke('assistant/delete-thread', { threadId: t.id })).toEqual({ deleted: true });
  });
});
