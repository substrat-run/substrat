import { useEffect, useState } from 'react';
import { isApiError, teamApi } from '../lib/api';
import { card, Pill } from './ui';

type Reading = Awaited<ReturnType<ReturnType<typeof teamApi>['readBillingAllowance']>>;
type Result = { teamId: string; reading: Reading | null; error: 'absent' | 'unavailable' | null };

/** The plane's decimal dollar string, for display only: the plane did the arithmetic. */
const usd = (amount: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(amount));
const monthName = (month: string) => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
/** The current UTC month, `YYYY-MM`: the default month the plane answers for. */
const utcMonth = () => new Date().toISOString().slice(0, 7);
const dateName = (instant: string) => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(instant));
/** The last month a mark's end still covers: the mark is read by whole UTC months, so its end's month is not billed to its last day. */
export const coveredThrough = (until: string) => monthName(new Date(until).toISOString().slice(0, 7));
const dayName = (day: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

/**
 * D-88: this month's usage at the platform's price against the team's free allowance. A plane that answers 501 (it keeps no cost
 * rollup or markup schedule) shows nothing, so Billing reads as before. Usage over the allowance is charged monthly from January 2027 (D-88).
 */
export function Allowance({ teamId }: { teamId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  // A page left open across a month's end reads the new month. An hourly check, rather than one
  // timer to the boundary, since a timer past 24.8 days fires at once.
  const [month, setMonth] = useState(utcMonth);
  useEffect(() => {
    const timer = setInterval(() => setMonth(utcMonth()), 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let current = true;
    void teamApi(teamId).readBillingAllowance({}).then(
      (reading) => { if (current) setResult({ teamId, reading, error: null }); },
      (error: unknown) => {
        if (current) setResult({ teamId, reading: null, error: isApiError(error) && error.status === 501 ? 'absent' : 'unavailable' });
      },
    );
    return () => { current = false; };
  }, [teamId, month]);

  const shown = result?.teamId === teamId ? result : null;
  if (shown?.error === 'absent') return null;
  const section = { ...card, padding: 20, marginBottom: 12 };
  if (!shown) return <section aria-label="Free allowance" style={section}><div role="status">Loading this month's usage…</div></section>;
  const reading = shown.reading;
  if (!reading) return <section aria-label="Free allowance" style={section}><div role="status">This month's usage is unavailable. Try again later.</div></section>;

  const atLeast = reading.lowerBound ? 'at least ' : '';
  const allowance = reading.allowanceUsd;
  const over = allowance !== null && reading.overUsd !== null && Number(reading.overUsd) > 0;
  const share = allowance === null || Number(allowance) === 0 ? 0 : Math.min(1, Number(reading.usedUsd) / Number(allowance));
  const through = reading.platform.through;
  // D-88's serving ceiling: a team with no card stops serving at it, until a card or the month's turn.
  const ceiling = reading.servingCeiling;
  // D-88 amendment (2026-12-24): staff marked this team, or the team paying for it, not billed. Nothing is
  // charged and nothing is paused for it; usage is still counted and shown.
  const notBilled = reading.notBilled;
  const nearCeiling = notBilled === undefined && ceiling !== undefined && ceiling.heldUntil === null && Number(reading.usedUsd) >= 0.8 * Number(ceiling.ceilingUsd);
  return (
    <section aria-label="Free allowance" style={section}>
      {notBilled && (
        <div role="status" style={{ ...card, padding: 12, marginBottom: 12 }}>
          <strong>This team is not billed.</strong> Nothing is charged for its usage and no card is needed
          {notBilled.until ? `, through ${coveredThrough(notBilled.until)}` : ''}. Usage is still counted below.
        </div>
      )}
      {ceiling?.heldUntil && (
        <div role="alert" style={{ ...card, padding: 12, marginBottom: 12, borderColor: 'var(--status-danger-fg)' }}>
          <strong>Your apps are paused.</strong> This month reached the {usd(ceiling.ceilingUsd)} limit for teams with no card
          on file. Add a card and they resume within about five minutes, or they resume on {dateName(ceiling.heldUntil)}.
        </div>
      )}
      {reading.backgroundPause?.pausedUntil && (
        <div role="alert" style={{ ...card, padding: 12, marginBottom: 12, borderColor: 'var(--status-warning-fg)' }}>
          <strong>Background work and new builds are paused.</strong> This month reached the free allowance and this team has no card
          on file. Your apps still answer reads and nothing is deleted. Add a card (see Card on file below) and the pause is lifted,
          or it lifts on {dateName(reading.backgroundPause.pausedUntil)}.
        </div>
      )}
      {nearCeiling && (
        <div role="status" style={{ ...card, padding: 12, marginBottom: 12, borderColor: 'var(--status-warning-fg)' }}>
          This month has used {atLeast}{usd(reading.usedUsd)} of the {usd(ceiling.ceilingUsd)} limit for teams with no card on file.
          At the limit your apps stop serving until a card is added or the month turns.
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>{monthName(reading.month)}</h3>
        {notBilled ? <Pill kind="neutral">Not billed</Pill> : allowance !== null && (over
          ? <Pill kind="warning">Over the free allowance</Pill>
          // A partial count cannot prove the month stays within it, only that it has so far.
          : <Pill kind="success">{reading.lowerBound ? 'Within the free allowance so far' : 'Within the free allowance'}</Pill>)}
      </div>
      <p style={{ margin: '10px 0 6px', fontFamily: 'var(--font-mono)', fontSize: 22 }}>
        {reading.lowerBound ? '≥ ' : ''}{usd(reading.usedUsd)}
        {allowance !== null && <span style={{ fontSize: 14, color: 'var(--text-secondary)' }}> of {usd(allowance)} free</span>}
      </p>
      {allowance !== null && (
        <div
          role="meter"
          aria-label="Share of the free allowance used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
          style={{ height: 6, borderRadius: 3, background: 'var(--surface-inset)', overflow: 'hidden' }}
        >
          <div style={{ width: `${share * 100}%`, height: '100%', background: over ? 'var(--status-warning-fg)' : 'var(--brand-500)' }} />
        </div>
      )}
      <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
        {allowance === null
          ? 'No free allowance applies to this month.'
          : over && notBilled
            ? `${usd(reading.overUsd!)} over the free allowance${reading.lowerBound ? ' so far' : ''}. This team is not billed, so none of it is charged.`
          : over
            ? `${usd(reading.overUsd!)} over the free allowance${reading.lowerBound ? ' so far' : ''}. Usage over the free allowance is charged monthly to the card on file, from January 2027. Nothing before that is charged.`
            : `${usd(reading.remainingUsd!)} of the free allowance left${reading.lowerBound ? ' at most' : ''}.`}
        {' '}Apps {atLeast}{usd(reading.platform.usedUsd)}{Number(reading.platform.previewUsd) > 0 ? ` (previews ${usd(reading.platform.previewUsd)}, at cost)` : ''} · models {usd(reading.models.usedUsd)}.
      </p>
      <p style={{ fontSize: 12.5, color: 'var(--text-tertiary)', margin: 0 }}>
        {through === null ? 'No day of app usage has been counted yet this month.' : `App usage is counted through ${dayName(through)}; a day is added once it has ended.`}
        {reading.models.unpriced > 0 ? ` ${reading.models.unpriced} model ${reading.models.unpriced === 1 ? 'call has' : 'calls have'} no price and ${reading.models.unpriced === 1 ? 'is' : 'are'} not counted.` : ''}
        {' '}The free allowance renews on the first of each month (UTC).
      </p>
    </section>
  );
}
