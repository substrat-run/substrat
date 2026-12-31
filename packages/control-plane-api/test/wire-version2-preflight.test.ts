import { describe, expect, it } from 'vitest';
import { wireCallerShapesOf } from '@substrat-run/contracts/wire-signing';
import { PLATFORM_ENTRY_SOURCE } from '../src/platform-entry.generated.js';
import { WIRE_MCP_LINE_ROUTE, wireEntryMcpLineCallerOf } from '../src/wire-upload.js';
import type { WireReadinessReport, WireReadinessScript } from '../src/wire-readiness.js';
import { WIRE_VERSION2_HOLDS as H, wireReadinessPageOf, wireVersion2Preflight } from '../src/wire-version2-preflight.js';

/**
 * The version 2 preflight's fold, on pages shaped as the report answers them: every way it holds that
 * the real-fleet case in `wire-readiness.test.ts` does not reach, and the page reader that stands in
 * front of it for a saved file. It fails closed: anything it cannot show is whole and current holds.
 */

const W0 = '2026-12-01T09:00:00.000Z';
const W1 = '2026-12-01T09:30:00.000Z';

const script = (ref: string, over: Partial<WireReadinessScript> = {}): WireReadinessScript => ({
  deploymentRef: ref,
  vertical: 'crm',
  versionId: null,
  kind: 'version',
  status: 'verifies',
  state: 'dual',
  confirmed: true,
  ...over,
});

/** The window's tally as a page carries it: signed calls accepted, client noise aside, and `refused` envelopes. */
const counts = (refused = 0) => ({
  since: W0,
  until: W1,
  tally: { signedAccepted: 5, legacyAccepted: refused, dualMismatch: 0, fault: 0, refused, noise: 3, unknown: 0, legacyAcceptedByKind: { route: refused, call: 0, unknown: 0 } },
  sampled: false,
  complete: true,
});

const page = (from: string | null, next: string | null, scripts: WireReadinessScript[], over: Partial<WireReadinessReport> = {}): WireReadinessReport => ({
  advisory: 'advisory',
  asOf: 'as of',
  from,
  next,
  confirmation: { status: 'confirmed', startedAt: W0, passes: 1 },
  scripts,
  blockers: { signedOnly: [], credentialWithdrawal: [], version2: [], mcpLineCaller: [] },
  counts: counts(),
  ...over,
});

const whole = () => [page(null, 'c1', [script('crm-a')]), page('c1', null, [script('crm-b')])];

describe('the version 2 preflight holds unless it is shown a whole, current walk', () => {
  it('its positive case: a whole walk, one confirming walk, every script confirmed', () => {
    expect(wireVersion2Preflight(whole())).toEqual({ recommend: 'activate', confirmedAt: W0, pages: 2, scripts: 2 });
  });

  it.each([
    ['no page', () => [], [H.noPages]],
    ['every page failed', () => [{ failed: 'HTTP 401' }], [H.failed]],
    ['a page repeated', () => [whole()[0]!, whole()[0]!, whole()[1]!], [H.notContiguous]],
    ['a later page naming no cursor', () => [whole()[0]!, page(null, null, [script('crm-b')])], [H.notContiguous]],
    ['the confirming walk unknown on a page', () => [whole()[0]!, page('c1', null, [script('crm-b')], { confirmation: { status: 'unknown', reason: 'no walk' } })], [H.confirmationUnknown]],
    ['a confirming walk that ran while the pages were read', () => [whole()[0]!, page('c1', null, [script('crm-b')], { confirmation: { status: 'confirmed', startedAt: W1, passes: 1 } })], [H.confirmationMoved]],
    ['a script unknown that no blocker lists', () => [page(null, null, [script('crm-a', { status: 'unknown', confirmed: null })])], [`crm (crm-a): ${H.scriptUnknown}`]],
    ['a script not confirmed that no blocker lists', () => [page(null, null, [script('crm-a', { confirmed: false })])], [`crm (crm-a): ${H.scriptUnconfirmed}`]],
    ['a script whose confirmation is not stated, on a confirmed page', () => [page(null, null, [script('crm-a', { confirmed: null })])], [`crm (crm-a): ${H.scriptUnconfirmed}`]],
    ['a walk that read no script', () => [page(null, null, [])], [H.noScripts]],
    ['envelopes refused in the window (a version an entry does not read)', () => [page(null, null, [script('crm-a')], { counts: counts(2) })], [`${H.refused} (2, ${W0} to ${W1})`]],
    ['a page with no counts', () => [page(null, null, [script('crm-a')], { counts: undefined })], [H.countsAbsent]],
    ['counts that could not be read', () => [page(null, null, [script('crm-a')], { counts: { unread: 'HTTP 500' } })], [`${H.countsUnread}: HTTP 500`]],
    ...([
      ['no refused total', { ...counts(), tally: {} }],
      ['a negative refused total', { ...counts(), tally: { ...counts().tally, refused: -1 } }],
      ['flags not stated', { ...counts(), sampled: undefined, complete: 'yes' }],
    ] as const).map(([why, c]) => [`counts with ${why}`, () => [page(null, null, [script('crm-a')], { counts: c as never })], [H.countsMalformed]] as const),
    ['counts sampled and cut short', () => [page(null, null, [script('crm-a')], { counts: { ...counts(), sampled: true, complete: false } })], [H.countsSampled, H.countsIncomplete]],
    ['a fleet-wide blocker', () => [page(null, null, [script('crm-a')], { blockers: { signedOnly: [], credentialWithdrawal: [], version2: [{ kind: 'confirmation', reason: 'the last confirming walk is unknown: x' }], mcpLineCaller: [] } })], ['the last confirming walk is unknown: x']],
  ] as const)('%s', (_, pages, reasons) => {
    expect(wireVersion2Preflight(pages())).toEqual({ recommend: 'hold', reasons });
  });
});

