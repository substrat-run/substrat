import { useEffect, useState } from 'react';
import { NOT_BILLABLE_REASON_MAX, type NotBillableMark, type NotBillableReading, type Tenant, type TenantId } from '@substrat-run/contracts';
import { Badge, Button, Card, Dialog, Input, Textarea } from '../components';
import type { Api } from '../lib/api';
import { untilOf, type NotBilled } from '../lib/not-billed';

/**
 * Staff's mark that the platform does not bill a team (D-88 amendment, proposed, #3186). A marked team,
 * and every tenant it pays for (D-80), is never refused a change, held, paused, asked for a card or
 * charged, for every month the mark touches; its usage is still metered and shown on Meters. The mark
 * needs a reason and may end on a date. A managed tenant is billed through its manager, so the mark is
 * set there, and this card only says which.
 */
export function NotBillableCard({
  api,
  tenant,
  notBilled,
  payerName,
  onChanged,
  onToast,
}: {
  api: Api;
  tenant: Tenant;
  /** This tenant's entry in `notBilledTenants`, or undefined when it is billed. */
  notBilled: NotBilled | undefined;
  /** The name of the team that pays, for a managed tenant. */
  payerName?: string;
  onChanged: () => void;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}) {
  const [editing, setEditing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [until, setUntil] = useState('');
  const managed = tenant.provisionedByTenant !== null;
  // The grant holds only the mark's end; why it was set, and who set and ended it, are staff's record,
  // read from the mark route (the admin log), never from the grant every scope holds a copy of.
  const [record, setRecord] = useState<NotBillableMark | null>(null);
  const payer = notBilled?.payer;
  const span = notBilled?.span;
  useEffect(() => {
    setRecord(null);
    if (!payer) return;
    let current = true;
    api.readNotBillable(payer).then(
      (r) => { if (current) setRecord(r.mark); },
      () => { if (current) setRecord(null); },
    );
    return () => { current = false; };
  }, [api, payer, span?.until, span?.live]);
  const mark = span && {
    ...span,
    reason: record?.reason ?? null,
    setBy: record?.setBy ?? null,
    setAt: record?.setAt ?? null,
    endedBy: record?.endedBy ?? null,
    endedAt: record?.endedAt ?? null,
  };

  async function act(fn: () => Promise<NotBillableReading>, title: string, detail: string) {
    setBusy(true);
    try {
      // The route answers with the record as it now stands. A change of the reason alone leaves the grant
      // (and so the fleet read) as it was, so the card takes the record from here, not from a re-read.
      setRecord((await fn()).mark);
      setEditing(false);
      setEnding(false);
      onChanged();
      onToast(title, detail);
    } catch (e) {
      onToast('Refused', (e as Error).message, 'danger');
    } finally {
      setBusy(false);
    }
  }

  const open = () => {
    setReason(mark?.live ? (mark.reason ?? '') : '');
    setUntil(mark?.live && mark.until ? mark.until.slice(0, 10) : '');
    setEditing(true);
  };
  const untilInstant = untilOf(until, mark?.live ? mark.until : null);
  const untilBad = untilInstant === 'invalid' || (untilInstant !== null && untilInstant <= new Date().toISOString());
  const ends = !mark ? '' : mark.until === null ? 'No end date' : mark.live ? `Ends ${mark.until.slice(0, 10)}` : `Ended ${mark.until.slice(0, 10)} · this month stays unbilled`;

  return (
    <Card
      title="Billing"
      description="A team marked not billed is never refused changes, paused or capped, never asked for a card and never charged, for every month the mark touches. Its usage is still metered and shown on Meters."
      actions={
        managed ? undefined : (
          <span style={{ display: 'inline-flex', gap: 8 }}>
            {mark?.live && (
              <Button variant="ghost" onClick={() => setEnding(true)}>
                Remove mark
              </Button>
            )}
            <Button variant="secondary" onClick={open}>
              {mark?.live ? 'Change' : 'Mark not billed'}
            </Button>
          </span>
        )
      }
    >
      {!mark ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: 'var(--text-secondary)' }}>
          <Badge status="neutral">Billed</Badge>
          {managed ? `Billed through ${payerName ?? tenant.provisionedByTenant}, the team that manages it.` : 'Billed as D-88 decides: the free allowance, then a card.'}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', rowGap: 8, fontSize: 13 }}>
          <span style={{ color: 'var(--text-tertiary)' }}>Status</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Badge status="warning">Not billed</Badge>
            {notBilled!.payer !== tenant.id && <span style={{ color: 'var(--text-secondary)' }}>through {payerName ?? notBilled!.payer}, which carries the mark</span>}
          </span>
          <span style={{ color: 'var(--text-tertiary)' }}>Reason</span>
          <span>{mark.reason ?? '—'}</span>
          <span style={{ color: 'var(--text-tertiary)' }}>Set by</span>
          <span style={{ fontFamily: 'var(--font-mono)' }}>
            {mark.setBy ?? '—'}
            {mark.setAt ? ` · ${mark.setAt.slice(0, 10)}` : ''}
          </span>
          <span style={{ color: 'var(--text-tertiary)' }}>End</span>
          <span>{ends}</span>
          {mark.endedBy && (
            <>
              <span style={{ color: 'var(--text-tertiary)' }}>Ended by</span>
              <span style={{ fontFamily: 'var(--font-mono)' }}>
                {mark.endedBy}
                {mark.endedAt ? ` · ${mark.endedAt.slice(0, 10)}` : ''}
              </span>
            </>
          )}
        </div>
      )}

      <Dialog
        open={editing}
        title={mark?.live ? 'Change the mark' : 'Mark this team not billed'}
        description="Staff only, and audited. The month it is set in is not billed from its first day, and the month it ends in to its last."
        confirmLabel={mark?.live ? 'Save' : 'Mark not billed'}
        confirmDisabled={reason.trim() === '' || untilBad}
        busy={busy}
        onConfirm={() =>
          void act(
            () => api.markNotBillable(tenant.id as TenantId, { reason: reason.trim(), until: untilInstant === 'invalid' ? null : untilInstant }),
            'Marked not billed',
            `${tenant.slug} · ${reason.trim()}`,
          )
        }
        onCancel={() => setEditing(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Textarea
            label="Reason (required)"
            hint={`Why the platform does not bill this team, up to ${NOT_BILLABLE_REASON_MAX} characters. Kept in the admin log, for staff only; the team never sees it.`}
            rows={3}
            placeholder="Internal demo team"
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, NOT_BILLABLE_REASON_MAX))}
          />
          <Input
            label="Ends on (optional)"
            hint="A date, UTC. Leave blank for no end."
            mono
            placeholder="2027-06-30"
            value={until}
            error={untilBad ? 'A date in the future, YYYY-MM-DD' : undefined}
            onChange={(e) => setUntil(e.target.value)}
          />
        </div>
      </Dialog>

      <Dialog
        open={ending}
        title="Remove the mark"
        description="The team is billed again from next month. This month stays unbilled, since the mark covered part of it."
        confirmLabel="Remove mark"
        danger
        busy={busy}
        onConfirm={() => void act(() => api.endNotBillable(tenant.id as TenantId), 'Mark removed', `${tenant.slug} · billed from next month`)}
        onCancel={() => setEnding(false)}
      />
    </Card>
  );
}

