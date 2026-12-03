import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Badge, IconButton, Tag } from '@substrat-run/ui/wa';
import { Ic } from '../lib/icons';
import type { DeploymentVersion } from '../lib/api';
import { relativeTime } from '../lib/format';

/** The card surface every screen composes with. */
export const card: CSSProperties = {
  background: 'var(--surface-card)',
  border: '1px solid var(--border-default)',
  borderRadius: 12,
  boxSizing: 'border-box',
};

export type PillKind = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/** A status pill with a leading dot (optionally pulsing, for in-flight states). */
export function Pill({ kind, children, pulse, style }: { kind: PillKind; children: ReactNode; pulse?: boolean; style?: CSSProperties }) {
  return (
    <Badge status={kind} pulse={pulse} style={style}>
      {children}
    </Badge>
  );
}

/** The uppercase, letter-spaced section label used for eyebrows and table captions. */
export function Eyebrow({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        fontSize: 11,
        fontWeight: 500,
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: 'var(--text-tertiary)',
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** A page title + optional subtitle. */
export function PageTitle({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>{title}</div>
      {subtitle && <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{subtitle}</div>}
    </div>
  );
}

/** A small mono chip, e.g. a role tag or `main` branch tag. */
export function MonoTag({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <Tag mono style={color ? { color } : undefined}>
      {children}
    </Tag>
  );
}

/**
 * Where a pushed version's code came from — `git` (the repo's deploy workflow, with
 * repo@commit linking to GitHub) vs `cli` (someone's terminal). For a version with no
 * origin the source stays visibly absent rather than being guessed at — but the gate
 * flag still renders, because there "ungated" is not a guess: no receipt means nothing
 * checked the layer rules (contracts `versionOrigin.gate`, #955). Beside it, the project's
 * own checks as the platform build ran them (`versionOrigin.checks`, #2956), when it ran them.
 */
export function OriginTag({
  origin,
}: {
  origin?: {
    source: 'git' | 'cli';
    gitRepo?: string;
    gitCommit?: string;
    gitRef?: string;
    gate?: 'passed' | 'skipped' | 'none';
    checks?: VersionChecks;
  } | null;
}) {
  // The push-time layer-rule receipt (#955). Everything but `passed` is flagged: `skipped`
  // is a deliberate --skip-lint, `none` means the gate found nothing to check, and an
  // absent receipt — a pre-receipt CLI, or a caller that skipped the CLI and hit the
  // deploy API directly — means nothing ran the rules at all. Only `passed` stays quiet,
  // because gated is the expected state, not an achievement.
  const gate = origin?.gate;
  const ungated =
    gate === 'passed' ? null : (
      <span
        style={{
          color: 'var(--status-warning-fg)',
          background: 'var(--status-warning-bg)',
          borderRadius: 4,
          padding: '0 4px',
          // The warning outlives the repo label: it is the label that ellipsizes, never this.
          flexShrink: 0,
        }}
        title={
          gate === 'skipped'
            ? 'Pushed with --skip-lint — the layer rules were not checked'
            : gate === 'none'
              ? 'boundary-lint found no module code to check — the layer rules were not checked'
              : 'No gate receipt rode this push (an older CLI, or a direct deploy API call) — the layer rules were not checked'
        }
      >
        ungated
      </span>
    );
  const style: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontFamily: 'var(--font-mono)',
    fontSize: 11,
    color: 'var(--text-tertiary)',
    whiteSpace: 'nowrap',
    // A repo label is the longest thing in any row that carries one, and a grid cell will
    // not clip it on its own — it spills over the next column. Ellipsize instead; the full
    // repo, ref and commit are already in the `title`, and the link stays clickable.
    minWidth: 0,
    maxWidth: '100%',
    overflow: 'hidden',
  };
  const labelStyle: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis' };
  // No origin at all — pushed before origin tracking, or the deploy API was called with
  // none. The source stays absent (we will not guess), but the gate verdict still shows.
  if (!origin) {
    return <span style={style}>{ungated}</span>;
  }
  if (origin.source === 'cli') {
    return (
      <span style={style} title="Pushed from a terminal (substrat push)">
        <Ic name="terminal" size={11} />
        cli
        {ungated}
        <ChecksVerdict checks={origin.checks} />
      </span>
    );
  }
  const short = origin.gitCommit?.slice(0, 7);
  const label = origin.gitRepo ? `${origin.gitRepo}${short ? `@${short}` : ''}` : (short ?? 'git');
  const commitUrl =
    origin.gitRepo && origin.gitCommit
      ? `https://github.com/${origin.gitRepo}/commit/${origin.gitCommit}`
      : null;
  // The label ellipsizes, so the title has to be able to REPLACE it: repo and the full
  // commit sha, not just the workflow and ref. Without them a truncated `acme/helpd…` is
  // unrecoverable — hovering would say less than the text it is standing in for.
  const title = [
    'Pushed by the deploy workflow',
    origin.gitRepo ? ` from ${origin.gitRepo}` : '',
    origin.gitRef ? ` (${origin.gitRef})` : '',
    origin.gitCommit ? ` — ${origin.gitCommit}` : '',
  ].join('');
  return (
    <span style={style} title={title}>
      <Ic name="gitBranch" size={11} />
      {commitUrl ? (
        <a href={commitUrl} target="_blank" rel="noreferrer" style={{ color: 'inherit', ...labelStyle }}>
          {label}
        </a>
      ) : (
        <span style={labelStyle}>{label}</span>
      )}
      {ungated}
      <ChecksVerdict checks={origin.checks} />
    </span>
  );
}

/** `versionOrigin.checks` (#2956), as the dashboard's generated client types it. */
type VersionChecks = NonNullable<DeploymentVersion['origin']>['checks'];

/**
 * The project's own checks as the platform build ran them (#2956). Opt-in, so an absent verdict
 * renders nothing: the project did not ask, the version predates it, or the platform did not build
 * it, and none of those says the code went unchecked, since its own workflow may run them. A check
 * that fails stops the release, so no version carries a failure; the build's record does.
 */
function ChecksVerdict({ checks }: { checks?: VersionChecks }) {
  if (!checks) return null;
  const chip: CSSProperties = { borderRadius: 4, padding: '0 4px', flexShrink: 0 };
  if (checks.status === 'passed') {
    return (
      <span
        data-checks="passed"
        style={{ ...chip, display: 'inline-flex', alignItems: 'center', gap: 2, color: 'var(--status-success-fg)' }}
        title={`The platform build ran ${checks.ran.join(', ')} before releasing this version, and they passed`}
      >
        <Ic name="check" size={11} />
        checks
      </span>
    );
  }
  if (checks.status === 'skipped') {
    return (
      <span
        data-checks="skipped"
        style={{ ...chip, background: 'var(--surface-inset)' }}
        title={`The project skips its checks in the platform build: ${checks.reason}`}
      >
        checks skipped
      </span>
    );
  }
  return (
    <span
      data-checks="none"
      style={{ ...chip, color: 'var(--status-warning-fg)', background: 'var(--status-warning-bg)' }}
      title="The project asked the platform build to run its checks, but its package.json declares none of typecheck, test or lint:boundaries"
    >
      no checks
    </span>
  );
}

/** An inset honesty banner — the "nothing here is faked" strip on future screens. */
export function HonestyBanner({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        background: 'var(--surface-inset)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 6,
        padding: '8px 12px',
        fontSize: 12.5,
        lineHeight: 1.5,
        color: 'var(--text-secondary)',
      }}
    >
      {children}
    </div>
  );
}

