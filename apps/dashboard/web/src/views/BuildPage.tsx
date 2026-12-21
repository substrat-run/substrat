import { useEffect, useState } from 'react';
import { Page } from '../components/layout';
import { card, Eyebrow, MonoTag, PageTitle, Pill, type PillKind } from '../components/ui';
import { teamApi } from '../lib/api';
import { relativeTime } from '../lib/format';
import { isPlainClick, navigate, teamPath } from '../lib/router';

type Build = Awaited<ReturnType<ReturnType<typeof teamApi>['teamBuild']>>;

/** How often the page asks again while the build runs, and for how long it keeps asking. */
const POLL_MS = 5_000;
const POLL_FOR_MS = 60 * 60_000;

const OUTCOME: Record<string, { kind: PillKind; label: string }> = {
  building: { kind: 'info', label: 'Building' },
  built: { kind: 'success', label: 'Built' },
  failed: { kind: 'danger', label: 'Failed' },
  interrupted: { kind: 'danger', label: 'Interrupted' },
};

/** A build still to change: one that runs, or one built whose version is not published yet. */
const unsettled = (b: Build): boolean => b.outcome === 'building' || (b.outcome === 'built' && b.version === null);

const took = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 1 ? 'under 1 s' : s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

const text = { fontSize: 12.5, color: 'var(--text-secondary)' } as const;
const output = {
  margin: 0, padding: 12, borderRadius: 8, background: 'var(--surface-inset)', color: 'var(--text-primary)',
  fontFamily: 'var(--font-mono)', fontSize: 11.5, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 420, overflowY: 'auto',
} as const;

/**
 * One platform build: what its check runs on GitHub link to (#2957). It shows how far the build got,
 * how it ended and, to someone who may manage the team's apps, what it printed. Reading changes
 * nothing; while the build runs the page asks again.
 */
export function BuildPage({ teamId, buildId, pollMs = POLL_MS }: { teamId: string; buildId: string; pollMs?: number }) {
  const [build, setBuild] = useState<Build | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const until = Date.now() + POLL_FOR_MS;
    const read = async (shown: Build | null) => {
      let current = shown;
      try {
        current = await teamApi(teamId).teamBuild({ buildId });
        if (!live) return;
        setBuild(current);
        setError(null);
      } catch (e) {
        if (!live) return;
        setError(e instanceof Error ? e.message : 'Could not read this build.');
      }
      // A failed refresh of a running build is asked again; a first read that failed is not.
      if (current && unsettled(current) && Date.now() < until) timer = setTimeout(() => void read(current), pollMs);
    };
    void read(null);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [teamId, buildId, pollMs]);

  return (
    <Page maxWidth={860}>
      <PageTitle title="Build" subtitle={<MonoTag>{buildId}</MonoTag>} />
      {build ? (
        <>
          <Summary build={build} />
          {build.steps.length > 0 && <Steps build={build} />}
        </>
      ) : error ? null : (
        <div style={{ ...card, padding: 20, ...text }}>Loading the build…</div>
      )}
      {error && <div role="alert" style={{ ...card, padding: 20, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
    </Page>
  );
}

function Summary({ build }: { build: Build }) {
  // An outcome this page does not know is shown as the plane names it.
  const { kind, label } = OUTCOME[build.outcome] ?? { kind: 'neutral', label: build.outcome };
  const at = build.steps.at(-1)?.step;
  const href = build.slug ? `/verticals/${encodeURIComponent(build.slug)}` : null;
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <Pill kind={kind} pulse={build.outcome === 'building'}>{label}</Pill>
        {build.slug && href && (
          <a
            href={teamPath(href)}
            onClick={(e) => {
              if (!isPlainClick(e)) return;
              e.preventDefault();
              navigate(href);
            }}
            style={{ fontSize: 13.5, fontWeight: 500 }}
          >
            {build.slug}
          </a>
        )}
        {build.startedAt && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }} title={build.startedAt}>started {relativeTime(build.startedAt)}</span>}
      </div>
      <div style={text}>
        {build.outcome === 'building' ? (
          <>Running{at ? `, at the step “${at}”` : ''}. This page follows it.</>
        ) : build.outcome === 'interrupted' ? (
          <>The build stopped before it finished{at ? `, at the step “${at}”` : ''}, and was not started again. Nothing was released.</>
        ) : build.outcome === 'failed' ? (
          <>Nothing was released{at ? `: the build stopped at the step “${at}”` : ''}.</>
        ) : build.version ? (
          <>
            Published as version <MonoTag>{build.version.id}</MonoTag>.{' '}
            {build.version.admitted ? 'It goes live when someone promotes it.' : 'It waits for approval before it can be promoted.'}
          </>
        ) : build.outcome !== 'built' ? null : (
          <>The release is built, and its version is not published yet.</>
        )}
      </div>
      {build.detail && <pre style={output}>{build.detail}</pre>}
      {build.outputHidden && (
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>What the build printed is shown to people who can manage this team&apos;s apps.</div>
      )}
    </div>
  );
}

function Steps({ build }: { build: Build }) {
  const running = build.outcome === 'building' ? build.steps.length - 1 : -1;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Eyebrow>Steps</Eyebrow>
      <ol style={{ ...card, listStyle: 'none', margin: 0, padding: 0 }}>
        {build.steps.map((s, i) => (
          <li key={`${s.startedAt}/${i}`} style={{ padding: '12px 16px', borderTop: i ? '1px solid var(--border-default)' : undefined, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13, fontWeight: 500, color: s.failed ? 'var(--status-danger-fg)' : 'var(--text-primary)' }}>
                {s.step.charAt(0).toUpperCase() + s.step.slice(1)}
              </span>
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)', flexShrink: 0 }}>{i === running ? 'running' : `${s.failed ? 'failed, ' : ''}${took(s.ms)}`}</span>
            </div>
            {s.commands.map((c, n) => (
              <details key={n} open={c.exitCode !== 0}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{c.command}</span>
                  <span style={{ color: 'var(--text-tertiary)' }}> · {c.exitCode === 0 ? took(c.ms) : `exit ${c.exitCode}, ${took(c.ms)}`}</span>
                </summary>
                <div style={{ paddingTop: 8 }}>
                  {c.output ? <pre style={output}>{c.output}</pre> : <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{c.output === null ? 'Output not shown.' : 'It printed nothing.'}</span>}
                </div>
              </details>
            ))}
          </li>
        ))}
      </ol>
    </div>
  );
}
