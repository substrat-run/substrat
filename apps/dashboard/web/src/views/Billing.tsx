import { useEffect, useState } from 'react';
import { Page } from '../components/layout';
import { Allowance } from '../components/Allowance';
import { PaymentCard } from '../components/PaymentCard';
import { PlatformUsage } from '../components/PlatformUsage';
import { UsageChart } from '../components/UsageChart';
import { card, PageTitle, Pill, type PillKind } from '../components/ui';
import { isApiError, teamApi } from '../lib/api';
import { shortBytes, shortNumber, verticalLabel, type VerticalNames } from '../lib/usage-days';
import { isExactUsageFigure, type UsageScalar } from '../lib/usage-precision';

type Usage = Awaited<ReturnType<ReturnType<typeof teamApi>['readMeteredUsage']>>;
type UsageResult = { teamId: string; usage: Usage | null; error: 'forbidden' | 'unavailable' | null };
const number = (value: number) => new Intl.NumberFormat('en-US').format(value);
const minutes = (ms: number) => `${number(Math.ceil(ms / 60_000))} min`;
/** A plane's decimal dollar string, for display only: the plane did the arithmetic. */
const usd = (amount: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(amount));
const reviewCount = (n: number) => `${number(n)} ${n === 1 ? 'review' : 'reviews'}`;
const date = (value: string | null) => value ? value.slice(0, 10) : 'not available';
const exclusions: Record<string, string> = { attachments: 'attachment files', 'tenant-stores': 'per-tenant databases', lake: 'event history in the lake' };
const storageStates = new Set(['unavailable', 'empty', 'not-sampled', 'complete', 'partial', 'stale', 'failing', 'truncated']);
const requestStates = new Set(['unavailable', 'empty', 'complete', 'partial', 'truncated']);
const modelStates = new Set(['unavailable', 'empty', 'complete', 'truncated']);
const scalarLabel = (value: UsageScalar): string => value === undefined ? 'absent' : value === null ? 'null' : value === '' ? 'empty' : typeof value === 'string' && value.trim() === '' ? 'blank' : String(value);
const knownCoverage = (state: UsageScalar, known: Set<string>) => typeof state === 'string' && known.has(state);
const coverage = (state: UsageScalar, known: Set<string>) => knownCoverage(state, known) ? state : `unknown (${scalarLabel(state)})`;
const reasonLabel = (reason: UsageScalar) => reason === null || reason === undefined ? '' : ` · other truncation reason (${reason === '' || typeof reason === 'string' && reason.trim() === '' ? 'limited' : scalarLabel(reason)})`;
const oddTruncationLabel = (truncated: UsageScalar) => truncated === true || truncated === false ? '' : ` Truncation status: unknown (${scalarLabel(truncated)}).`;
const oddEstimateLabel = (estimated: UsageScalar) => estimated === true || estimated === false ? '' : ` Reported estimate status: unknown (${scalarLabel(estimated)}).`;

