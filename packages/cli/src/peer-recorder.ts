/**
 * Recording a local run's peer calls (D-83, #3530): the file `substrat environment record` gives a
 * named environment with no pair, captured from `substrat serve --record-peers` instead of written
 * by hand.
 *
 * An environment whose target app has no environment of its name is answered from a recording of
 * that app's answers (`@substrat-run/contracts`' `peer-recording.ts`). Here a run that serves the
 * caller beside the target (`--peer`) writes each call the target answered into
 * `<data>/peer-recordings/<caller>/<target>.json`, one {@link PeerRecording} per edge, as the
 * contract's shape holds it: the operation, the input, the result.
 *
 * **Raw, and only under `.data/`.** A recorded result is the target app's data, as a connector
 * recording's is the provider's (`dev-recording.ts`), so the file is written `scrubbed: false` under
 * the data directory a scaffold ignores, and it leaves only through `substrat environment record`,
 * which scrubs it before it is sent. Read what the scrub wrote before giving it.
 *
 * **What it records.** Only a call the target answered: a refusal has no result to replay, and the
 * router refuses a call a recording does not hold anyway. Never a call made for a person
 * (`onBehalf`): the router never answers one from a recording, so recording it would only carry a
 * person's data. Nor a person question (D-96, `asks: 'person'`): it carries no token, but its answer
 * is what that person may read. A second answer to the same call (operation and input, as canonical JSON) replaces
 * the first, so the file holds what each call answered last. Within the contract's caps (calls and
 * bytes), a call that would not fit is not recorded, and that is said once per edge.
 *
 * A file already there, unscrubbed, is added to, so several runs can build one recording. A file
 * marked scrubbed is never overwritten: it is what a person read and gave, and this run's calls to
 * that edge are not recorded, which is said once. Any other file that is not a raw peer recording is
 * replaced, and that is said.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  PEER_RECORDING_BYTES_MAX,
  PEER_RECORDING_CALLS_MAX,
  canonicalJson,
  peerRecording,
  type PeerRecording,
  type RecordedPeerCall,
} from '@substrat-run/contracts';

/** One call a target answered, as the local peer router saw it. */
export interface AnsweredPeerCall {
  caller: string;
  target: string;
  operation: string;
  /** Absent: the call carried no input. */
  input?: unknown;
  result: unknown;
}

/** Where a run's recording of `caller`'s calls to `target` is written. */
export function peerRecordingPath(dir: string, caller: string, target: string): string {
  return join(dir, caller, `${target}.json`);
}

function bytesOf(recording: PeerRecording): number {
  return new TextEncoder().encode(JSON.stringify(recording)).byteLength;
}

/**
 * A recorder writing under `dir` (the run's `<data>/peer-recordings`). Each call it is handed is
 * written at once, so a run stopped at any point leaves every answer it had.
 */
export function peerCallRecorder(dir: string, log: (line: string) => void): (answered: AnsweredPeerCall) => void {
  const recordings = new Map<string, PeerRecording>();
  const full = new Set<string>();

  /** Edges whose file is a scrubbed recording: never written to. */
  const kept = new Set<string>();
  const load = (file: string): PeerRecording | null => {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      return { version: 1, scrubbed: false, calls: [] };
    }
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      // Replaced below, and said.
    }
    const parsed = peerRecording.safeParse(json);
    if (parsed.success && !parsed.data.scrubbed) return parsed.data;
    if (parsed.success) {
      log(`${file} is a scrubbed recording: it is left as it is, and this run's calls to that edge are not recorded`);
      return null;
    }
    log(`${file} is not a raw peer recording; this run's recording replaces it`);
    return { version: 1, scrubbed: false, calls: [] };
  };

  return (answered) => {
    const file = peerRecordingPath(dir, answered.caller, answered.target);
    if (kept.has(file)) return;
    const recording = recordings.get(file) ?? load(file);
    if (recording === null) {
      kept.add(file);
      return;
    }
    recordings.set(file, recording);
    const call: RecordedPeerCall = {
      operation: answered.operation,
      ...(answered.input === undefined ? {} : { input: answered.input }),
      result: answered.result,
    };
    const key = canonicalJson(answered.input ?? null);
    const at = recording.calls.findIndex((c) => c.operation === call.operation && canonicalJson(c.input ?? null) === key);
    const calls = at === -1 ? [...recording.calls, call] : recording.calls.map((c, i) => (i === at ? call : c));
    const next: PeerRecording = { ...recording, calls };
    if (calls.length > PEER_RECORDING_CALLS_MAX || bytesOf(next) > PEER_RECORDING_BYTES_MAX) {
      if (!full.has(file)) {
        full.add(file);
        log(
          `peer recording ${answered.caller} → ${answered.target} is full (at most ${PEER_RECORDING_CALLS_MAX} calls and ` +
            `${PEER_RECORDING_BYTES_MAX} bytes): ${answered.operation} and later new calls are not recorded`,
        );
      }
      return;
    }
    recordings.set(file, next);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  };
}
