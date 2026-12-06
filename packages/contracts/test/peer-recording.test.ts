import { describe, expect, it } from 'vitest';
import {
  answerFromPeerRecording,
  PEER_RECORDING_BYTES_MAX,
  peerRecording,
  REDACTED,
  REDACTED_EMAIL,
  scrubPeerRecording,
  type PeerRecording,
} from '../src/index.js';

describe('peer recordings (D-83, #3530)', () => {
  const recording: PeerRecording = scrubPeerRecording(
    {
      version: 1,
      scrubbed: false,
      calls: [
        { operation: 'customer/get', input: { id: 'c1', by: 'ada@example.com' }, result: { name: 'Ada', token: 't0k' } },
        { operation: 'customer/list', result: [{ id: 'c1' }] },
      ],
    },
    { secrets: ['t0k'] },
  );

  it('scrubs inputs and results as a connector recording is scrubbed, and marks the copy', () => {
    expect(recording.scrubbed).toBe(true);
    expect(recording.calls[0]).toEqual({ operation: 'customer/get', input: { id: 'c1', by: REDACTED_EMAIL }, result: { name: 'Ada', token: REDACTED } });
    expect(recording.calls[1]).not.toHaveProperty('input');
  });

  it('answers a call by its operation and its input, scrubbed and compared as canonical JSON, and nothing else', () => {
    // The live input holds the address the recording no longer does, and its keys arrive in another order.
    expect(answerFromPeerRecording(recording, 'customer/get', { by: 'ada@example.com', id: 'c1' })).toEqual({ recorded: true, result: recording.calls[0]!.result });
    expect(answerFromPeerRecording(recording, 'customer/list', undefined)).toEqual({ recorded: true, result: [{ id: 'c1' }] });
    expect(answerFromPeerRecording(recording, 'customer/get', { id: 'c2', by: 'ada@example.com' })).toEqual({ recorded: false });
    expect(answerFromPeerRecording(recording, 'customer/delete', { id: 'c1', by: 'ada@example.com' })).toEqual({ recorded: false });
  });

  it('holds a recording to its size', () => {
    const big = { version: 1, scrubbed: true, calls: [{ operation: 'x', result: 'a'.repeat(PEER_RECORDING_BYTES_MAX) }] };
    expect(peerRecording.safeParse(big).success).toBe(false);
    expect(peerRecording.safeParse(recording).success).toBe(true);
  });
});
