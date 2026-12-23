import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PEER_RECORDING_CALLS_MAX,
  answerFromPeerRecording,
  peerRecording,
  scrubPeerRecording,
  type PeerRecording,
} from '@substrat-run/contracts';
import { peerCallRecorder, peerRecordingPath } from '../src/peer-recorder.js';

/**
 * `substrat serve --record-peers` (D-83, #3530): the file it leaves is the one `substrat environment
 * record` scrubs and gives a named environment with no pair, so each test reads it back through the
 * same parse, scrub and matcher the CLI and the router apply.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'peer-rec-'));
  dirs.push(dir);
  const logs: string[] = [];
  return { dir, logs, record: peerCallRecorder(dir, (l) => logs.push(l)) };
}
const read = (file: string): PeerRecording => peerRecording.parse(JSON.parse(readFileSync(file, 'utf8')));

describe('peerCallRecorder', () => {
  it('writes one raw recording per edge that, scrubbed, answers each call with what it answered last', async () => {
    const { dir, record } = fresh();
    record({ caller: 'notes', target: 'todo', operation: 'todo/get', input: { owner: 'ann@example.com' }, result: { title: 'old' } });
    record({ caller: 'notes', target: 'todo', operation: 'todo/list', result: [] });
    // The same call again: its later answer replaces the first, in place.
    record({ caller: 'notes', target: 'todo', operation: 'todo/get', input: { owner: 'ann@example.com' }, result: { title: 'new' } });
    record({ caller: 'notes', target: 'tock', operation: 'tock/now', result: 1 });

    const file = peerRecordingPath(dir, 'notes', 'todo');
    const raw = read(file);
    expect(raw.scrubbed).toBe(false);
    expect(raw.calls.map((c) => c.operation)).toEqual(['todo/get', 'todo/list']);
    expect(read(peerRecordingPath(dir, 'notes', 'tock')).calls).toHaveLength(1);

    // What `substrat environment record` sends, and what the router answers from it.
    const given = await scrubPeerRecording(raw);
    expect(await answerFromPeerRecording(given, 'todo/get', { owner: 'ann@example.com' })).toEqual({ recorded: true, result: { title: 'new' } });
    expect(await answerFromPeerRecording(given, 'todo/get', { owner: 'bob@example.com' })).toEqual({ recorded: false });
    expect(await answerFromPeerRecording(given, 'todo/list', undefined)).toEqual({ recorded: true, result: [] });
  });

  it('never overwrites a recording marked scrubbed, and says so once', () => {
    const { dir, logs, record } = fresh();
    const file = peerRecordingPath(dir, 'notes', 'todo');
    mkdirSync(dirname(file), { recursive: true });
    const given = JSON.stringify({ version: 1, scrubbed: true, calls: [{ operation: 'todo/list', result: [] }] });
    writeFileSync(file, given);
    record({ caller: 'notes', target: 'todo', operation: 'todo/get', result: 1 });
    record({ caller: 'notes', target: 'todo', operation: 'todo/get', result: 2 });
    expect(readFileSync(file, 'utf8')).toBe(given);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('scrubbed');
  });

  it('adds to a raw recording an earlier run left, and stops at the cap, saying so once', () => {
    const { dir, logs, record } = fresh();
    const file = peerRecordingPath(dir, 'notes', 'todo');
    mkdirSync(dirname(file), { recursive: true });
    const earlier = Array.from({ length: PEER_RECORDING_CALLS_MAX - 1 }, (_, i) => ({ operation: 'todo/get', input: { i }, result: i }));
    writeFileSync(file, JSON.stringify({ version: 1, scrubbed: false, calls: earlier }));

    record({ caller: 'notes', target: 'todo', operation: 'todo/list', result: [] });
    record({ caller: 'notes', target: 'todo', operation: 'todo/count', result: 0 });
    record({ caller: 'notes', target: 'todo', operation: 'todo/size', result: 0 });
    // A call already held still takes its later answer when the recording is full.
    record({ caller: 'notes', target: 'todo', operation: 'todo/get', input: { i: 0 }, result: 'again' });

    const calls = read(file).calls;
    expect(calls).toHaveLength(PEER_RECORDING_CALLS_MAX);
    expect(calls.at(-1)).toEqual({ operation: 'todo/list', result: [] });
    expect(calls[0]).toEqual({ operation: 'todo/get', input: { i: 0 }, result: 'again' });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('is full');
  });
});
