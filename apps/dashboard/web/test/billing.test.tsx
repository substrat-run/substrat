import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api.generated';
import { isExactUsageFigure } from '../src/lib/usage-precision';
import { Billing } from '../src/views/Billing';
import { goLive } from '../src/lib/live';
import { settle } from './settle';

const read = vi.hoisted(() => vi.fn());
const readUsage = vi.hoisted(() => vi.fn());
const readPlatform = vi.hoisted(() => vi.fn());
const readAllowance = vi.hoisted(() => vi.fn());
const cardApi = vi.hoisted(() => ({ readBillingCard: vi.fn(), refreshBillingCard: vi.fn(), addBillingCard: vi.fn(), manageBillingCard: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/api')>(),
  teamApi: () => ({ listEntitlements: read, readMeteredUsage: async () => ({ days: [], ...await readUsage() }), readPlatformUsage: readPlatform, readBillingAllowance: readAllowance, ...cardApi }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  read.mockReset();
  readUsage.mockReset();
  readPlatform.mockReset();
  readAllowance.mockReset();
  // A plane with the allowance switched off: Billing shows none (D-88).
  readAllowance.mockRejectedValue(new ApiError(501, 'Not Implemented', null));
  for (const f of Object.values(cardApi)) f.mockReset();
  // A plane with cards switched off: Billing offers none (D-88).
  cardApi.readBillingCard.mockRejectedValue(new ApiError(501, 'Not Implemented', null));
  readPlatform.mockResolvedValue(platformReading({ state: 'not-read', readDays: 0, lastReadAt: null, days: [] }));
  readUsage.mockResolvedValue({
    readAt: '2026-10-29T00:00:00Z',
    retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
    storage: { state: 'unavailable', bytes: null, estimated: false, basis: 'scope-databases', sampled: 0, total: 0, failing: 0, oldestReadAt: null, excluded: ['attachments', 'tenant-stores', 'lake'] },
    requests: { state: 'unavailable', requests: null, estimated: true, lowerBound: false, coveredDays: 0, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: null, byVertical: [], breakdownTruncated: false },
    models: { state: 'empty', calls: null, reportedCalls: 0, inputTokens: null, outputTokens: null, estimated: false, lowerBound: false, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: null, newestRecordedAt: null, byVerticalModel: [], breakdownTruncated: false },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const zero = { rowsWritten: '0', rowsRead: '0', storage: '0', requests: '0', cpu: '0', doRequests: '0', duration: '0' };
const platformReading = (over: object) => ({
  since: '2026-10-22', until: '2026-11-20', readAt: '2026-11-21T08:00:00.000Z', state: 'complete', readDays: 30, totalDays: 30,
  lastReadAt: '2026-11-21T03:10:00.000Z', wouldCostUsd: '0', liveWouldCostUsd: '0', previewWouldCostUsd: '0', chargedUsd: '0',
  quantities: zero, apps: [], days: [], truncated: false, ...over,
});

const render = async (canRead = true, names: ReadonlyMap<string, string> = new Map()) => {
  goLive({ readMeteredUsage: async () => ({ days: [], ...(await readUsage()) }), readPlatformUsage: readPlatform } as never, { retryAfterMs: 1 });
  await act(async () => { root.render(<Billing teamId="team-a" canRead={canRead} names={names} />); });
  await settle();
};

const modelUsagePayload = (models: object) => ({
  readAt: '2026-10-29T00:00:00Z',
  retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
  storage: { state: 'unavailable', bytes: null, estimated: false, basis: 'scope-databases', lowerBound: false, truncatedReason: null, sampled: 0, total: 0, failing: 0, oldestReadAt: null, excluded: [] },
  requests: { state: 'unavailable', requests: null, estimated: true, lowerBound: false, coveredDays: 0, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: null, byVertical: [], breakdownTruncated: false },
  models,
});

it('asks a member to contact an owner or admin without reading usage', async () => {
  await render(false);
  expect(container.textContent).toContain('Ask a team owner or admin to view usage.');
  expect(readUsage).not.toHaveBeenCalled();
});

it('reads no entitlements: they are Settings, not usage', async () => {
  await render();
  expect(read).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain('Entitlements');
});

it('names each vertical as its page does, and a vertical the catalog does not list by its bare slug', async () => {
  const usage = await readUsage();
  const day = (date: string) => ({
    day: date, requests: 30, requestsByVertical: [{ vertical: 'acme-x1/crm', value: 20 }, { vertical: 'acme-x1/gone', value: 10 }],
    modelCalls: 0, tokens: 0, tokensByVertical: [], storedBytes: null, storedScopes: 0,
  });
  readUsage.mockResolvedValue({
    ...usage,
    requests: { ...usage.requests, state: 'complete', requests: 30, coveredDays: 1, byVertical: [{ vertical: 'acme-x1/crm', requests: 20 }, { vertical: 'acme-x1/gone', requests: 10 }] },
    days: [day('2026-10-28')],
  });
  await render(true, new Map([['acme-x1/crm', 'Acme CRM']]));
  const text = container.textContent ?? '';
  expect(text).toContain('All apps');
  expect(text.slice(text.indexOf('Router requests'))).toContain('Acme CRM: at least 20');
  expect(text).toContain('gone: at least 10');
  expect(text).not.toContain('acme-x1/');
});

it('distinguishes unavailable sources from no model usage, without displaying zeros', async () => {
  await render();
  expect(container.textContent).toContain('not available');
  expect(container.textContent).toContain('No model usage recorded');
  expect(container.textContent).not.toMatch(/0 bytes|0 requests|0 recorded calls/);
});

it('shows metered usage coverage, estimate and freshness without prices', async () => {
  readUsage.mockResolvedValue({
    readAt: '2026-10-29T00:00:00Z',
    retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
    storage: { state: 'complete', bytes: 65_536, estimated: false, basis: 'scope-databases', sampled: 1, total: 1, failing: 0, oldestReadAt: '2026-10-28T00:00:00Z', excluded: ['attachments', 'tenant-stores', 'lake'] },
    requests: { state: 'partial', requests: 7, estimated: true, lowerBound: true, coveredDays: 1, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: '2026-10-29T00:00:00Z', byVertical: [{ vertical: 'app', requests: 7 }], breakdownTruncated: false },
    models: { state: 'truncated', calls: 1, reportedCalls: 1, inputTokens: 11, outputTokens: 3, estimated: false, lowerBound: true, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: '2026-10-28T12:00:00Z', newestRecordedAt: '2026-10-28T12:00:00Z', byVerticalModel: [{ vertical: 'app', model: 'provider:model', calls: 1, reportedCalls: 1, inputTokens: 11, outputTokens: 3 }], breakdownTruncated: false },
  });
  await render();
  expect(container.textContent).toContain('65,536');
  expect(container.textContent).toContain('7');
  expect(container.textContent).toContain('estimated');
  expect(container.textContent).toContain('as reported');
  expect(container.textContent).toContain('At least');
  expect(container.textContent).toContain('truncated');
  expect(container.textContent).toContain('13 months');
  expect(container.textContent).toContain('400 days');
  expect(container.textContent).toContain('2026-10-28');
  // The metered cards carry no price; the Platform usage section beside them is priced on purpose.
  const metered = container.cloneNode(true) as HTMLElement;
  metered.querySelector('section[aria-label="Platform usage"]')?.remove();
  expect(metered.textContent).not.toMatch(/price|margin|usd|cost|amount|invoice|checkout|payment/i);
});

it.each([
  { name: 'mixed', calls: 2, reportedCalls: 1, inputTokens: 14, outputTokens: 7, tokens: 'At least 14 input', expectedLabel: '1 of 2 calls reported usage', exact: false },
  { name: 'all reported', calls: 2, reportedCalls: 2, inputTokens: 20, outputTokens: 10, tokens: '20 input', expectedLabel: '2 of 2 calls reported usage', exact: true },
  { name: 'none reported', calls: 1, reportedCalls: 0, inputTokens: null, outputTokens: null, tokens: 'Tokens not reported', expectedLabel: '0 of 1 calls reported usage', exact: false },
])('shows $name model token coverage without turning unreported calls into zeroes', async ({ calls, reportedCalls, inputTokens, outputTokens, tokens, expectedLabel, exact }) => {
  readUsage.mockResolvedValue(modelUsagePayload({
    state: 'complete', calls, reportedCalls, inputTokens, outputTokens,
    estimated: false, lowerBound: false, truncatedReason: null,
    since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: '2026-10-28T12:00:00Z', newestRecordedAt: '2026-10-28T12:00:00Z',
    byVerticalModel: [{ vertical: 'app', model: 'provider:model', calls, reportedCalls, inputTokens, outputTokens }], breakdownTruncated: false,
  }));
  await render();
  const text = container.textContent ?? '';
  const modelText = text.slice(text.indexOf('Model usage'));
  expect(modelText).toContain(`${calls} recorded calls`);
  expect(modelText).toContain(expectedLabel);
  expect(modelText).toContain(tokens);
  expect(modelText).toContain(`${reportedCalls} of ${calls} calls reported usage`);
  expect(modelText).toContain(`app · provider:model: ${calls} calls; ${reportedCalls} of ${calls} calls reported usage`);
  if (exact) expect(modelText).not.toContain('At least');
  else if (reportedCalls > 0) expect(modelText).toContain('At least');
  if (reportedCalls === 0) expect(modelText).not.toMatch(/0 input|0 output/);
});

it('labels new plane vocabulary as unknown and treats its figures as estimates and lower bounds', async () => {
  readUsage.mockResolvedValue({
    readAt: '2026-10-29T00:00:00Z',
    retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
    storage: { state: 'new-storage-state', bytes: 8, estimated: 'new-estimate-mode', basis: 'scope-databases', lowerBound: false, truncatedReason: 'new-storage-reason', sampled: 1, total: 1, failing: 0, oldestReadAt: '2026-10-28T00:00:00Z', excluded: ['attachments', 'new-exclusion'] },
    requests: { state: 'new-request-state', requests: 7, estimated: 'new-estimate-mode', lowerBound: false, coveredDays: 1, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: '2026-10-29T00:00:00Z', byVertical: [], breakdownTruncated: false },
    models: { state: 'new-model-state', calls: 1, reportedCalls: 1, inputTokens: 11, outputTokens: 3, estimated: 'new-estimate-mode', lowerBound: false, truncatedReason: 'new-model-reason', since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: '2026-10-28T12:00:00Z', newestRecordedAt: '2026-10-28T12:00:00Z', byVerticalModel: [], breakdownTruncated: false },
  });
  await render();
  expect(container.textContent).toContain('unknown (new-storage-state)');
  expect(container.textContent).toContain('unknown (new-request-state)');
  expect(container.textContent).toContain('unknown (new-model-state)');
  expect(container.textContent).toContain('other (new-exclusion)');
  expect(container.textContent).toContain('At least 8 bytes');
  expect(container.textContent).toContain('At least 7 estimated');
  expect(container.textContent).toContain('At least 1 recorded calls');
  expect(container.textContent).toContain('Estimate: unknown; treat this figure as an estimate');
  expect(container.textContent).not.toContain('· complete');
});

it('shows numeric figures as lower bounds when coverage is incomplete or a new truncation reason is present', async () => {
  readUsage.mockResolvedValue({
    readAt: '2026-10-29T00:00:00Z',
    retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
    storage: { state: 'complete', bytes: 8, estimated: false, basis: 'scope-databases', lowerBound: false, truncatedReason: 'new-storage-limit', sampled: 1, total: 1, failing: 0, oldestReadAt: '2026-10-28T00:00:00Z', excluded: [] },
    requests: { state: 'partial', requests: 7, estimated: true, lowerBound: false, coveredDays: 1, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: '2026-10-29T00:00:00Z', byVertical: [], breakdownTruncated: false },
    models: { state: 'complete', calls: 1, reportedCalls: 1, inputTokens: 11, outputTokens: 3, estimated: false, lowerBound: false, truncatedReason: 'new-model-limit', since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: '2026-10-28T12:00:00Z', newestRecordedAt: '2026-10-28T12:00:00Z', byVerticalModel: [], breakdownTruncated: false },
  });
  await render();
  expect(container.textContent).toContain('At least 8 bytes');
  expect(container.textContent).toContain('At least 7 estimated request counts');
  expect(container.textContent).toContain('At least 1 recorded calls');
  expect(container.textContent).toContain('At least 11 input');
  expect(container.textContent).toContain('new-storage-limit');
  expect(container.textContent).toContain('new-model-limit');
  expect(container.textContent).not.toContain('Estimate: no;');
});

const signalValues = ['', ' ', 'x', 0, false, null, undefined, 'maybe', true] as const;
const exactSignals = { truncated: false, reason: null, coverage: 'complete', estimated: false } as const;
const expectedExact: Record<keyof typeof exactSignals, readonly boolean[]> = {
  truncated: [false, false, false, false, true, false, false, false, false],
  reason: [false, false, false, false, false, true, true, false, false],
  coverage: [false, false, false, false, false, false, false, false, false],
  estimated: [false, false, false, false, true, false, false, false, false],
};
it('shows an exact figure only when all signals are positively known-good', () => {
  expect(isExactUsageFigure(exactSignals)).toBe(true);
  expect(isExactUsageFigure({ ...exactSignals, complete: false })).toBe(false);
});
for (const field of Object.keys(exactSignals) as (keyof typeof exactSignals)[]) {
  signalValues.forEach((value, index) => {
    it(`requires positively known-good ${field}=${String(value)} for an exact figure`, () => {
      const signals = { ...exactSignals, [field]: value };
      expect(isExactUsageFigure(signals)).toBe(expectedExact[field][index]);
    });
  });
}

it('shows whitespace truncation reasons as limited lower bounds', async () => {
  readUsage.mockResolvedValue({
    readAt: '2026-10-29T00:00:00Z', retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
    storage: { state: 'complete', bytes: 8, estimated: false, basis: 'scope-databases', lowerBound: false, truncatedReason: ' ', sampled: 1, total: 1, failing: 0, oldestReadAt: '2026-10-28T00:00:00Z', excluded: [] },
    requests: { state: 'complete', requests: 7, estimated: false, lowerBound: false, coveredDays: 30, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: '2026-10-29T00:00:00Z', byVertical: [], breakdownTruncated: false },
    models: { state: 'complete', calls: 1, reportedCalls: 1, inputTokens: 11, outputTokens: 3, estimated: false, lowerBound: false, truncatedReason: ' ', since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: '2026-10-28T12:00:00Z', newestRecordedAt: '2026-10-28T12:00:00Z', byVerticalModel: [], breakdownTruncated: false },
  });
  await render();
  expect(container.textContent).toContain('At least 8 bytes');
  expect(container.textContent).toContain('At least 1 recorded calls');
  expect(container.textContent).toContain('limited');
  const text = container.textContent ?? '';
  expect(text.slice(text.indexOf('Stored bytes'), text.indexOf('Router requests'))).not.toContain('Estimate: no;');
  expect(text.slice(text.indexOf('Model usage'))).not.toContain('Estimate: no;');
});

it.each([null, 0] as const)('treats absent, null, or numeric estimate metadata (%s) as estimated lower bounds', async (estimate) => {
  readUsage.mockResolvedValue({
    readAt: '2026-10-29T00:00:00Z',
    retention: { storageMonths: 13, modelDays: 400, requestMonths: null },
    storage: { state: 'complete', bytes: 8, estimated: estimate, basis: 'scope-databases', lowerBound: false, truncatedReason: null, sampled: 1, total: 1, failing: 0, oldestReadAt: '2026-10-28T00:00:00Z', excluded: [] },
    requests: { state: 'complete', requests: 7, ...(estimate === null ? {} : { estimated: estimate }), lowerBound: false, coveredDays: 30, totalDays: 30, sinceDay: '2026-09-29', untilDay: '2026-10-28', lastReadAt: '2026-10-29T00:00:00Z', byVertical: [], breakdownTruncated: false },
    models: { state: 'complete', calls: 1, reportedCalls: 1, inputTokens: 11, outputTokens: 3, estimated: estimate, lowerBound: false, truncatedReason: null, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: '2026-10-28T12:00:00Z', newestRecordedAt: '2026-10-28T12:00:00Z', byVerticalModel: [], breakdownTruncated: false },
  });
  await render();
  expect(container.textContent).toContain('At least 8 bytes');
  expect(container.textContent).toContain('At least 7 estimated request counts');
  expect(container.textContent).toContain('At least 1 recorded calls');
  expect(container.textContent).toContain('Estimate: unknown or estimated; treat this figure as an estimate');
  if (estimate === 0) expect(container.textContent).toContain('unknown (0)');
  expect(container.textContent).not.toContain('Estimate: no;');
});

it('shows usage unavailable on read failure and recognizes a handwritten 403 refusal', async () => {
  readUsage.mockRejectedValue(new Error('offline'));
  await render();
  expect(container.textContent).toContain('Usage is unavailable');
  act(() => root.unmount());
  root = createRoot(container);
  readUsage.mockRejectedValue(new ApiError(403, 'Forbidden', null));
  await render();
  expect(container.textContent).toContain('Ask a team owner or admin to view usage.');
  expect(container.textContent).not.toContain('Usage is unavailable');
});

it('draws a day with no reading as a gap, and never as a zero-height bar', async () => {
  const day = (date: string, requests: number | null) => ({
    day: date, requests, requestsByVertical: requests === null ? [] : [{ vertical: 'app', value: requests }],
    modelCalls: 0, tokens: 0, tokensByVertical: [], storedBytes: null, storedScopes: 0,
  });
  const usage = await readUsage();
  readUsage.mockResolvedValue({ ...usage, days: [day('2026-10-27', 40), day('2026-10-28', null)] });
  await render();
  expect(container.querySelector('[data-gap="2026-10-28"]')).not.toBeNull();
  expect(container.querySelector('[data-gap="2026-10-27"]')).toBeNull();
  expect(container.querySelector('[title="2026-10-28: no reading"]')).not.toBeNull();
  expect(container.textContent).toContain('Hatched: no reading for that day');
});

it('shows build time in whole minutes, and says what it leaves out', async () => {
  readUsage.mockResolvedValue({
    ...modelUsagePayload({ state: 'empty', calls: null, reportedCalls: 0, inputTokens: null, outputTokens: null, estimated: false, lowerBound: false, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: null, newestRecordedAt: null, byVerticalModel: [], breakdownTruncated: false }),
    builds: { state: 'complete', builds: 2, ms: 90_001, lowerBound: false, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', byVertical: [{ vertical: 'app', builds: 2, ms: 90_001 }], breakdownTruncated: false },
  });
  await render();
  expect(container.textContent).toContain('2 min');
  expect(container.textContent).toContain('2 successful builds');
  expect(container.textContent).toContain('Queue time and failed builds are not counted.');
});

it('shows a code review priced at zero beside what it would cost, and says why it is free', async () => {
  readUsage.mockResolvedValue({
    ...modelUsagePayload({ state: 'empty', calls: null, reportedCalls: 0, inputTokens: null, outputTokens: null, estimated: false, lowerBound: false, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: null, newestRecordedAt: null, byVerticalModel: [], breakdownTruncated: false }),
    reviews: { state: 'complete', calls: 3, reportedCalls: 3, inputTokens: 36_000, outputTokens: 2_400, unpriced: 0, wouldCostUsd: '0.0432', chargedUsd: '0', zeroRated: true, lowerBound: false, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z' },
  });
  await render();
  const tile = container.querySelector('[aria-label="Usage summary"]')?.textContent ?? '';
  expect(tile).toContain('Code reviews$0.003 reviews · would cost $0.0432Free in preview');
  const text = container.textContent ?? '';
  expect(text).toContain('Code reviews3 reviews, 36,000 input and 2,400 output tokens as reported');
  expect(text).toContain("Would cost $0.0432 at the platform's rate; charged $0.00. Code reviews are free while the reviewer is in preview");
});

it('marks a capped review read as a lower bound on the count, the tokens and the would-be cost', async () => {
  readUsage.mockResolvedValue({
    ...modelUsagePayload({ state: 'empty', calls: null, reportedCalls: 0, inputTokens: null, outputTokens: null, estimated: false, lowerBound: false, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z', oldestRecordedAt: null, newestRecordedAt: null, byVerticalModel: [], breakdownTruncated: false }),
    reviews: { state: 'truncated', calls: 500, reportedCalls: 500, inputTokens: 6_000_000, outputTokens: 400_000, unpriced: 0, wouldCostUsd: '7.2', chargedUsd: '0', zeroRated: true, lowerBound: true, since: '2026-09-29T00:00:00Z', until: '2026-10-29T00:00:00Z' },
  });
  await render();
  const tile = container.querySelector('[aria-label="Usage summary"]')?.textContent ?? '';
  expect(tile).toContain('≥ 500 reviews · would cost ≥ $7.20');
  const text = container.textContent ?? '';
  expect(text).toContain('At least 500 reviews, at least 6,000,000 input and 400,000 output tokens as reported');
  expect(text).toContain("Would cost at least $7.20 at the platform's rate");
  expect(text).toContain('read capped, so every figure here is a lower bound');
});

it('says the daily pass has not read the period yet, rather than showing zero usage', async () => {
  await render();
  expect(readPlatform).toHaveBeenCalledWith({ days: 30 });
  expect(container.textContent).toContain('No usage has been read for this period yet.');
  expect(container.textContent).toContain('does not mean your apps used nothing');
});

it('says the apps used nothing when the read days hold no usage', async () => {
  readPlatform.mockResolvedValue(platformReading({ state: 'empty', readDays: 28 }));
  await render();
  expect(container.textContent).toContain('Your apps used nothing billable on the 28 days read in this period; 2 more days have not been read yet.');
});

it('shows what platform usage would cost by app and kind, marked not charged', async () => {
  const quantities = { ...zero, rowsWritten: '5000000', requests: '1000000' };
  readPlatform.mockResolvedValue(platformReading({
    state: 'partial', readDays: 29, wouldCostUsd: '8', liveWouldCostUsd: '5', previewWouldCostUsd: '3', quantities,
    apps: [
      { vertical: 'acme/crm', kind: 'live', wouldCostUsd: '5', quantities: { ...zero, rowsWritten: '2000000', requests: '1000000' } },
      { vertical: 'acme/crm', kind: 'preview', wouldCostUsd: '3', quantities: { ...zero, rowsWritten: '3000000' } },
    ],
    days: [
      {
        day: '2026-11-19', read: true, wouldCostUsd: '8', liveWouldCostUsd: '5', previewWouldCostUsd: '3', quantities,
        wouldCostByDimension: { ...zero, rowsWritten: '7', requests: '1' },
        byApp: [
          { vertical: 'acme/crm', kind: 'live', wouldCostUsd: '5', wouldCostByDimension: { ...zero, rowsWritten: '4', requests: '1' } },
          { vertical: 'acme/crm', kind: 'preview', wouldCostUsd: '3', wouldCostByDimension: { ...zero, rowsWritten: '3' } },
        ],
      },
      { day: '2026-11-20', read: false, wouldCostUsd: null, liveWouldCostUsd: null, previewWouldCostUsd: null, quantities: null, byApp: [] },
    ],
  }));
  await render(true, new Map([['acme/crm', 'CRM']]));
  const section = container.querySelector('section[aria-label="Platform usage"]')!;
  expect(section.textContent).toContain('Not charged');
  expect(section.textContent).toContain('Would cost$8.00Charged $0.00');
  expect(section.textContent).toContain('CRM · preview');
  expect(section.querySelector('[data-gap="2026-11-20"]')).not.toBeNull();
  expect(section.textContent).not.toMatch(/markup|our cost/i);
  // A plane that did not count the scheduled wakes shows no such column, never a zero.
  expect(section.textContent).not.toContain('Scheduled wakes');

  // A bar explains itself: hovering it names the meters the day went on and the app behind it.
  const bar = section.querySelector('[data-day="2026-11-19"]')!;
  expect(bar.getAttribute('aria-label')).toBe('2026-11-19: would cost $8.00, mostly rows written');
  await act(async () => { bar.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  const detail = section.querySelector('[data-bar-detail="2026-11-19"]')!;
  expect([...detail.querySelectorAll('[data-meter]')].map((row) => row.textContent)).toEqual(['Rows written5M$7.0088%', 'Requests1M$1.0013%']);
  expect(detail.querySelector('[data-segment="acme/crm"]')?.textContent).toBe('CRM · mostly rows written$8.00100%');
  expect(detail.textContent).toContain('Rows written is 88% of this day.');
  await act(async () => { section.querySelector('[data-day="2026-11-20"]')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  expect(section.querySelector('[data-bar-detail="2026-11-20"]')?.textContent).toContain('Not read yet.');
});

it("shows the scheduled wakes the plane carved out of an app's rows, inside the same total", async () => {
  const quantities = { ...zero, rowsWritten: '1500000', scheduledWakes: '500000' };
  readPlatform.mockResolvedValue(platformReading({
    state: 'complete', readDays: 1, totalDays: 1, wouldCostUsd: '4', liveWouldCostUsd: '4', previewWouldCostUsd: '0', quantities, scheduledWakesCounted: true,
    apps: [{ vertical: 'acme/crm', kind: 'live', wouldCostUsd: '4', quantities }],
    days: [{
      day: '2026-11-19', read: true, wouldCostUsd: '4', liveWouldCostUsd: '4', previewWouldCostUsd: '0', quantities,
      wouldCostByDimension: { ...zero, rowsWritten: '3', scheduledWakes: '1' },
      byApp: [{ vertical: 'acme/crm', kind: 'live', wouldCostUsd: '4', wouldCostByDimension: { ...zero, rowsWritten: '3', scheduledWakes: '1' } }],
    }],
  }));
  await render(true, new Map([['acme/crm', 'CRM']]));
  const section = container.querySelector('section[aria-label="Platform usage"]')!;
  expect([...section.querySelectorAll('th')].map((th) => th.textContent)).toContain('Scheduled wakes');
  await act(async () => { section.querySelector('[data-day="2026-11-19"]')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  const detail = section.querySelector('[data-bar-detail="2026-11-19"]')!;
  expect([...detail.querySelectorAll('[data-meter]')].map((row) => row.textContent)).toEqual(['Rows written1.5M$3.0075%', 'Scheduled wakes500k rows$1.0025%']);
});

it('shows platform usage even when the metered read fails', async () => {
  readUsage.mockRejectedValue(new Error('metered read failed'));
  readPlatform.mockResolvedValue(platformReading({ state: 'empty', readDays: 30 }));
  await render();
  expect(container.textContent).toContain('Usage is unavailable. Try again later.');
  expect(container.querySelector('section[aria-label="Platform usage"]')?.textContent).toContain('No platform usage.');
});

const allowanceReading = (over: object) => ({
  month: '2026-12', readAt: '2026-12-09T10:00:00.000Z', allowanceUsd: '5', usedUsd: '1.25', remainingUsd: '3.75', overUsd: '0', lowerBound: true,
  platform: { usedUsd: '1', liveUsd: '0.75', previewUsd: '0.25', closedDays: 8, readDays: 8, through: '2026-12-08', state: 'complete', byDimension: zero, truncated: false },
  models: { usedUsd: '0.25', calls: 3, unpriced: 0, zeroRatedCalls: 0, until: '2026-12-09T10:00:00.000Z' },
  ...over,
});

it('shows no allowance where the plane has it switched off', async () => {
  await render();
  expect(readAllowance).toHaveBeenCalled();
  expect(container.querySelector('[aria-label="Free allowance"]')).toBeNull();
});

it("shows the month's usage against the free allowance as a lower bound, and what is left at most", async () => {
  readAllowance.mockResolvedValue(allowanceReading({}));
  await render();
  const section = container.querySelector('[aria-label="Free allowance"]');
  expect(section?.textContent).toContain('December 2026');
  expect(section?.textContent).toContain('≥ $1.25 of $5.00 free');
  expect(section?.textContent).toContain('$3.75 of the free allowance left at most.');
  // A partial count proves only that the month is within the allowance so far.
  expect(section?.textContent).toContain('Within the free allowance so far');
  expect(section?.textContent).toContain('previews $0.25, at cost');
  expect(section?.textContent).toContain('counted through Dec 8');
  expect(section?.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('25');
});

it('reads the allowance again once the UTC month has turned, on a page left open', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
    readAllowance.mockResolvedValue(allowanceReading({}));
    await render();
    expect(readAllowance).toHaveBeenCalledTimes(1);
    readAllowance.mockResolvedValue(allowanceReading({ month: '2027-01' }));
    await act(async () => { vi.advanceTimersByTime(60 * 60 * 1000); });
    expect(readAllowance).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[aria-label="Free allowance"]')?.textContent).toContain('January 2027');
  } finally {
    vi.useRealTimers();
  }
});

it('says how far over the free allowance a team is, and when usage over it is charged', async () => {
  readAllowance.mockResolvedValue(allowanceReading({ usedUsd: '7.3', remainingUsd: '0', overUsd: '2.3', lowerBound: false }));
  await render();
  const section = container.querySelector('[aria-label="Free allowance"]');
  expect(section?.textContent).toContain('Over the free allowance');
  expect(section?.textContent).toContain('$2.30 over the free allowance. Usage over the free allowance is charged monthly to the card on file, from January 2027. Nothing before that is charged.');
  expect(section?.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('100');
});

it.each([
  ['warns a team near the serving ceiling', { usedUsd: '42', servingCeiling: { ceilingUsd: '50', heldUntil: null } }, 'status', 'has used at least $42.00 of the $50.00 limit'],
  ['says a held team is paused and when it resumes', { usedUsd: '51', servingCeiling: { ceilingUsd: '50', heldUntil: '2027-01-01T00:00:00.000Z' } }, 'alert', 'resume on January 1'],
  ['says a paused team what is paused and how to lift it', { usedUsd: '5.5', backgroundPause: { pausedUntil: '2027-01-01T00:00:00.000Z' } }, 'alert', 'Background work and new builds are paused'],
] as const)('%s (D-88)', async (_, over, role, text) => {
  readAllowance.mockResolvedValue(allowanceReading(over));
  await render();
  const section = container.querySelector('[aria-label="Free allowance"]');
  expect(section?.querySelector(`[role="${role}"]`)?.textContent).toContain(text);
});

it('shows no pause notice when the pause is not set or the plane predates it', async () => {
  for (const over of [{}, { backgroundPause: { pausedUntil: null } }]) {
    readAllowance.mockResolvedValue(allowanceReading(over));
    await render();
    expect(container.querySelector('[aria-label="Free allowance"] [role="alert"]')).toBeNull();
  }
});

it('shows no ceiling banner to a team well under it', async () => {
  readAllowance.mockResolvedValue(allowanceReading({ servingCeiling: { ceilingUsd: '50', heldUntil: null } }));
  await render();
  const section = container.querySelector('[aria-label="Free allowance"]');
  expect(section?.querySelector('[role="alert"], [role="status"]')).toBeNull();
});

it('offers no card where the plane has cards switched off', async () => {
  await render();
  expect(cardApi.readBillingCard).toHaveBeenCalled();
  expect(container.querySelector('[aria-label="Card on file"]')).toBeNull();
});

it('sends a team with no card to the page that saves one, coming back to this page', async () => {
  cardApi.readBillingCard.mockResolvedValue({ hasCard: false });
  cardApi.addBillingCard.mockResolvedValue({ url: 'https://checkout.example.com/c/pay/cs_test_1', live: false });
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, href: 'http://localhost/acme-x1/billing', pathname: '/acme-x1/billing', assign });
  try {
    await render();
    const section = container.querySelector('[aria-label="Card on file"]');
    expect(section?.textContent).toContain('changes to this team are paused until a card is added');
    await act(async () => { (Array.from(section!.querySelectorAll('wa-button, button')).find((b) => b.textContent === 'Add a card') as HTMLElement).click(); });
    expect(cardApi.addBillingCard).toHaveBeenCalledWith({ returnPath: '/acme-x1/billing' });
    expect(assign).toHaveBeenCalledWith('https://checkout.example.com/c/pay/cs_test_1');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reads the card from Stripe at once on the way back from saving it, and drops the marker from the address', async () => {
  window.history.replaceState(null, '', '/acme-x1/billing?card=saved');
  cardApi.refreshBillingCard.mockResolvedValue({ saved: true, hasCard: true });
  try {
    await render();
    expect(cardApi.refreshBillingCard).toHaveBeenCalledTimes(1);
    // The stored read has not caught up yet (no card): Stripe's word stands.
    expect(cardApi.readBillingCard).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
    const section = container.querySelector('[aria-label="Card on file"]');
    expect(section?.textContent).toContain('Card on file');
    expect(Array.from(section!.querySelectorAll('wa-button, button')).map((b) => b.textContent)).toContain('Manage card');
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('keeps a mark the stored read carries on the way back from saving a card (D-88 amendment)', async () => {
  window.history.replaceState(null, '', '/acme-x1/billing?card=saved');
  cardApi.refreshBillingCard.mockResolvedValue({ saved: true, hasCard: true });
  cardApi.readBillingCard.mockResolvedValue({ hasCard: false, notBilled: { until: null } });
  try {
    await render();
    const section = container.querySelector('[aria-label="Card on file"]');
    expect(section?.textContent).toContain('This team is not billed');
    expect(Array.from(section!.querySelectorAll('wa-button, button')).map((b) => b.textContent)).toEqual(['Manage card']);
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('tells a team staff marked not billed, asks for no card and shows no charge (D-88 amendment)', async () => {
  // The mark ends on 5 January: it covers January whole, since it is read by UTC month.
  readAllowance.mockResolvedValue(allowanceReading({ usedUsd: '7.3', remainingUsd: '0', overUsd: '2.3', lowerBound: false, notBilled: { until: '2027-01-05T12:00:00.000Z' } }));
  cardApi.readBillingCard.mockResolvedValue({ hasCard: false, notBilled: { until: '2027-01-05T12:00:00.000Z' } });
  await render();
  expect(container.textContent).not.toContain('charged monthly to the card on file');
  const allowance = container.querySelector('[aria-label="Free allowance"]');
  expect(allowance?.querySelector('[role="status"]')?.textContent).toContain('This team is not billed.');
  expect(allowance?.textContent).toContain('This team is not billed, so none of it is charged.');
  expect(allowance?.textContent).not.toContain('charged monthly to the card on file');
  const card = container.querySelector('[aria-label="Card on file"]');
  expect(card?.textContent).toContain('This team is not billed');
  expect(allowance?.textContent).toContain('through January 2027');
  expect(card?.textContent).toContain('through January 2027');
  // A mark is not a card: one may still be added, for a second team, and nothing asks for it.
  expect(card?.textContent).toContain('A card is optional');
  expect(Array.from(card!.querySelectorAll('wa-button, button')).map((b) => b.textContent)).toEqual(['Add a card']);
});
