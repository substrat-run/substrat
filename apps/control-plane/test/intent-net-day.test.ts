import { scopeId, tenantId, type Scope } from '@substrat-run/contracts';
import { intentDrainNetOf, type ScopeDueWalked } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { INTENT_DRAIN_NET_UNKNOWN, STORAGE_GAUGE_BATCH } from '../src/constants.js';
import { beginIntentNetDay, renoteIncompleteIndex } from '../src/intent-net-day.js';

/** K-69 (#3540): the pass's two decisions about the net's day, apart from a pass. `intent-drain-net-on.test.ts` runs them in one. */
afterEach(() => void vi.restoreAllMocks());

const AT = Date.parse('2026-12-03T12:00:00.000Z');
const scope = (): Scope => ({ id: scopeId.parse(ulid()), tenantId: tenantId.parse(ulid()), vertical: 'acme/crm', status: 'active', servingRef: 's', verticalVersionId: 'v' }) as unknown as Scope;

it.each([
  { name: 'every scope empty', silent: 0, pending: 0, unreadable: 0, answer: 'noted', complete: true, sent: 0 },
  { name: 'every pending and silent scope noted', silent: INTENT_DRAIN_NET_UNKNOWN, pending: 2, unreadable: 0, answer: 'noted', complete: true, sent: INTENT_DRAIN_NET_UNKNOWN + 2 },
  { name: 'more silent scopes than are noted', silent: INTENT_DRAIN_NET_UNKNOWN + 1, pending: 0, unreadable: 0, answer: 'noted', complete: false, sent: 0 },
  { name: 'a directory row that does not read', silent: 0, pending: 1, unreadable: 1, answer: 'noted', complete: false, sent: 0 },
  { name: 'a note refused', silent: 0, pending: 2, unreadable: 0, answer: 'refused', complete: false, sent: 1 },
  { name: 'a note a later one holds against', silent: 0, pending: 2, unreadable: 0, answer: 'stale', complete: false, sent: 1 },
  { name: 'a note with no answer', silent: 0, pending: 2, unreadable: 0, answer: undefined, complete: false, sent: 1 },
  { name: 'no call left to note with', silent: 0, pending: 1, unreadable: 0, answer: 'noted', complete: false, sent: 0, used: true },
])('an incomplete index is vouched for only when every scope was noted: $name', async ({ silent, pending, unreadable, answer, complete, sent, used }) => {
  const scopes = Array.from({ length: silent + pending + 1 }, scope);
  // The first `silent` are not in the walk, the next `pending` hold work, the last is empty.
  const walk = new Map<string, ScopeDueWalked>(scopes.slice(silent).map((s, i) => [s.id, { tenantId: s.tenantId, script: 's|v', due: i < pending ? AT : null }]));
  const note = vi.fn(async () => answer);
  const completeScopeDue = vi.fn(async () => true);
  const report = await renoteIncompleteIndex({
    claim: 7, net: intentDrainNetOf('on:acme/crm'), walk, note, index: { completeScopeDue },
    listActive: async () => ({ scopes, unreadable }), mayCorrect: async () => !used,
  });
  expect({ complete: report.complete, vouched: completeScopeDue.mock.calls, sent: note.mock.calls.length }).toEqual({ complete, vouched: complete ? [[7]] : [], sent });
});

it.each([
  { name: 'on', on: true, read: { rows: 3, capped: false }, canary: 4, reserved: 3 + STORAGE_GAUGE_BATCH, ended: 6 },
  { name: 'on, no canary taken: the kernel walked every scope', on: true, read: { rows: 3, capped: false }, canary: undefined, reserved: 3 + STORAGE_GAUGE_BATCH, ended: 0 },
  { name: 'on, a capped read: it walks', on: true, read: { rows: 3, capped: true }, canary: undefined, reserved: 0, ended: null },
  { name: 'compare: it walks', on: false, read: { rows: 3, capped: false }, canary: undefined, reserved: 0, ended: null },
])('a pass reserves the most it can ask, and only where it leaves scopes: $name', async ({ on, read, canary, reserved, ended }) => {
  const index = { beginScopeDuePass: vi.fn(async () => ({ state: 'trusted' as const })), reserveScopeDueCalls: vi.fn(async () => true), endScopeDuePass: vi.fn(async () => {}) };
  const day = await beginIntentNetDay(index, { at: AT, on, read });
  // Two overdue scopes of the apps it names were asked.
  for (const s of ['a', 'b']) day.asked.add(s);
  await day.end(canary);
  expect(index.beginScopeDuePass.mock.calls).toEqual([[{ at: AT, calls: reserved, on }]]);
  expect(index.endScopeDuePass.mock.calls).toEqual(ended === null ? [] : [[{ at: AT, reserved, made: ended }]]);
});
