import { beforeAll, describe, expect, it } from 'vitest';
import {
  answerFromPeerRecording,
  PEER_RECORDING_BYTES_MAX,
  peerRecording,
  REDACTED,
  scrubPeerRecording,
  type PeerRecording,
} from '../src/index.js';

const DIGEST = expect.stringMatching(/^<redacted:[0-9a-f]{64}>$/);

describe('peer recordings (D-83, #3530)', () => {
  const raw: PeerRecording = {
    version: 1,
    scrubbed: false,
    calls: [
      { operation: 'customer/get', input: { id: 'c1', by: 'ada@example.com' }, result: { name: 'Ada', token: 't0k' } },
      { operation: 'customer/get', input: { id: 'c1', by: 'bob@example.com' }, result: { name: 'Bob' } },
      { operation: 'doc/get', input: { key: 'a' }, result: 'A' },
      { operation: 'doc/get', input: { key: 'b' }, result: 'B' },
      { operation: 'customer/list', result: [{ id: 'c1' }] },
    ],
  };
  let recording: PeerRecording;
  beforeAll(async () => {
    recording = await scrubPeerRecording(raw, { secrets: ['t0k'] });
  });

  it('digests what an input would lose to the scrub, scrubs results, marks the copy, and changes nothing a second time', async () => {
    expect(recording.scrubbed).toBe(true);
    expect(recording.calls[0]).toEqual({ operation: 'customer/get', input: { id: 'c1', by: DIGEST }, result: { name: 'Ada', token: REDACTED } });
    expect(JSON.stringify(recording)).not.toMatch(/ada@|bob@|t0k/);
    expect(recording.calls[0]!.input).not.toEqual(recording.calls[1]!.input);
    expect(recording.calls[2]!.input).not.toEqual(recording.calls[3]!.input);
    expect(recording.calls[4]).not.toHaveProperty('input');
    expect(await scrubPeerRecording(recording, { secrets: ['t0k'] })).toEqual(recording);
  });

  it('answers a call only with the entry its own input recorded, compared as canonical JSON, and refuses the rest', async () => {
    // The live inputs hold what the recording no longer does, and their keys arrive in another order.
    expect(await answerFromPeerRecording(recording, 'customer/get', { by: 'ada@example.com', id: 'c1' })).toEqual({ recorded: true, result: recording.calls[0]!.result });
    expect(await answerFromPeerRecording(recording, 'customer/get', { by: 'bob@example.com', id: 'c1' })).toEqual({ recorded: true, result: { name: 'Bob' } });
    expect(await answerFromPeerRecording(recording, 'doc/get', { key: 'b' })).toEqual({ recorded: true, result: 'B' });
    expect(await answerFromPeerRecording(recording, 'customer/list', undefined)).toEqual({ recorded: true, result: [{ id: 'c1' }] });
    for (const [operation, input] of [
      ['doc/get', { key: 'zzz' }],
      ['customer/get', { id: 'c1', by: 'eve@example.com' }],
      ['customer/get', { id: 'c2', by: 'ada@example.com' }],
      ['customer/delete', { id: 'c1', by: 'ada@example.com' }],
    ] as const) {
      expect(await answerFromPeerRecording(recording, operation, input)).toEqual({ recorded: false });
    }
  });

  it('holds a recording to its size', () => {
    const big = { version: 1, scrubbed: true, calls: [{ operation: 'x', result: 'a'.repeat(PEER_RECORDING_BYTES_MAX) }] };
    expect(peerRecording.safeParse(big).success).toBe(false);
    expect(peerRecording.safeParse(recording).success).toBe(true);
  });
});
