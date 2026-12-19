import { useEffect, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { bucketBox, bucketWindow, clockOf, fmtCount, timeIn } from '../lib/app-traffic';
import { logsPath, versionDuring, type LiveSpan } from '../lib/log-links';
import { isPlainClick, navigate, teamPath } from '../lib/router';
import { bandBoxes, countPerBucket, requestsTouched, within, type BandBox } from '../lib/version-band';
import type { TrafficBucket } from '../lib/api';

/**
 * Which version ran when, over a traffic chart: a box per version on the chart's clock,
 * small bars for the pushes, and under the chart the chosen period's versions with the way
 * to their logs. It replaces a line per release through the plot, which a run of quick
 * releases turned into a wall. Everything is a button or a link; nothing needs a hover.
 */

type Window = { from: string; to: string };

const PHONE = '(max-width: 767px)';

/** A phone gets no band: it steps through the chart's bars, with the versions of each. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => globalThis.matchMedia?.(PHONE).matches ?? false);
  useEffect(() => {
    const query = globalThis.matchMedia?.(PHONE);
    if (!query) return;
    const read = () => setNarrow(query.matches);
    read();
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, []);
  return narrow;
}

/** The narrowest box a version label fits in and a finger or pointer can hit. */
const MIN_BOX_PX = 56;

/** The boxes for `spans`, grouped for the width the band is actually drawn at. */
export function useBandBoxes(spans: LiveSpan[], window: Window | null) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    if (!node) return;
    const read = () => {
      const w = node.getBoundingClientRect().width;
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  const boxes = window ? bandBoxes(spans, window, Math.min(1, MIN_BOX_PX / width)) : [];
  return { ref: setNode, boxes, width };
}

const periodWords = (p: Window, window: Window) => {
  const at = timeIn(window);
  // The day is named once where the period starts and ends on it.
  const to = p.from.slice(0, 10) === p.to.slice(0, 10) ? clockOf(p.to) : at(p.to);
  return `${at(p.from)}–${to} UTC`;
};

const boxName = (b: BandBox) => (b.spans.length === 1 ? `Version ${b.spans[0]!.version}` : `${b.spans.length} versions`);

/** What fits in a box `px` wide: the whole thing, else the count or the version's last part. */
function boxLabel(b: BandBox, px: number): string {
  if (b.spans.length > 1) return px >= 108 ? `${b.spans.length} versions` : `${b.spans.length}×`;
  const { version } = b.spans[0]!;
  // About 7px a character in this face, and the box's own padding.
  const dot = version.lastIndexOf('.');
  if (px >= version.length * 7 + 14 || dot < 1) return version;
  return version.slice(dot);
}

export function VersionBand({
  boxes,
  width,
  window,
  selected,
  onPick,
}: {
  boxes: BandBox[];
  /** The band's measured width, in px: a box too narrow for the word gets the count alone. */
  width: number;
  window: Window;
  selected: number;
  /** An instant inside the chosen box, or null to choose none. */
  onPick: (instant: string | null) => void;
}) {
  // Arrows walk the boxes, so sixty releases are not sixty presses of Tab to get past.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      onPick(null);
      return;
    }
    const buttons = [...e.currentTarget.querySelectorAll('button')];
    const at = buttons.indexOf(e.target as HTMLButtonElement);
    const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : null;
    if (to === null || !buttons[to]) return;
    e.preventDefault();
    buttons[to].focus();
  };
  if (boxes.length === 0) return null;
  return (
    <div data-version-band role="group" aria-label="Versions that ran" onKeyDown={onKey} style={{ position: 'relative', height: 28 }}>
      {boxes.map((b, i) => {
        const many = b.spans.length > 1;
        const on = i === selected;
        const label = boxLabel(b, b.width * width);
        const words = many
          ? `${b.spans.length} versions, ${b.spans[0]!.version} to ${b.spans[b.spans.length - 1]!.version}, ${periodWords(b, window)}`
          : `Version ${b.spans[0]!.version}, ${periodWords(b, window)}`;
        return (
          <button
            key={b.from}
            type="button"
            tabIndex={i === Math.max(0, selected) ? 0 : -1}
            aria-pressed={on}
            aria-label={words}
            title={words}
            onClick={() => onPick(on ? null : b.from)}
            style={{
              position: 'absolute',
              top: 0,
              height: 28,
              left: `${(b.left * 100).toFixed(3)}%`,
              width: `calc(${(b.width * 100).toFixed(3)}% - 2px)`,
              boxSizing: 'border-box',
              padding: '0 5px',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
              textAlign: 'left',
              borderRadius: 6,
              border: many ? '1.5px dashed var(--text-secondary)' : '1px solid var(--border-strong)',
              background: on ? 'var(--action-primary-bg)' : 'var(--surface-card)',
              color: on ? 'var(--action-primary-text)' : 'var(--text-primary)',
              fontFamily: 'var(--font-mono)',
              fontSize: 11.5,
              fontWeight: many ? 600 : 400,
              cursor: 'pointer',
            }}
          >
            {label}
            {many && <span aria-hidden> ▾</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Pushes as small bars on the chart's own buckets, so a busy hour is taller, not denser. */
export function PushBars({ pushes, buckets, bucketMinutes, window }: { pushes: string[]; buckets: TrafficBucket[]; bucketMinutes: number; window: Window }) {
  const counts = countPerBucket(pushes, buckets, bucketMinutes);
  const most = Math.max(0, ...counts);
  if (most === 0) return null;
  const at = timeIn(window);
  const peak = buckets[counts.indexOf(most)]!;
  return (
    <div
      data-push-bars
      role="img"
      aria-label={`${pushes.length} ${pushes.length === 1 ? 'push' : 'pushes'} in this window, at most ${most} in one bar, at ${at(peak.start)} UTC`}
      style={{ position: 'relative', height: 14 }}
    >
      {buckets.map((b, i) => {
        const n = counts[i]!;
        if (n === 0) return null;
        const box = bucketBox(b, bucketMinutes, { since: window.from, until: window.to });
        return (
          <span
            key={b.start}
            title={`${n} ${n === 1 ? 'push' : 'pushes'} from ${at(b.start)} UTC`}
            // Narrower than its bucket, so neighbours read as bars and not as one line.
            style={{ position: 'absolute', bottom: 0, left: `calc(${box.left} + ${box.width} / 2)`, transform: 'translateX(-50%)', width: `max(2px, min(7px, calc(${box.width} - 2px)))`, height: 4 + (n / most) * 10, borderRadius: 1, background: 'var(--text-tertiary)' }}
          />
        );
      })}
    </div>
  );
}

/** Said where an app has a release history that may not be its own. */
export const UNCONFIRMED_VERSIONS = 'No versions named: this app is not known to run prod’s latest';

/** What the band's marks mean, on the screen rather than in a tooltip. */
export function BandCaption({ boxes, pushes, unconfirmed, goLives }: { boxes: BandBox[]; pushes: boolean; unconfirmed: boolean; goLives: number }) {
  const words = [
    // With no version to name, the go-lives are still told, as `prod`'s.
    ...(unconfirmed ? [UNCONFIRMED_VERSIONS, ...(goLives ? [`${goLives} ${goLives === 1 ? 'release' : 'releases'} went to prod`] : [])] : []),
    // Nothing is claimed about versions where the band has none to show.
    ...(boxes.length ? ['Version that ran'] : []),
    ...(boxes.some((b) => b.spans.length > 1) ? ['a dashed box holds several close together'] : []),
    ...(pushes ? ['small bars are pushes'] : []),
  ].join(' · ');
  return <p style={{ margin: '0 0 4px', fontSize: 11.5, color: 'var(--text-tertiary)' }}>{words.charAt(0).toUpperCase() + words.slice(1)}</p>;
}

const logsLink = (path: string) => ({
  href: teamPath(path),
  onClick: (e: MouseEvent) => {
    if (!isPlainClick(e)) return;
    e.preventDefault();
    navigate(path);
  },
});

/** A finger's target: 44px on both sides. */
const TOUCH = 44;

const stepButton: CSSProperties = {
  width: TOUCH,
  height: TOUCH,
  flexShrink: 0,
  borderRadius: 8,
  border: '1px solid var(--border-default)',
  background: 'var(--surface-card)',
  color: 'var(--text-primary)',
  fontSize: 16,
  cursor: 'pointer',
};

const touchLink: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: TOUCH, color: 'var(--text-link)', whiteSpace: 'nowrap' };

/**
 * A phone's one detail box: the chosen bar, its numbers and its logs, then the versions that
 * ran during it with the logs of each one's own time. The arrows step bars.
 */
export function BarPanel({
  scopeId,
  bars,
  index,
  onIndex,
  bucketMinutes,
  window,
  measured,
  spans,
  unconfirmed,
  pushes,
  migrations,
}: {
  scopeId: string;
  /** The chart's bars inside the window, oldest first. */
  bars: TrafficBucket[];
  index: number;
  onIndex: (index: number) => void;
  bucketMinutes: number;
  window: Window;
  /** False = no requests were read, so none are claimed. */
  measured: boolean;
  /** Null = the reader switched versions off. */
  spans: LiveSpan[] | null;
  unconfirmed: boolean;
  pushes: string[];
  migrations: string[];
}) {
  const bucket = bars[index];
  if (!bucket) return null;
  const bar = bucketWindow(bucket, bucketMinutes, { since: window.from, until: window.to });
  const during = spans?.filter((s) => Date.parse(s.from) < Date.parse(bar.to) && Date.parse(s.to) > Date.parse(bar.from));
  const pushed = pushes.filter((p) => within(p, bar)).length;
  const facts = [
    ...(measured
      ? [`${bucket.requests.toLocaleString('en-US')} requests`, `${fmtCount(bucket.yellow ?? null)} refused 4xx`, `${bucket.errors.toLocaleString('en-US')} failed 5xx`]
      : ['Requests were not measured']),
    ...(pushed ? [`${pushed} ${pushed === 1 ? 'push' : 'pushes'}`] : []),
    ...(migrations.some((m) => within(m, bar)) ? ['migration'] : []),
  ];
  const step = (to: number, label: string, glyph: string) => (
    <button type="button" aria-label={label} disabled={!bars[to]} onClick={() => onIndex(to)} style={{ ...stepButton, opacity: bars[to] ? 1 : 0.35 }}>
      {glyph}
    </button>
  );
  return (
    <section data-bar-panel aria-label="Chosen bar" style={{ fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {step(index - 1, 'Earlier bar', '‹')}
        <h3 aria-live="polite" style={{ margin: 0, flex: 1, textAlign: 'center', fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
          {periodWords(bar, window)}
        </h3>
        {step(index + 1, 'Later bar', '›')}
      </div>
      <p style={{ margin: '6px 0 0', textAlign: 'center', color: 'var(--text-secondary)' }}>{facts.join(' · ')}</p>
      <a {...logsLink(logsPath(scopeId, bar, versionDuring(spans ?? [], bar)))} aria-label={`Logs for ${periodWords(bar, window)}`} style={{ ...touchLink, fontWeight: 600 }}>
        Logs for this bar →
      </a>
      {during && (
        <div style={{ borderTop: '1px solid var(--border-default)', paddingTop: 8 }}>
          <h4 style={{ margin: 0, fontSize: 11, fontWeight: 400, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
            {during.length > 1 ? `${during.length} versions ran then` : 'Version that ran then'}
          </h4>
          {during.length === 0 ? (
            <p style={{ margin: '6px 0 0', color: 'var(--text-tertiary)' }}>{unconfirmed ? `${UNCONFIRMED_VERSIONS}.` : 'No version is recorded as running then.'}</p>
          ) : (
            <ul tabIndex={during.length > 4 ? 0 : undefined} aria-label="Versions that ran during this bar" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 4 * TOUCH + 4, overflowY: 'auto' }}>
              {during.map((s) => (
                <li key={s.from} style={{ display: 'flex', alignItems: 'center', gap: 10, borderTop: '1px solid var(--border-subtle)' }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{s.version}</span>{' '}
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{periodWords(s, window)}</span>
                  </span>
                  <a
                    {...logsLink(logsPath(scopeId, s, s.version === '—' ? null : s.version))}
                    aria-label={`Logs for version ${s.version}, ${periodWords(s, window)}`}
                    style={{ ...touchLink, minWidth: TOUCH }}
                  >
                    Version logs
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** The chosen period: each version in it, what happened while it ran, and its logs. */
export function PeriodPanel({
  scopeId,
  boxes,
  index,
  window,
  buckets,
  measured,
  bucketMinutes,
  pushes,
  migrations,
  onPick,
}: {
  scopeId: string;
  boxes: BandBox[];
  index: number;
  window: Window;
  buckets: TrafficBucket[];
  /** False = no requests were read: `buckets` is then a grid of zeros, which is not a count. */
  measured: boolean;
  bucketMinutes: number;
  pushes: string[];
  migrations: string[];
  onPick: (instant: string | null) => void;
}) {
  const box = boxes[index];
  if (!box) return null;
  const at = timeIn(window);
  const final = boxes[boxes.length - 1]!.spans;
  const lastSpan = final[final.length - 1];
  const touched = measured ? requestsTouched(buckets, bucketMinutes, box, window) : null;
  // A version names the logs only where it is the whole period.
  const only = box.spans.length === 1 && box.spans[0]!.version !== '—' ? box.spans[0]!.version : null;
  return (
    <section data-period-panel aria-label="Chosen period" style={{ fontSize: 12.5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <h3 aria-live="polite" style={{ margin: 0, flex: 1, fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
          {boxName(box)} <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>· {periodWords(box, window)}</span>
        </h3>
        <button type="button" onClick={() => onPick(null)} style={{ border: 0, background: 'none', padding: '4px 6px', fontSize: 12, color: 'var(--text-tertiary)', cursor: 'pointer' }}>
          Close
        </button>
      </div>
      {/* Focusable only when it scrolls, so a keyboard can scroll it. */}
      <ul tabIndex={box.spans.length > 6 ? 0 : undefined} aria-label="Versions in this period" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 232, overflowY: 'auto' }}>
        {box.spans.map((s) => {
          const count = pushes.filter((p) => within(p, s)).length;
          const notes = [
            // A span is clipped to the window, so one starting at its edge began earlier.
            ...(Date.parse(s.from) === Date.parse(window.from) ? ['live before this window'] : []),
            ...(count ? [`${count} ${count === 1 ? 'push' : 'pushes'}`] : []),
            ...(migrations.some((m) => within(m, s)) ? ['migration'] : []),
            ...(s === lastSpan ? ['still live at the end'] : []),
          ];
          return (
            <li key={s.from} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36, borderTop: '1px solid var(--border-subtle)', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', minWidth: 40 }}>{at(s.from)}</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{s.version}</span>
              <span style={{ flex: 1, minWidth: 0, color: 'var(--text-tertiary)' }}>{notes.join(' · ')}</span>
              <a
                {...logsLink(logsPath(scopeId, s, s.version === '—' ? null : s.version))}
                aria-label={`Logs for version ${s.version}, ${periodWords(s, window)}`}
                style={{ color: 'var(--text-link)', padding: '6px 0 6px 8px' }}
              >
                Logs
              </a>
            </li>
          );
        })}
      </ul>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderTop: '1px solid var(--border-subtle)', paddingTop: 6 }}>
        <span style={{ color: 'var(--text-tertiary)' }}>
          {!measured ? 'Requests were not measured' : touched && `${touched.requests.toLocaleString('en-US')} requests in the bars ${at(touched.from)}–${at(touched.to)}`}
        </span>
        <a {...logsLink(logsPath(scopeId, box, only))} style={{ color: 'var(--text-link)', fontWeight: 600, padding: '6px 0' }}>
          Logs for the whole period →
        </a>
      </div>
    </section>
  );
}