describe('a saved page is read for the shape the fold judges, or it is a page that failed', () => {
  it('a page as the report answers it is read as it is', () => {
    const p = whole()[0]!;
    expect(wireReadinessPageOf(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it.each([
    ['an error body', { error: 'forbidden' }, 'no cursor pair'],
    ['an array', [], 'not an object'],
    ['no confirmation', { ...whole()[0]!, confirmation: undefined }, 'no confirmation'],
    ['a script of another shape', { ...whole()[0]!, scripts: [{ deploymentRef: 'crm-a' }] }, 'a script of another shape'],
    ['a page from before version 2 was reported', { ...whole()[0]!, blockers: { signedOnly: [], credentialWithdrawal: [] } }, 'no version2 blockers'],
  ])('%s', (_, value, why) => {
    expect(wireReadinessPageOf(value)).toEqual({ failed: `not a readiness report page: ${why}` });
  });
});

describe('asked about the MCP line caller row (#4159), it folds that gate\'s blockers and reads only a page that lists them', () => {
  const older = { kind: 'script', vertical: 'crm', deploymentRef: 'crm-a', reason: 'built before the row' } as const;
  const withLine = () => [page(null, null, [script('crm-a')], { blockers: { signedOnly: [], credentialWithdrawal: [], version2: [], mcpLineCaller: [older] } })];

  it('an entry built before the row holds the caller row and not version 2', () => {
    expect(wireVersion2Preflight(withLine())).toMatchObject({ recommend: 'activate' });
    expect(wireVersion2Preflight(withLine(), 'mcpLineCaller')).toEqual({ recommend: 'hold', reasons: ['crm (crm-a): built before the row'] });
  });

  it('a page saved before the report listed the row is a page it could not read', () => {
    const { mcpLineCaller: _, ...blockers } = whole()[0]!.blockers;
    const saved = { ...whole()[0]!, blockers };
    expect(wireReadinessPageOf(saved)).toEqual(saved);
    expect(wireReadinessPageOf(saved, 'mcpLineCaller')).toEqual({ failed: 'not a readiness report page: no mcpLineCaller blockers' });
  });
});

describe('what an upload records of the entry it ships, and what a walk reads off an older one', () => {
  it('the route read for is the one the contract names the caller at, and the entry that ships carries it', () => {
    expect(wireCallerShapesOf('router', 'route', WIRE_MCP_LINE_ROUTE)).toContain('peer');
    expect(wireEntryMcpLineCallerOf(new TextEncoder().encode(PLATFORM_ENTRY_SOURCE))).toBe(1);
    expect(wireEntryMcpLineCallerOf(new TextEncoder().encode('const tags = ["substrat-wire/2"];'))).toBeUndefined();
  });
});