function Tile({ label, value, caption, badge, kind }: { label: string; value: string; caption: string; badge: string; kind: PillKind }) {
  return (
    <div style={{ flex: '1 1 200px', boxSizing: 'border-box', padding: '18px 20px' }}>
      <div style={{ fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>{label}</div>
      <div style={{ marginTop: 6, fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 500, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>{value}</div>
      <div style={{ margin: '4px 0 8px', fontSize: 12.5, color: 'var(--text-secondary)' }}>{caption}</div>
      <Pill kind={kind}>{badge}</Pill>
    </div>
  );
}

/** The three figures at a glance. The sentences behind each sit under Meter details. */
function UsageSummary({ usage }: { usage: Usage }) {
  const { storage, requests, models, builds, reviews } = usage;
  const storageExact = isExactUsageFigure({ truncated: storage.lowerBound, reason: storage.truncatedReason, coverage: storage.state, estimated: storage.estimated, complete: storage.basis === 'scope-databases' && storage.sampled === storage.total && storage.failing === 0 });
  const tokens = models.inputTokens === null || models.outputTokens === null ? null : models.inputTokens + models.outputTokens;
  const tokensExact = isExactUsageFigure({ truncated: models.lowerBound, reason: models.truncatedReason, coverage: models.state, estimated: models.estimated, complete: models.calls !== null && models.reportedCalls === models.calls });
  const figure = (value: string | null, exact: boolean) => value === null ? 'Not available' : `${exact ? '' : '≥ '}${value}`;
  return (
    <section aria-label="Usage summary" style={{ ...card, display: 'flex', flexWrap: 'wrap' }}>
      <Tile
        label="Requests"
        value={figure(requests.requests === null ? null : shortNumber(requests.requests), requests.lowerBound === false)}
        caption={`${requests.coveredDays} of ${requests.totalDays} days covered`}
        badge="Estimated"
        kind="warning"
      />
      <Tile
        label="Model tokens"
        value={figure(tokens === null ? null : shortNumber(tokens), tokensExact)}
        caption={models.calls === null ? 'No calls recorded' : `${number(models.reportedCalls)} of ${number(models.calls)} calls reported usage`}
        badge="As reported"
        kind="info"
      />
      <Tile
        label="Stored"
        value={figure(storage.bytes === null ? null : shortBytes(storage.bytes), storageExact)}
        caption={`${storage.sampled} of ${storage.total} scopes sampled`}
        badge={storageExact ? 'Sampled' : 'Lower bound'}
        kind={storageExact ? 'success' : 'warning'}
      />
      {builds && (
        <Tile
          label="Build time"
          value={builds.ms === null ? builds.state === 'empty' ? '0 min' : 'Not available' : `${builds.lowerBound === false ? '' : '≥ '}${minutes(builds.ms)}`}
          caption={builds.builds === null ? 'No builds recorded' : `${number(builds.builds)} successful ${builds.builds === 1 ? 'build' : 'builds'}`}
          badge="Measured"
          kind="info"
        />
      )}
      {reviews && reviews.calls !== null && reviews.chargedUsd !== null && reviews.wouldCostUsd !== null && (
        <Tile
          label="Code reviews"
          value={`${reviews.lowerBound === false ? '' : '≥ '}${usd(reviews.chargedUsd)}`}
          caption={reviews.lowerBound === false
            ? `${reviewCount(reviews.calls)} · would cost ${usd(reviews.wouldCostUsd)}`
            : `≥ ${reviewCount(reviews.calls)} · would cost ≥ ${usd(reviews.wouldCostUsd)}`}
          badge={reviews.zeroRated ? 'Free in preview' : 'Charged'}
          kind={reviews.zeroRated ? 'success' : 'info'}
        />
      )}
    </section>
  );
}

function UsageCards({ usage, names }: { usage: Usage; names: VerticalNames }) {
  const storage = usage.storage;
  const requests = usage.requests;
  const models = usage.models;
  const storageLowerBound = !isExactUsageFigure({ truncated: storage.lowerBound, reason: storage.truncatedReason, coverage: storage.state, estimated: storage.estimated, complete: storage.basis === 'scope-databases' && storage.sampled === storage.total && storage.failing === 0 });
  const requestsLowerBound = !isExactUsageFigure({ truncated: requests.lowerBound, reason: requests.truncatedReason, coverage: requests.state, estimated: requests.estimated, complete: requests.coveredDays === requests.totalDays });
  const modelsLowerBound = !isExactUsageFigure({ truncated: models.lowerBound, reason: models.truncatedReason, coverage: models.state, estimated: models.estimated });
  const modelTokensLowerBound = !isExactUsageFigure({ truncated: models.lowerBound, reason: models.truncatedReason, coverage: models.state, estimated: models.estimated, complete: models.calls !== null && models.reportedCalls === models.calls });
  const section = { ...card, padding: 20, marginTop: 12 };
  return (
    <>
      <div style={section}>
        <h3>Stored bytes</h3>
        <p>{storage.bytes === null ? storage.state === 'empty' ? 'No scope database storage recorded.' : 'not available' : `${storageLowerBound ? 'At least ' : ''}${number(storage.bytes)} bytes`}</p>
        <p>Coverage: {storage.state === 'unavailable' ? 'not available' : `${storage.sampled} of ${storageLowerBound ? 'at least ' : ''}${storage.total} scopes sampled · ${coverage(storage.state, storageStates)}`}{storage.failing > 0 ? ` · ${storage.failing} latest reads failed` : ''}{storage.truncatedReason === 'scope-cap' ? ' Scope scan capped at 500; this is a lower bound.' : reasonLabel(storage.truncatedReason)}{oddTruncationLabel(storage.lowerBound)}{storage.basis !== 'scope-databases' ? ` Basis unknown (${scalarLabel(storage.basis)}).` : ''}</p>
        <p>Estimate: {storage.estimated === false && !storageLowerBound ? 'no; scope database samples only' : 'unknown or estimated; treat this figure as an estimate'}.{oddEstimateLabel(storage.estimated)} Freshness: oldest sample {date(storage.oldestReadAt)}.</p>
        <p>{storage.state === 'unavailable' ? 'Storage exclusions are not available.' : `Excludes ${storage.excluded.map((item) => typeof item === 'string' ? exclusions[item] ?? `other (${scalarLabel(item)})` : `other (${scalarLabel(item)})`).join(', ') || 'none'}.`} Storage day rows are kept {usage.retention.storageMonths} months.</p>
      </div>
      <div style={section}>
        <h3>Router requests</h3>
        <p>{requests.requests === null ? requests.state === 'empty' ? 'No requests recorded in covered days.' : 'not available' : `${requestsLowerBound ? 'At least ' : ''}${number(requests.requests)} ${requests.estimated === false && !requestsLowerBound ? 'request counts' : 'estimated request counts'} from stored rows`}</p>
        <p>Coverage: {requests.coveredDays} of {requests.totalDays} closed UTC days ({requests.sinceDay} to {requests.untilDay}) · {coverage(requests.state, requestStates)}{reasonLabel(requests.truncatedReason)}{oddTruncationLabel(requests.lowerBound)}.</p>
        <p>Estimate: {requests.estimated === true && knownCoverage(requests.state, requestStates) ? 'yes, estimated from sampled router datapoints' : requests.estimated === false && !requestsLowerBound ? 'no; stored request counts as reported' : 'unknown; treat this figure as an estimate'}{requestsLowerBound ? '; this lower bound is over stored estimates, not exact traffic' : ''}.{oddEstimateLabel(requests.estimated)} Freshness: last rollup {date(requests.lastReadAt)}.</p>
        {requests.byVertical.length > 0 && <ul>{requests.byVertical.map((row) => <li key={row.vertical ?? 'unresolved'}>{verticalLabel(names, row.vertical)}: {requestsLowerBound ? 'at least ' : ''}{number(row.requests)} {requests.estimated === false && !requestsLowerBound ? 'requests' : 'estimated requests'}</li>)}</ul>}
        {requests.breakdownTruncated && <p>App breakdown truncated to 50 entries.</p>}
        <p>{usage.retention.requestMonths === null ? 'Request rollup retained as persisted; no pruning horizon is configured.' : `Request rollup kept ${usage.retention.requestMonths} months.`}</p>
      </div>
      <div style={section}>
        <h3>Model usage</h3>
        <p>{models.calls === null ? models.state === 'empty' ? 'No model usage recorded in this window.' : 'not available' : `${modelsLowerBound ? 'At least ' : ''}${number(models.calls)} recorded calls`}</p>
        {models.calls !== null && <p>{models.reportedCalls} of {models.calls} calls reported usage</p>}
        <p>{models.inputTokens === null || models.outputTokens === null ? models.reportedCalls === 0 && models.calls !== null ? 'Tokens not reported' : 'Token totals not available' : `${modelTokensLowerBound ? 'At least ' : ''}${number(models.inputTokens)} input and ${number(models.outputTokens)} output tokens as reported`}</p>
        <p>Coverage: recorded model-usage lines from {date(models.since)} to {date(models.until)} · {coverage(models.state, modelStates)}{modelsLowerBound ? `; lower bound from available lines, oldest included ${date(models.oldestRecordedAt)}` : ''}{models.truncatedReason === 'time-budget' ? '; stopped at the read time budget' : models.truncatedReason === 'page-cap' ? '; page cap reached' : reasonLabel(models.truncatedReason)}{oddTruncationLabel(models.lowerBound)}. Calls without a recorded line are not represented.</p>
        <p>Estimate: {models.estimated === false && !modelsLowerBound ? 'no; tokens are as reported by providers' : 'unknown or estimated; treat this figure as an estimate'}.{oddEstimateLabel(models.estimated)} Freshness: last recorded line {date(models.newestRecordedAt)}.</p>
        {models.byVerticalModel.length > 0 && <ul>{models.byVerticalModel.map((row) => {
          const rowTokensLowerBound = !isExactUsageFigure({ truncated: models.lowerBound, reason: models.truncatedReason, coverage: models.state, estimated: models.estimated, complete: row.reportedCalls === row.calls });
          const tokens = row.inputTokens === null || row.outputTokens === null
            ? row.reportedCalls === 0 ? 'tokens not reported' : 'token totals not available'
            : `${rowTokensLowerBound ? 'at least ' : ''}${number(row.inputTokens)} input and ${number(row.outputTokens)} output tokens as reported`;
          return <li key={`${row.vertical}:${row.model}`}>{verticalLabel(names, row.vertical)} · {row.model}: {modelsLowerBound ? 'at least ' : ''}{number(row.calls)} calls; {row.reportedCalls} of {row.calls} calls reported usage, {tokens}</li>;
        })}</ul>}
        {models.breakdownTruncated && <p>App and model breakdown truncated to 50 entries.</p>}
        <p>Model usage records are kept {usage.retention.modelDays} days.</p>
      </div>
      {usage.builds && (
        <div style={section}>
          <h3>Build time</h3>
          <p>{usage.builds.ms === null ? usage.builds.state === 'empty' ? 'No successful builds recorded in this window.' : 'not available' : `${usage.builds.lowerBound === false ? '' : 'At least '}${minutes(usage.builds.ms)} across ${number(usage.builds.builds ?? 0)} successful builds`}</p>
          <p>Counts hosted builds that produced a release, from leaving the queue to the release being collected. Queue time and failed builds are not counted.</p>
          {usage.builds.byVertical.length > 0 && <ul>{usage.builds.byVertical.map((row) => <li key={row.vertical}>{verticalLabel(names, row.vertical)}: {minutes(row.ms)} across {number(row.builds)} builds</li>)}</ul>}
          {usage.builds.breakdownTruncated && <p>App breakdown truncated to 50 entries.</p>}
        </div>
      )}
      {usage.reviews && (
        <div style={section}>
          <h3>Code reviews</h3>
          <p>{usage.reviews.calls === null ? usage.reviews.state === 'empty' ? 'No code reviews recorded in this window.' : 'not available' : `${usage.reviews.lowerBound === false ? '' : 'At least '}${reviewCount(usage.reviews.calls)}, ${usage.reviews.inputTokens === null || usage.reviews.outputTokens === null ? 'tokens not reported' : `${usage.reviews.lowerBound === false ? '' : 'at least '}${number(usage.reviews.inputTokens)} input and ${number(usage.reviews.outputTokens)} output tokens as reported`}`}</p>
          {usage.reviews.wouldCostUsd !== null && usage.reviews.chargedUsd !== null && (
            <p>Would cost {usage.reviews.lowerBound === false ? '' : 'at least '}{usd(usage.reviews.wouldCostUsd)} at the platform's rate; charged {usage.reviews.lowerBound === false ? '' : 'at least '}{usd(usage.reviews.chargedUsd)}.{usage.reviews.zeroRated ? ' Code reviews are free while the reviewer is in preview, so you can see what they cost before you are charged.' : ''}</p>
          )}
          {usage.reviews.unpriced > 0 && <p>{reviewCount(usage.reviews.unpriced)} ran on a model with no price and {usage.reviews.unpriced === 1 ? 'is' : 'are'} not counted in the cost.</p>}
          <p>Coverage: reviews from {date(usage.reviews.since)} to {date(usage.reviews.until)} · {coverage(usage.reviews.state, modelStates)}{usage.reviews.lowerBound === false ? '' : '; read capped, so every figure here is a lower bound'}.</p>
        </div>
      )}
    </>
  );
}

/** The team's persisted usage, per vertical by name; no payments. Code reviews and platform usage show what they would cost. */
export function Billing({ teamId, canRead, names }: { teamId: string; canRead: boolean; names: VerticalNames }) {
  const [usageResult, setUsageResult] = useState<UsageResult | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let current = true;
    setUsageResult(null);
    void teamApi(teamId).readMeteredUsage().then(
      (usage) => { if (current) setUsageResult({ teamId, usage, error: null }); },
      (error: unknown) => {
        if (current) setUsageResult({ teamId, usage: null, error: isApiError(error) && error.status === 403 ? 'forbidden' : 'unavailable' });
      },
    );
    return () => { current = false; };
  }, [teamId, canRead]);

  const shownUsage = usageResult?.teamId === teamId ? usageResult : null;
  const refused = !canRead || shownUsage?.error === 'forbidden';
  return (
    <Page maxWidth={960}>
      <PageTitle title="Billing" subtitle="What this team has used over the last 30 closed days. Usage over the free allowance is charged monthly to the card on file, from January 2027. Nothing before that is charged." />
      {/* D-88: its own read, shown only where the plane answers it; a failed metered read does not hide it. */}
      {!refused && <Allowance teamId={teamId} />}
      {!refused && <PaymentCard teamId={teamId} />}
      {refused ? (
        <div role="status" style={{ ...card, padding: 20 }}>Ask a team owner or admin to view usage.</div>
      ) : !shownUsage ? (
        <div role="status" style={{ ...card, padding: 20 }}>Loading usage…</div>
      ) : shownUsage.error === 'unavailable' || !shownUsage.usage ? (
        <div role="status" style={{ ...card, padding: 20 }}>Usage is unavailable. Try again later.</div>
      ) : (
        <>
          <UsageSummary usage={shownUsage.usage} />
          <UsageChart days={shownUsage.usage.days} names={names} />
          <details style={{ marginTop: 12 }}>
            <summary style={{ cursor: 'pointer', fontSize: 13, color: 'var(--text-secondary)' }}>Meter details</summary>
            <UsageCards usage={shownUsage.usage} names={names} />
          </details>
        </>
      )}
      {/* Its own read with its own states: a failed metered read does not hide it. */}
      {!refused && <PlatformUsage teamId={teamId} names={names} />}
    </Page>
  );
}
