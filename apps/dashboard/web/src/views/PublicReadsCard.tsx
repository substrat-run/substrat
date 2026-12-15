import { useEffect, useState } from 'react';
import { api, type PublicReadsView } from '../lib/api';
import { card, Eyebrow } from '../components/ui';
import { shortBytes, shortNumber } from '../lib/usage-days';

/**
 * D-86: what this team's apps read from public hosts they did not declare, per app and host, over
 * Pulse's window. Shown only when the plane can read the egress meter and there is something in
 * it: a plane without the dataset says nothing here rather than "no reads", and so does a window
 * with none, since most apps declare no public read at all.
 */
export function PublicReadsCard({ teamId, hours, window, nonce }: {
  teamId: string;
  hours: number;
  window: { since: string; until: string } | undefined;
  nonce: number;
}) {
  const [view, setView] = useState<PublicReadsView | null>(null);
  useEffect(() => {
    let live = true;
    setView(null);
    api.publicReads(teamId, { hours, ...window })
      .then((v) => { if (live) setView(v); })
      .catch(() => { if (live) setView({ available: false, rows: [] }); });
    return () => { live = false; };
  }, [teamId, hours, nonce, window?.since, window?.until]);

  if (!view?.available || view.rows.length === 0) return null;
  const muted = { fontSize: 12.5, color: 'var(--text-tertiary)' } as const;
  const th = { fontWeight: 500, padding: '4px 8px' } as const;
  const num = { padding: '6px 8px', textAlign: 'right' } as const;
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Public reads</Eyebrow>
        <span style={{ ...muted, flex: 1, minWidth: 0 }}>
          Pages and files your apps read from hosts they do not declare, without credentials. Approximate, sampled at high volume.
        </span>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--text-tertiary)' }}>
            <th style={{ ...th, paddingLeft: 0 }}>App</th>
            <th style={th}>Host</th>
            <th style={{ ...th, textAlign: 'right' }}>Reads</th>
            <th style={{ ...th, textAlign: 'right' }}>Data</th>
            <th style={{ ...th, textAlign: 'right' }}>Cut off</th>
            <th style={{ ...th, textAlign: 'right', paddingRight: 0 }}>Over daily budget</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={`${r.app} ${r.host}`} style={{ borderTop: '1px solid var(--border-subtle)' }}>
              <td style={{ padding: '6px 8px 6px 0' }}>{r.app}</td>
              <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)' }}>{r.host}</td>
              <td style={num}>{shortNumber(r.reads)}</td>
              <td style={num}>{shortBytes(r.bytes)}</td>
              <td style={num}>{r.capped > 0 ? shortNumber(r.capped) : '—'}</td>
              <td style={{ ...num, paddingRight: 0, color: r.overBudget > 0 ? 'var(--status-warning-fg)' : undefined }}>
                {r.overBudget > 0 ? shortNumber(r.overBudget) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