/** An icon button that copies text and flips to a check for a moment. */
export function CopyButton({ text, size = 13, label = 'Copy' }: { text: string; size?: number; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={label}
      size="sm"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      style={{ color: done ? 'var(--status-success-fg)' : 'var(--text-tertiary)' }}
    >
      <Ic name={done ? 'check' : 'copy'} size={size} />
    </IconButton>
  );
}

/** The row-end ⋯ affordance (visual only — a menu is a later concern). */
export function RowActions() {
  return (
    <IconButton label="Row actions" size="sm" style={{ color: 'var(--text-tertiary)' }}>
      <Ic name="dots" size={16} />
    </IconButton>
  );
}

/** One tick of a recent-runs strip (#1232) — the shape both sweep surfaces share. */
export interface SweepTick {
  id: string;
  outcome: string;
  at: string;
  error?: string | null;
}

function sweepSuffix(outcome: string, skippedNote: string, detail: string | null): string {
  if (outcome === 'ok') return detail ? ` — ${detail}` : '';
  if (outcome === 'unsupported') return detail ? ` — unsupported: ${detail}` : ' — unsupported';
  if (outcome === 'skipped') return ` — ${skippedNote}`;
  // #3235: a failed run's sentence is the platform's own words for the connection's tenant, with
  // the app's refusal when its landing refused. Written out, not left in the tick's tooltip, so
  // the cause of a failing sweep is on the page without a hover.
  if (outcome === 'failed') return detail ? ` — failed: ${detail}` : ' — failed';
  return ` — ${outcome}`;
}

