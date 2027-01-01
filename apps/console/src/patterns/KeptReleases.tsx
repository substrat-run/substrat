/**
 * #5796: the team's kept addresses an archive would release, named before it is confirmed. Another archive may
 * come between, so the toast afterwards says what was really released.
 */
export function KeptReleases({ releases }: { releases: readonly string[] | undefined }) {
  if (!releases?.length) return null;
  return (
    <div style={{ fontSize: 12.5, color: 'var(--status-warning-fg)', lineHeight: '18px' }}>
      The team is at its limit of kept addresses. This releases {releases.length === 1 ? 'the one' : `the ${releases.length}`} kept longest,
      and another team can then take {releases.length === 1 ? 'it' : 'them'}:
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
        {releases.map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
    </div>
  );
}
