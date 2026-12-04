#!/usr/bin/env node
/**
 * K-72 follow-up: judge `PEER_READ_MODEL=compare`'s own log lines (`router: 'peer-read-model'`) for
 * parity with the directory, from a person's shell. It sends nothing and changes nothing: the lines
 * are collected read-only by whoever holds the account, and piped in.
 *
 *   # a live window, until Ctrl-C (a tail session reads; it changes no setting)
 *   wrangler tail substrat-router --format json --search peer-read-model > peer.ndjson
 *   node apps/router/scripts/peer-read-evidence.mjs < peer.ndjson
 *
 * It also reads a Workers Logs query's JSON export, or the lines themselves (a JSON array, or one
 * JSON value per line). `--json` prints the evidence as JSON instead of the report. What each field
 * means, and what makes a window parity, is `peerReadEvidence`
 * (`packages/adapter-cloudflare/src/peer-read-evidence.ts`).
 *
 * The lines exist only while the router runs `compare`. Under `off` there are none, and the
 * report says so (`no-comparisons`) rather than passing.
 *
 * Exit 0: parity. Exit 1: not established (the report says why). Exit 2: usage, or input that is
 * not JSON. Needs adapter-cloudflare's and contracts' `dist`.
 */
import { parseArgs } from 'node:util';
import { peerComparisonsIn, peerReadEvidence, renderPeerReadEvidence } from '@substrat-run/adapter-cloudflare/routing';

try {
  const { values } = parseArgs({ options: { json: { type: 'boolean' } } });
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const parsed = jsonValuesIn(input);
  const read = peerComparisonsIn(parsed);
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
