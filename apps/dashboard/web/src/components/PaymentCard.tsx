import { useEffect, useState } from 'react';
import { Button } from '@substrat-run/ui/wa';
import { isApiError, teamApi } from '../lib/api';
import { coveredThrough } from './Allowance';
import { card, Pill } from './ui';

type Result = { teamId: string; hasCard: boolean | null; notBilled?: { until: string | null }; error: 'absent' | 'unavailable' | null };

/** The query a return from Stripe's card page carries (the worker sets it on the success URL). */
const RETURNED = 'card';

/**
 * D-88: the team's card on file. "Add a card" sends the person to Stripe's page that saves one, and
 * "Manage card" to the portal where it is replaced or removed; the card is kept by Stripe, never here.
 * On the way back from a saved card the standing is read from Stripe at once, so the page does not wait
 * for the webhook. A plane with cards switched off (501) shows nothing.
 */
export function PaymentCard({ teamId }: { teamId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  // A mark covers whole UTC months, so a page left open across a month's end reads the standing again,
  // as the allowance does: the mark may not cover the new month.
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  useEffect(() => {
    const timer = setInterval(() => setMonth(new Date().toISOString().slice(0, 7)), 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, []);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const api = teamApi(teamId);
    const url = new URL(window.location.href);
    const returned = url.searchParams.get(RETURNED) === 'saved';
    if (returned) {
      url.searchParams.delete(RETURNED);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
    const read: Promise<{ hasCard: boolean; notBilled?: { until: string | null } }> = returned
      ? // Stripe's word on the card stands even before the webhook lands; the read carries the rest (the mark).
        api.refreshBillingCard().then((r) =>
          api.readBillingCard().then(
            (c) => ({ ...c, hasCard: r.hasCard || c.hasCard }),
            (error: unknown) => (r.hasCard ? { hasCard: true } : Promise.reject(error)),
          ),
        )
      : api.readBillingCard();
    void read.then(
      ({ hasCard, notBilled }) => { if (current) setResult({ teamId, hasCard, notBilled, error: null }); },
      (error: unknown) => {
        if (current) setResult({ teamId, hasCard: null, error: isApiError(error) && error.status === 501 ? 'absent' : 'unavailable' });
      },
    );
    return () => { current = false; };
  }, [teamId, month]);

  const open = (to: 'add' | 'manage') => {
    setOpening(true);
    setFailed(null);
    const returnPath = window.location.pathname;
    const api = teamApi(teamId);
    const opened = to === 'add' ? api.addBillingCard({ returnPath }) : api.manageBillingCard({ returnPath });
    void opened.then(
      ({ url }) => { window.location.assign(url); },
      (error: unknown) => {
        setOpening(false);
        setFailed(isApiError(error) && error.status === 503 ? 'Cards cannot be added right now. Try again later.' : 'The card page did not open. Try again.');
      },
    );
  };

  const shown = result?.teamId === teamId ? result : null;
  if (shown?.error === 'absent') return null;
  const section = { ...card, padding: 20, marginBottom: 12 };
  if (!shown) return <section aria-label="Card on file" style={section}><div role="status">Loading the card on file…</div></section>;
  if (shown.error === 'unavailable' || shown.hasCard === null) {
    return <section aria-label="Card on file" style={section}><div role="status">The card on file is unavailable. Try again later.</div></section>;
  }
  // D-88 amendment (2026-12-24): a team staff marked not billed is asked for no card and charged nothing,
  // even with one on file. A card already saved stays manageable, and one may still be added: a mark is not
  // a card, so a person whose teams are all marked needs one to create another team.
  if (shown.notBilled) {
    return (
      <section aria-label="Card on file" style={section}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>This team is not billed</h3>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
              No card is needed and nothing is charged{shown.notBilled.until ? ` through ${coveredThrough(shown.notBilled.until)}` : ''}, even with a card on file. Changes are never paused for it.
              {!shown.hasCard && ' A card is optional; it is needed only to create another team.'}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Pill kind="neutral">Not billed</Pill>
            <Button variant="ghost" disabled={opening} onClick={() => open(shown.hasCard ? 'manage' : 'add')}>
              {shown.hasCard ? 'Manage card' : 'Add a card'}
            </Button>
          </div>
        </div>
        {failed && <div role="alert" style={{ marginTop: 10, fontSize: 13, color: 'var(--danger-text, var(--text-secondary))' }}>{failed}</div>}
      </section>
    );
  }
  return (
    <section aria-label="Card on file" style={section}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0 }}>Card on file</h3>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            {shown.hasCard
              ? 'Changes past the free allowance are not paused. Stripe keeps the card. Usage over the free allowance is charged monthly to the card on file, from January 2027. Nothing before that is charged.'
              : 'Past the free allowance, changes to this team are paused until a card is added. Running apps keep serving up to the limit for teams with no card.'}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {shown.hasCard ? <Pill kind="success">Card on file</Pill> : <Pill kind="neutral">No card</Pill>}
          <Button variant={shown.hasCard ? 'ghost' : undefined} disabled={opening} onClick={() => open(shown.hasCard ? 'manage' : 'add')}>
            {shown.hasCard ? 'Manage card' : 'Add a card'}
          </Button>
        </div>
      </div>
      {failed && <div role="alert" style={{ marginTop: 10, fontSize: 13, color: 'var(--danger-text, var(--text-secondary))' }}>{failed}</div>}
    </section>
  );
}
