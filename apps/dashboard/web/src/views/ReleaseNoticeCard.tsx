import { Button } from '@substrat-run/ui/wa';
import type { AppReleaseNotice } from '../lib/api';
import { shortDate } from '../lib/format';
import { card, Eyebrow, MonoTag, Pill } from '../components/ui';

/**
 * What an installed app is told about its vertical's releases (K-65, #3539 part 3), under "Running"
 * on its Deployments tab. Two things, each shown only when there is something to say:
 *
 * - The update the publisher last released within the app's major, which already runs for it, and
 *   when it landed: an app follows its publisher within a major, so this tells the team rather than
 *   offering a choice. K-33's badge says whether its migrations ran (`schema change`, with a rewind
 *   point kept before them) or only its code changed. Nothing here asks the team to approve it:
 *   whether a release asking for new permissions waits for the installer is not decided (K-65).
 * - A newer major, which may change what the app does in ways its own major does not. The app stays
 *   where it is until the team moves it; the button is that move, and the date is when its own major
 *   stops being served (what happens then is not decided, so the card does not say).
 * - The date the version the app runs is retired (#3374 decision (c)): staff set it because that
 *   version still holds back the retirement of the platform's shared credentials (K-58 step 7). The
 *   publisher sees the same date on its version list. Shown, never mailed; what happens at the date
 *   is not decided, so the card does not say.
 */
export function ReleaseNoticeCard({
  notice,
  canMove,
  moving,
  onMove,
}: {
  notice: AppReleaseNotice | null;
  canMove: boolean;
  moving: boolean;
  onMove: (major: number) => void;
}) {
  if (!notice || (!notice.update && !notice.newerMajor && !notice.retirement)) return null;
  const { update, newerMajor, running, retirement } = notice;
  const ownMajor = running?.major;
  const text = { fontSize: 12.5, color: 'var(--text-tertiary)' } as const;
  const row = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } as const;
  return (
    <div style={{ ...card, padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      {update && (
        <div style={row}>
          <Eyebrow>Updated</Eyebrow>
          <MonoTag>{update.from.version}</MonoTag>
          <span style={text}>→</span>
          <MonoTag>{update.to.version}</MonoTag>
          <Pill kind={update.badge === 'schema-change' ? 'warning' : 'neutral'}>
            {update.badge === 'schema-change' ? 'schema change' : update.badge === 'code-only' ? 'code only' : update.badge}
          </Pill>
          <span style={text}>
            Released by the app’s publisher{ownMajor != null ? <> within major {ownMajor}</> : null}
            {update.at ? <> on {shortDate(update.at)}</> : null}, and already running: an app follows its publisher within a
            major.
            {update.badge === 'schema-change' ? ' A rewind point was kept before its migrations ran.' : ''}
          </span>
        </div>
      )}
      {newerMajor && (
        <div style={row}>
          <Eyebrow>New major</Eyebrow>
          <MonoTag>{newerMajor.version}</MonoTag>
          <span style={{ ...text, flex: 1, minWidth: 260 }}>
            {newerMajor.major != null ? <>Major {newerMajor.major}</> : <>A newer major</>} may change what this app does in
            ways {ownMajor != null ? <>major {ownMajor}</> : <>its own major</>} does not. This app stays where it is until you
            move it. Moving copies its data onto the new major and keeps a snapshot of it as it was.{' '}
            {ownMajor != null ? <>Major {ownMajor}</> : <>Its own major</>} is served until {shortDate(newerMajor.endsAt)}.
          </span>
          {canMove && newerMajor.major != null && (
            <Button size="sm" onClick={() => onMove(newerMajor.major!)} disabled={moving}>
              {moving ? 'Moving…' : `Move to major ${newerMajor.major}`}
            </Button>
          )}
        </div>
      )}
      {retirement && (
        <div style={row}>
          <Eyebrow>Retiring</Eyebrow>
          <MonoTag>{retirement.version}</MonoTag>
          <Pill kind="danger">{shortDate(retirement.retiresAt)}</Pill>
          <span style={text}>
            The platform stops serving this version on {shortDate(retirement.retiresAt)}. Its publisher has been shown the same
            date.
          </span>
        </div>
      )}
    </div>
  );
}
