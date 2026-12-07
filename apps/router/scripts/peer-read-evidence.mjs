#!/usr/bin/env node
/**
 * K-72 follow-up: judge the router's own peer log lines (`router: 'peer-read-model'`) from a person's
 * shell: `on`'s (#3707) for where each answer came from, and, for a window from before the router's
 * modes were removed, `PEER_READ_MODEL=compare`'s for parity with the directory. The router reads
 * peer answers from the read model wherever `ROUTES` is bound, so it writes `on` lines only. It sends
 * nothing and changes nothing: the lines
 * are collected read-only by whoever holds the account, and piped in.
 *
 *   # a live window, until Ctrl-C (a tail session reads; it changes no setting)
 *   wrangler tail substrat-router --format json > peer.ndjson
 *   node apps/router/scripts/peer-read-evidence.mjs < peer.ndjson
 *
 * The tail is unfiltered on purpose: the lines are logged inside the router's PeerCalls RPC events,
 * which `wrangler tail --search` does not match, so `--search peer-read-model` captures nothing.
 * Everything else in the tail is skipped here.
 *
 * It also reads a Workers Logs query's JSON export, or the lines themselves (a JSON array, or one
 * JSON value per line). `--json` prints the evidence as JSON instead of the report. What each field
 * means, and what makes a window parity, is `peerReadEvidence`; what makes `on` established is
 * `peerOnReadEvidence` (both in `packages/adapter-cloudflare/src/peer-read-evidence.ts`).
 *
 * A window holding any `on` line (`mode: 'on'`) is judged as `on`, and so is any window with `--on`,
 * so an `on` window with no line says so (`no-reads`) rather than being judged for parity. Otherwise
 * it is judged for parity. Under `off` there are no lines at all, and neither judge passes on none.
 *
 *   wrangler tail substrat-router --format json > peer.ndjson
 *   node apps/router/scripts/peer-read-evidence.mjs --on < peer.ndjson
 *
 * Exit 0: parity, or `on` established. Exit 1: not established (the report says why). Exit 2: usage,
 * or input that is not JSON. Needs adapter-cloudflare's and contracts' `dist`.
 */
import { parseArgs } from 'node:util';
import {
  peerComparisonsIn,
  peerOnReadEvidence,
  peerReadEvidence,
  renderPeerOnReadEvidence,
  renderPeerReadEvidence,
} from '@substrat-run/adapter-cloudflare/routing';

try {
  const { values } = parseArgs({ options: { json: { type: 'boolean' }, on: { type: 'boolean' } } });
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const parsed = jsonValuesIn(input);
  const read = peerComparisonsIn(parsed);
  if (values.on || read.onReads.length > 0) {
    const evidence = peerOnReadEvidence(read);
    console.log(values.json ? JSON.stringify(evidence, null, 2) : renderPeerOnReadEvidence(evidence));
    process.exit(evidence.established ? 0 : 1);
  }
  const evidence = peerReadEvidence(read);
  console.log(values.json ? JSON.stringify(evidence, null, 2) : renderPeerReadEvidence(evidence));
  process.exit(evidence.parity ? 0 : 1);
} catch (e) {
  console.error(`peer-read-evidence: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

/**
 * One JSON document, or JSON values one after another (a tail export writes each event as its own
 * value, pretty-printed or not). Split at top-level boundaries, tracking strings, and parse each.
 */
function jsonValuesIn(text) {
  try {
    return JSON.parse(text);
  } catch {
    // Not one document: read it as a sequence.
  }
  const values = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) values.push(JSON.parse(text.slice(start, i + 1)));
      if (depth < 0) throw new Error(`unbalanced input at character ${i}`);
    } else if (depth === 0 && !/\s/.test(ch)) {
      throw new Error(`not JSON at character ${i}: pass a JSON document or JSON values one after another`);
    }
  }
  if (depth !== 0) throw new Error('the input ends inside a JSON value');
  return values;
}