/**
 * The recent-runs strip (#1232): one tick per recorded pass, newest last (reading
 * order = time order), red carrying its error in the tick's label, and the newest run's
 * error written out after it (#3235). Shared by the
 * connection cards and the schedule panel — which is why the amber sentence is a
 * PARAMETER: on a connection a skip means "bound but nothing polls it", on a
 * schedule it means "not due yet", and one hardcoded sentence was wrong somewhere.
 * Absent entirely when the plane predates the record.
 */
export function SweepStrip({
  runs,
  label = 'Last sweep',
  skippedNote,
  ringed,
}: {
  runs: SweepTick[];
  /** Leads the trailing sentence — "Last sweep 20m ago" / "Last run 4h ago". */
  label?: string;
  /** What a trailing `skipped` outcome means on THIS surface. */
  skippedNote: string;
  /** Run ids to draw a ring around — the ones a time cursor landed on (#1447 step 3c). */
  ringed?: ReadonlySet<string>;
}) {
  if (runs.length === 0) return null;
  const last = runs[0]!;
  const COLOR: Record<string, string> = {
    ok: 'var(--status-success-fg)',
    failed: 'var(--status-danger-fg)',
    skipped: 'var(--status-warning-fg)',
    unsupported: 'var(--text-tertiary)',
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-tertiary)' }}>
      <span style={{ display: 'flex', gap: 2 }}>
        {[...runs].reverse().map((r) => (
          <span
            key={r.id}
            // A colored tick alone is invisible to a screen reader and the title
            // tooltip is mouse-only; the label carries the same fact for both.
            role="img"
            aria-label={`${r.outcome}${r.error ? `: ${r.error}` : ''} — ${relativeTime(r.at)}${ringed?.has(r.id) ? ' (in the selected window)' : ''}`}
            title={`${r.outcome}${r.error ? `: ${r.error}` : ''} — ${relativeTime(r.at)}`}
            style={{
              width: 5,
              height: 12,
              borderRadius: 1,
              background: COLOR[r.outcome] ?? 'var(--text-tertiary)',
              display: 'inline-block',
              // The ring is the cursor's answer: THIS tick is the one the click named.
              ...(ringed?.has(r.id) ? { boxShadow: '0 0 0 2px var(--brand-500)' } : {}),
            }}
          />
        ))}
      </span>
      <span
        data-sweep-sentence
        style={{ minWidth: 0, overflowWrap: 'anywhere', ...(last.outcome === 'failed' ? { color: 'var(--status-danger-fg)' } : {}) }}
      >
        {label} {relativeTime(last.at)}
        {sweepSuffix(last.outcome, skippedNote, last.error ?? null)}
      </span>
    </div>
  );
}
