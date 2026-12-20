import { useEffect, useState } from 'react';
import { Button, Input } from '@substrat-run/ui/wa';
import { raiseUntilProblem } from '@substrat-run/contracts';
import { teamApi, isApiError, type AppRow } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { card, Eyebrow } from '../components/ui';
import { bytesOfGb, endOf, lastDayProblem, raiseDays, sizeOf, untilOfLastDay } from '../lib/model-budget';

/**
 * An app's daily model budget (D-101), on its overview: the bytes a day the app's stores may send to a
 * model, which the team pays for. It shows today's figure and where it comes from (a raise, the
 * standing figure platform staff set, or the platform's default, named with its size), the raise in
 * force and when it ends, a form to set a raise through a day at most seven days ahead, and a button
 * that ends the raise in force now. A new raise replaces the one in force. Owner and admin only: the
 * dashboard scope refuses anyone else, and this only decides what to draw.
 */

type Budget = Awaited<ReturnType<ReturnType<typeof teamApi>['readAppModelBudget']>>;

const MOCK_BUDGET: Budget = { bytesPerDay: null, standing: null, raise: null, default: 4_000_000_000 };

/** The figure that holds once no raise does: the standing figure, else the platform's default. */
const afterRaise = (b: Budget) => (b.standing !== null ? `${sizeOf(b.standing)} a day` : `the platform’s default (${sizeOf(b.default)} a day)`);

export function ModelBudgetCard({ teamId, app, canManage }: { teamId: string; app: AppRow; canManage: boolean }) {
  const [budget, setBudget] = useState<Budget | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [gb, setGb] = useState('');
  const [lastDay, setLastDay] = useState(() => raiseDays(new Date()).last);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!canManage) return;
    if (DEV_MOCK) {
      setBudget(MOCK_BUDGET);
      return;
    }
    let live = true;
    setLoadErr(null);
    teamApi(teamId)
      .readAppModelBudget({ scopeId: app.app_scope_id })
      .then((b) => live && setBudget(b))
      .catch((e) => live && setLoadErr(isApiError(e) ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, canManage, nonce]);

  // A member's role cannot read or raise the budget, so the card is not drawn for them.
  if (!canManage) return null;

  /** One write to the plane, and the note it leaves when it lands. */
  const write = async (send: () => Promise<Budget>, noteOf: (after: Budget) => string) => {
    setBusy(true);
    setFailure(null);
    try {
      const after = await send();
      setBudget(after);
      setGb('');
      setNote(noteOf(after));
    } catch (e) {
      // The plane's own sentence, as it wrote it: a raise ending too far ahead, or a figure it refused.
      setFailure(isApiError(e) ? e.message : String(e));
    }
    setBusy(false);
  };

  const raise = async () => {
    if (busy) return;
    setNote(null);
    const bytesPerDay = bytesOfGb(gb);
    if (bytesPerDay === null) {
      setFailure('Give the budget as a number of gigabytes a day, above zero.');
      return;
    }
    const now = new Date();
    const dayProblem = lastDayProblem(lastDay, now);
    const until = untilOfLastDay(lastDay);
    const problem = dayProblem ?? raiseUntilProblem(until, now);
    if (problem) {
      setFailure(problem);
      return;
    }
    await write(
      async () =>
        DEV_MOCK
          ? { ...(budget ?? MOCK_BUDGET), bytesPerDay, raise: { bytesPerDay, until } }
          : teamApi(teamId).raiseAppModelBudget({ scopeId: app.app_scope_id, bytesPerDay, until }),
      // "Set", not "raised": a raise may also set the figure below the one it replaces.
      () => `Set to ${sizeOf(bytesPerDay)} a day until ${endOf(until)}. The exit takes it up within five minutes.`,
    );
  };

  const endRaise = async () => {
    if (busy) return;
    setNote(null);
    await write(
      async () =>
        DEV_MOCK
          ? { ...(budget ?? MOCK_BUDGET), bytesPerDay: budget?.standing ?? null, raise: null }
          : teamApi(teamId).raiseAppModelBudget({ scopeId: app.app_scope_id, bytesPerDay: null }),
      (after) => `The raise has ended; the budget is ${afterRaise(after)} again. The exit takes it up within five minutes.`,
    );
  };

  const { first, last } = raiseDays(new Date());
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Eyebrow>Model budget</Eyebrow>
      {loadErr && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div role="alert" style={{ flex: 1, fontSize: 13, color: 'var(--status-danger-fg)' }}>
            Couldn’t read the app’s model budget — {loadErr}
          </div>
          <Button variant="secondary" size="sm" onClick={() => setNonce((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}
      {!loadErr && budget === null && <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Reading…</div>}
      {budget && (
        <>
          <div data-testid="model-budget-today" style={{ fontSize: 13 }}>
            Today: {budget.bytesPerDay === null ? `the platform’s default, ${sizeOf(budget.default)} a day` : `${sizeOf(budget.bytesPerDay)} a day`}
            <span style={{ color: 'var(--text-tertiary)' }}>
              {budget.raise ? ' (raised)' : budget.standing !== null ? ' (set by the platform)' : ''}
            </span>
          </div>
          {budget.raise && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div data-testid="model-budget-raise" style={{ flex: 1, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Raised to {sizeOf(budget.raise.bytesPerDay)} a day until {endOf(budget.raise.until)}; then {afterRaise(budget)} again.
              </div>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void endRaise()}>
                End the raise now
              </Button>
            </div>
          )}
          <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            The bytes a day this app’s stores may send to a model, which the team pays for. A raise lasts at most 7 days and replaces any raise in force.
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
            <Input label="GB a day" value={gb} onChange={(e) => setGb(e.target.value)} placeholder="e.g. 10" style={{ width: 140 }} />
            <Input
              label={`Through (UTC), ${first} to ${last}`}
              type="date"
              min={first}
              max={last}
              value={lastDay}
              onChange={(e) => setLastDay(e.target.value)}
              style={{ width: 220 }}
            />
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void raise()}>
              {busy ? 'Saving…' : 'Raise'}
            </Button>
          </div>
          {failure && (
            <div role="alert" style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>
              {failure}
            </div>
          )}
          {note && <div style={{ fontSize: 12.5, color: 'var(--status-success-fg)' }}>{note}</div>}
        </>
      )}
    </div>
  );
}
