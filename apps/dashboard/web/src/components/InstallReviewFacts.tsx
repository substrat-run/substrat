import { permissionsSections, type PermissionsSectionTree } from '@substrat-run/model-view';
import type { ReactNode } from 'react';
import type { InstallReview } from '../lib/api';

/**
 * What an install review says an app asks of the team (D-84, #3614, plugin-listing.md §5), drawn the
 * same on the install form and on the move to a newer major. The permission half is `PERMISSIONS.md`'s
 * own tables, split with `permissionsSections`; the rest is a line per declaration.
 */
export function InstallReviewFacts({ review: r }: { review: InstallReview }) {
  const sections = r.permissionsMd === null ? null : permissionsSections(r.permissionsMd);
  const row = { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } as const;
  const mono = { fontFamily: 'var(--font-mono)' } as const;
  const list = (items: readonly string[]) => (items.length ? items.join(', ') : 'none');
  const lines = (title: string, items: readonly string[]) => (
    <div key={title} style={{ ...row, flexDirection: 'column', alignItems: 'flex-start', gap: 0 }}>
      <span>{title}: {items.length === 0 && 'none'}</span>
      {items.map((x) => <span key={x} style={{ ...mono, paddingLeft: 12, overflowWrap: 'anywhere' }}>{x}</span>)}
    </div>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5, lineHeight: 1.6 }}>
      {r.unreadable.length > 0 && (
        <div role="alert" style={{ color: 'var(--status-danger-fg)' }}>
          Could not be read, so not shown here: {r.unreadable.join(', ')}. That is not the same as declaring nothing.
        </div>
      )}
      {sections === null
        ? !r.unreadable.includes('registry') && <div>This version records no permission declarations, so they cannot be shown.</div>
        : sections.length === 0
          ? <div>It declares no permissions.</div>
          : sections.map((s) => <Section key={s.title} section={s} />)}
      <div style={row}>Granted to the installing admin: <span style={mono}>{list(r.ownerGrants)}</span></div>
      <div style={row}>Outbound hosts: <span style={mono}>{list(r.outbound)}</span></div>
      {lines('Connectors', r.connectors)}
      {r.publicReadMaxBytes !== null && <div style={row}>Public read, up to {r.publicReadMaxBytes} bytes</div>}
      {lines('Apps it names', r.apps)}
      {lines('Dependencies', r.dependencies)}
      {r.contracts.map((part) => lines(`Contracts: ${part.name}`, part.rows))}
      {r.registry.map((part) => lines(`Also declared: ${part.name}`, part.rows))}
      <div style={row}>
        {r.migrations === null ? 'Its migrations are not available to show here.' : `${r.migrations} migration${r.migrations === 1 ? '' : 's'} in its stored set`}
      </div>
    </div>
  );
}

/** One `## ` section of the permission half with its sub-sections. Coverage repeats the keys, so it starts closed. */
function Section({ section }: { section: PermissionsSectionTree }) {
  const title = section.title.split(' — ')[0]!;
  return (
    <details open={title !== 'Coverage'}>
      <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--text-primary)' }}>{title}</summary>
      <Table body={section.body} />
      {section.subsections.map((sub) => (
        <div key={sub.title} style={{ marginTop: 8 }}>
          <div style={{ color: 'var(--text-secondary)' }}>{sub.title.split(' — ')[0]}</div>
          <Table body={sub.body} />
        </div>
      ))}
    </details>
  );
}

/** The one markdown table of a section's body: its header, its separator row, its rows. */
function Table({ body }: { body: string }) {
  const [header, , ...rows] = body
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .map((l) => l.replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|')));
  if (!header) return null;
  const cell = { textAlign: 'left', verticalAlign: 'top', padding: '4px 8px', borderBottom: '1px solid var(--border-subtle)' } as const;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
        <thead>
          <tr>{header.map((h) => <th key={h} scope="col" style={{ ...cell, color: 'var(--text-tertiary)', fontWeight: 500 }}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => <tr key={r.join('|')}>{r.map((c, i) => <td key={header[i]} style={cell}>{inline(c)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** A cell's backticked spans as code, the rest as text. */
const inline = (text: string): ReactNode[] =>
  text.split('`').map((part, i) => (i % 2 === 1 ? <code key={i} style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>{part}</code> : part));
