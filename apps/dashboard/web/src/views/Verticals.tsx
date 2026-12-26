import { isPrereleaseVersion } from '@substrat-run/contracts';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, Checkbox, Input, Select, Skeleton, SkeletonRegion, Table, type TableColumn } from '@substrat-run/ui/wa';
import {
  api,
  connectGithub,
  teamApi,
  type Deployment,
  type DeploymentVersion,
  type GitReposResult,
  type PreviewMode,
  type WorkflowPreview,
  type AppRow,
} from '../lib/api';
import { ApiError as TeamApiError } from '../lib/api.generated';
import { Ic } from '../lib/icons';
import { act, reads, refreshLive, useLive } from '../lib/live';
import { DEV_MOCK } from '../lib/mock';
import { Page } from '../components/layout';
import { relativeTime } from '../lib/format';
import { TrafficChart } from '../components/TrafficChart';
import { BoundScopes } from './BoundScopes';
import { HostedProject, type LinkedProject } from '../components/HostedProject';
import { PushBuildsSetting, type PushBuildsState } from '../components/PushBuildsSetting';
import { EnvironmentSwitcher } from '../components/EnvironmentSwitcher';
import { isPlainClick, teamPath } from '../lib/router';
import { card, CopyButton, OriginTag, Pill, PageTitle, MonoTag, type PillKind } from '../components/ui';

/**
 * The owner's half of an app (builder-plane.md Phase 4; D-83 step 1, #3530). This used to be
 * a page of its own, Verticals, beside Apps; the two are one object now, the app. What is
 * here is what only the team that pushes an app sees of it: its pushed versions, their
 * admission, promotion to `prod` (every channel of a PRIVATE app, prod included — rollback is
 * promoting an older version; prod of a LISTED app stays a staff decision), the go-live
 * history, previews, and the ways an app comes from code — the GitHub import with its
 * one-click CI scaffold, and the CLI push.
 *
 * Where it is drawn: the app's page across its installs (`/verticals/<slug>`, which is every
 * link that named a vertical) and, for an install, that install's Deployments tab. The Apps
 * list carries the add-from-code section. A team that installed somebody else's listed app
 * reaches none of it: nothing of a publisher's versions is drawn for an install.
 */

// A Map, not an object literal: an admission named like an Object.prototype key must not find one.
const ADMISSION_PILL = new Map<string, PillKind>([
  ['admitted', 'success'],
  ['pending', 'warning'],
  ['rejected', 'danger'],
]);

/** Which channels point at a given version id. */
function channelsFor(d: Deployment, versionId: string): string[] {
  return d.channels.filter((c) => c.versionId === versionId).map((c) => c.channel);
}

const CHANNEL_PILL = new Map<string, PillKind>([['prod', 'success']]);

/** A table column grows to its content, so a cell that ellipsizes also says how wide it may get. */
const ellipsis: CSSProperties = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/**
 * The versions table's shape, shared by both tables that list versions so the two cannot drift.
 * `Version` is the widest column on purpose: a prerelease tag (`0.4.0-beta.7`) plus the
 * schema-change badge used to share 1.2fr with the push origin, which is the longest thing
 * in the row (`owner/repo@1a2b3c4`). Origin moved to `Pushed`, where it reads as one fact —
 * when the push happened and where it came from — and the promote column gave up the room
 * it was holding for a single small button.
 */
export function versionColumns(
  d: Deployment,
  busy: boolean,
  onPromote: (versionId: string, channel: 'prod') => void,
): TableColumn<DeploymentVersion>[] {
  // Only offer a channel the platform actually SERVES. `prod` is the sole serving pointer
  // (dev/staging are write-only — no reader consults them, issue #509 §2), so we never render
  // a button that does nothing. A PRIVATE vertical's prod is self-serve — which is also how
  // rollback works (promote the older version); a LISTED vertical's prod is a staff decision,
  // so it has no self-serve promote at all (use a preview to exercise a version, ask (d)).
  const channels = d.listed ? ([] as const) : (['prod'] as const);
  return [
    {
      header: 'Version',
      render: (v) => (
        <span style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ fontFamily: 'var(--font-mono)' }}>{v.version}</span>
          {/* #286: promoting this version migrates every instance's data in place —
              the badge is the at-a-glance half of the acknowledgement gate. */}
          {v.schemaChange && <Pill kind="warning">schema change</Pill>}
        </span>
      ),
    },
    {
      header: 'Pushed',
      // When the push landed, and where it came from — the repo's deploy workflow vs
      // someone's terminal. Relative, because "3d ago" is the question being asked here;
      // the exact instant is one hover away rather than eating the column.
      render: (v) => (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, color: 'var(--text-secondary)' }}>
          <span style={{ fontSize: 12.5, whiteSpace: 'nowrap' }} title={new Date(v.createdAt).toLocaleString()}>
            {relativeTime(v.createdAt)}
          </span>
          <OriginTag origin={v.origin} />
        </span>
      ),
    },
    {
      header: 'Admission',
      render: (v) => <Pill kind={ADMISSION_PILL.get(v.admission) ?? 'neutral'}>{v.admission}</Pill>,
    },
    {
      header: 'Channels',
      render: (v) => {
        const here = channelsFor(d, v.id);
        return (
          <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {here.length === 0 ? (
              <span style={{ color: 'var(--text-tertiary)' }}>—</span>
            ) : (
              here.map((ch) => (
                <Pill key={ch} kind={CHANNEL_PILL.get(ch) ?? 'neutral'}>
                  {ch}
                </Pill>
              ))
            )}
          </span>
        );
      },
    },
    {
      header: 'Promote',
      align: 'right',
      render: (v) => {
        const here = channelsFor(d, v.id);
        return (
          <span style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            {/* Only an ADMITTED RELEASE can be promoted: a prerelease is a preview or test build. */}
            {channels.map((ch) =>
              here.includes(ch) ? null : (
                <Button
                  key={ch}
                  variant="ghost"
                  size="sm"
                  disabled={v.admission !== 'admitted' || isPrereleaseVersion(v.version) || busy}
                  title={isPrereleaseVersion(v.version) ? 'A prerelease is a preview or test build; production moves to releases alone.' : undefined}
                  onClick={() => onPromote(v.id, ch)}
                >
                  → {ch}
                </Button>
              ),
            )}
          </span>
        );
      },
    },
  ];
}

/**
 * The prod go-live timeline — every promotion ever made, newest first, with who and
 * exactly when. Rolling back is promoting the older version again (a new history entry,
 * never a rewrite); the recorded instant is also what a point-in-time data restore
 * would rewind to, which is why it is kept here and not reconstructed later.
 */
function ProdHistory({
  d,
  busy,
  onPromote,
}: {
  d: Deployment;
  busy: boolean;
  onPromote: (versionId: string, channel: 'prod') => void;
}) {
  const [open, setOpen] = useState(false);
  const history = useLive(open ? reads.listChannelHistory({ slug: d.slug, channel: 'prod' }) : undefined);
  const prod = d.channels.find((c) => c.channel === 'prod');

  if (!prod) return null; // never went live — nothing to roll back to
  const label = (id: string) => d.versions.find((v) => v.id === id)?.version ?? id;

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <a
        href="#"
        onClick={(e) => {
          e.preventDefault();
          setOpen(!open);
        }}
        style={{ fontSize: 12, color: 'var(--text-tertiary)', width: 'fit-content' }}
      >
        {open ? 'Hide go-live history' : 'Go-live history'}
      </a>
      {open &&
        (history.status === 'refused' || history.status === 'failed' ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>History is unavailable right now.</div>
        ) : history.status !== 'ready' ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading…</div>
        ) : history.data.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>No promotions recorded yet.</div>
        ) : (
          <div style={{ ...card, overflow: 'hidden' }}>
            <Table
              label="Go-live history"
              rows={history.data}
              rowKey={(h) => h.id}
              columns={[
                { header: 'Went live', render: (h) => <MonoTag>{label(h.versionId)}</MonoTag> },
                {
                  header: 'Replaced',
                  render: (h) => (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 12.5 }}>
                      {h.fromVersionId ? label(h.fromVersionId) : '—'}
                    </span>
                  ),
                },
                {
                  header: 'When',
                  render: (h) => (
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                      {new Date(h.at).toLocaleString()}
                    </span>
                  ),
                },
                {
                  header: '',
                  align: 'right',
                  render: (h) => (
                    <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      {/* Current prod gets no button; anything older can come back. */}
                      {h.versionId === prod.versionId || d.listed ? null : (
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => onPromote(h.versionId, 'prod')}>
                          Roll back
                        </Button>
                      )}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        ))}
    </div>
  );
}

/**
 * Previews & environments (#509) — the builder-facing half of `substrat preview`. A
 * non-production environment is not a second channel; it is a scope with data bound to a
 * version, at its own URL. Create one of an admitted version (fork prod, or a clean-room
 * `empty` scope); pin it and give it a custom domain to make a long-lived test environment
 * (crm-test.…). Available for a vertical you own whether private or listed (#513).
 */
function PreviewsPanel({ teamId, d, busy }: { teamId: string; d: Deployment; busy: boolean }) {
  const live = useLive(reads.listPreviews({ slug: d.slug }));
  const previews = live.data ?? null;
  const [refused, setErr] = useState<string | null>(null);
  // 501 = no shared control plane (embedded/self-host) — the surface simply isn't available.
  const err = refused ?? (previews === null && live.error && live.error.status !== 501 ? live.error.message : null);
  const [working, setWorking] = useState(false);
  const admitted = useMemo(() => d.versions.filter((v) => v.admission === 'admitted'), [d.versions]);

  // Create form.
  const [tag, setTag] = useState('');
  const [versionId, setVersionId] = useState('');
  const [pin, setPin] = useState(false);
  const [empty, setEmpty] = useState(false);
  // Per-preview inline "attach domain" input, keyed by tag.
  const [domainFor, setDomainFor] = useState<string | null>(null);
  const [domain, setDomain] = useState('');

  const create = async () => {
    if (!tag || !versionId) return;
    setWorking(true);
    setErr(null);
    try {
      await act(() => teamApi(teamId).createPreview({ slug: d.slug, tag, versionId, ...(pin ? { ttlHours: null } : {}), ...(empty ? { empty: true } : {}) }));
      setTag('');
      setVersionId('');
      setPin(false);
      setEmpty(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'could not create preview');
    } finally {
      setWorking(false);
    }
  };

  const remove = async (t: string) => {
    setWorking(true);
    setErr(null);
    try {
      await act(() => teamApi(teamId).deletePreview({ slug: d.slug, tag: t }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'could not delete preview');
    } finally {
      setWorking(false);
    }
  };

  const attachDomain = async (t: string) => {
    if (!domain) return;
    setWorking(true);
    setErr(null);
    try {
      await act(() => teamApi(teamId).bindPreviewDomain({ slug: d.slug, tag: t, domain }));
      setDomain('');
      setDomainFor(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'could not attach domain');
    } finally {
      setWorking(false);
    }
  };

  // No shared plane, or the vertical has no admitted version to preview — nothing to show.
  if (previews === null && err === null) return null;
  const disabled = busy || working;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>Previews &amp; environments</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          A non-production environment is a scope with data bound to a version, at its own URL. Pin one and add a
          custom domain to make a long-lived test environment.
        </p>
      </div>

      {previews && previews.length > 0 && (
        <div style={{ ...card, overflow: 'hidden' }}>
          <Table
            label="Previews"
            rows={previews}
            rowKey={(p) => p.scopeId}
            columns={[
              { header: 'Tag', render: (p) => <span style={{ fontWeight: 500 }}>{p.tag ?? '—'}</span> },
              {
                header: 'Version',
                render: (p) => <MonoTag>{d.versions.find((v) => v.id === p.versionId)?.version ?? '—'}</MonoTag>,
              },
              {
                header: 'URL',
                render: (p) => (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {p.url ? (
                      <>
                        <a href={p.url} target="_blank" rel="noreferrer" style={{ ...ellipsis, maxWidth: 280 }}>
                          {p.hostname}
                        </a>
                        <CopyButton text={p.url} size={12} />
                      </>
                    ) : (
                      <span style={{ color: 'var(--text-tertiary)' }}>—</span>
                    )}
                  </span>
                ),
              },
              {
                header: 'Expiry',
                render: (p) =>
                  p.expiresAt === null ? (
                    <Pill kind="info">pinned</Pill>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      {new Date(p.expiresAt).toLocaleDateString()}
                    </span>
                  ),
              },
              {
                header: 'Actions',
                align: 'right',
                render: (p) => (
                  <span style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setDomainFor(domainFor === p.tag ? null : p.tag)}>
                      Domain
                    </Button>
                    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => remove(p.tag!)} style={{ color: 'var(--status-danger-fg)' }}>
                      Delete
                    </Button>
                  </span>
                ),
              },
            ]}
          />
        </div>
      )}

      {domainFor && (
        <div style={{ ...card, padding: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Custom domain for <strong>{domainFor}</strong>:
          </span>
          <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="crm-test.ahero.se" style={{ minWidth: 220 }} />
          <Button size="sm" disabled={disabled || !domain} onClick={() => attachDomain(domainFor)}>
            Add domain
          </Button>
          <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
            Lands pending — publish the DNS records it returns, then it goes live.
          </span>
        </div>
      )}

      <div style={{ ...card, padding: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="tag (e.g. test, pr-42)" style={{ minWidth: 150 }} />
        <Select
          size="sm"
          value={versionId}
          onChange={(e) => setVersionId(e.target.value)}
          style={{ minWidth: 160 }}
          options={[{ value: '', label: 'version…' }, ...admitted.map((v) => ({ value: v.id, label: v.version }))]}
        />
        <Checkbox label="pin (test env)" checked={pin} onChange={setPin} style={{ fontSize: 12.5 }} />
        <Checkbox label="clean room" checked={empty} onChange={setEmpty} style={{ fontSize: 12.5 }} />
        <Button size="sm" disabled={disabled || !tag || !versionId} onClick={create}>
          New preview
        </Button>
        {admitted.length === 0 && (
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>No admitted version to preview yet.</span>
        )}
      </div>

      {err && <p style={{ margin: 0, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{err}</p>}
    </div>
  );
}

/**
 * The vertical's recorded deploy/preview/provision failures (#559) — why a red CI run
 * was red, from the platform's durable record, without asking staff. A `reference` is
 * Cloudflare's redacted-fault handle: it means the failure was the platform's (not the
 * pushed code), and the handle is what a support ticket needs. Empty = nothing recent —
 * the panel renders nothing rather than an empty table.
 */
/**
 * The chart half of release health (#1236): 24 hours of traffic with every push
 * and go-live drawn on it, so "did this push break anything" is a shape rather
 * than a table read.
 *
 * `available: false` is SAID, not swallowed. A plane can serve the window
 * aggregates the ledger above reads and have no time dimension at all, and the
 * whole point of the flag is that "I could not look" and "nobody called" are
 * different answers — collapsing both to a missing chart re-introduces exactly
 * the misreading. A failed fetch is the one silent case: an older worker has no
 * route to answer, which costs the chart and should not annotate the panel.
 */
function TrafficPanel({ slug }: { slug: string }) {
  // Nothing when it fails: a worker or plane predating the route costs the chart, not the panel.
  const series = useLive(reads.getDeploymentTraffic({ slug, hours: 24 })).data;

  if (!series) return null;
  if (!series.available) {
    return (
      <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        Traffic over time is not available on this plane — the figures above are window totals, and no
        chart is drawn rather than one that would read as silence.
      </p>
    );
  }
  if (series.buckets.length === 0) return null;
  return <TrafficChart buckets={series.buckets} markers={series.markers} bucketMinutes={series.bucketMinutes} />;
}

/**
 * The release ledger (#1236): every version with its adoption and health facts —
 * "did this push break anything" and "is anyone still on the broken one" in one
 * table. Traffic distinguishes unknown from quiet: an unconfigured metrics
 * plane renders as an em dash, never as zero, because "the broken version went
 * quiet" is exactly the misreading that would invite. Newest eight versions —
 * the ledger is a health view, not the archive (the Versions table above is).
 */
function ReleasesPanel({ d }: { d: Deployment }) {
  // Nothing when it fails: a worker or plane predating the route costs the panel, not the page.
  const view = useLive(reads.getDeploymentReleases({ slug: d.slug })).data;

  if (!view || view.releases.length === 0) return null;
  const rows = view.releases.slice(0, 8);

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>Releases</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          Each version with where it runs and how it behaves: failures from the 90-day record,
          traffic from the last 24 hours{view.metricsAvailable ? '' : ' (metrics unavailable on this plane)'}.
        </p>
      </div>
      <TrafficPanel slug={d.slug} />
      <div style={{ ...card, overflow: 'hidden' }}>
        <Table
          label="Releases"
          rows={rows}
          rowKey={(r) => r.versionId}
          columns={[
            {
              header: 'Version',
              render: (r) => (
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <MonoTag>{r.version}</MonoTag>
                  {r.schemaChange && (
                    <span title="updating to this version crosses a migration boundary" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      schema
                    </span>
                  )}
                </span>
              ),
            },
            {
              header: 'Pushed',
              render: (r) => (
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }} title={r.origin ? `pushed via ${r.origin}` : undefined}>
                  {new Date(r.pushedAt).toLocaleString()}
                </span>
              ),
            },
            {
              header: 'Went live',
              render: (r) => (
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                  {r.wentLiveAt ? new Date(r.wentLiveAt).toLocaleString() : <span style={{ color: 'var(--text-tertiary)' }}>—</span>}
                </span>
              ),
            },
            {
              header: 'Where it runs',
              render: (r) => (
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {r.isProd && <Pill kind="success">prod</Pill>}
                  {r.isProd && !r.isServing && (
                    <Pill kind="warning">serve pending</Pill>
                  )}
                  {(r.scopesPinned > 0 || (r.isProd && view.scopesTrackingProd > 0)) && (
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {r.scopesPinned > 0 ? `${r.scopesPinned} pinned` : ''}
                      {r.scopesPinned > 0 && r.isProd && view.scopesTrackingProd > 0 ? ' · ' : ''}
                      {r.isProd && view.scopesTrackingProd > 0 ? `${view.scopesTrackingProd} following prod` : ''}
                    </span>
                  )}
                  {!r.isProd && r.scopesPinned === 0 && <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>—</span>}
                </span>
              ),
            },
            {
              header: 'Failures',
              render: (r) =>
                r.failures > 0 ? (
                  <Pill kind={r.failures >= 3 ? 'danger' : 'warning'}>{r.failures}</Pill>
                ) : (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>0</span>
                ),
            },
            {
              header: 'Traffic (24h)',
              render: (r) => (
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                  {r.requests === null ? (
                    <span title="metrics unavailable — unknown, not zero" style={{ color: 'var(--text-tertiary)' }}>
                      —
                    </span>
                  ) : (
                    <>
                      {r.requests.toLocaleString()} req
                      {r.errors !== null && r.errors > 0 && (
                        <span style={{ color: 'var(--status-danger-fg)' }}> · {r.errors} err</span>
                      )}
                    </>
                  )}
                </span>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}

function IssuesPanel({ d }: { d: Deployment }) {
  // Nothing when it fails: a worker or plane predating the route costs the panel, not the page.
  const rows = useLive(reads.listDeploymentIssues({ slug: d.slug })).data;

  // Rendered only when grouping actually compresses — a recurred shape. A list
  // of singletons is already its own best summary, and the flat panel below has it.
  if (!rows || rows.length === 0 || !rows.some((g) => g.count >= 2)) return null;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>Recurring failures</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          The rows below, grouped by shape — operation, stage, error code — so a retried failure
          reads as one line with a count, not a page of copies. Counts cover the last 90 days of
          record.
        </p>
      </div>
      <div style={{ ...card, overflow: 'hidden' }}>
        <Table
          label="Recurring failures"
          rows={rows}
          rowKey={(g) => g.fingerprint}
          columns={[
            { header: 'Count', width: 64, render: (g) => <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{g.count}×</span> },
            {
              header: 'Shape',
              render: (g) => (
                <span>
                  <MonoTag>{g.operation}</MonoTag>
                  {g.stage && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}> · {g.stage}</span>}
                  {g.code && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}> · {g.code}</span>}
                </span>
              ),
            },
            {
              header: 'Origin',
              render: (g) => (
                <Pill kind={g.origin === 'platform' ? 'danger' : g.origin === 'provider' ? 'warning' : 'neutral'}>
                  {g.origin ?? 'unclassified'}
                </Pill>
              ),
            },
            {
              header: 'Last seen',
              render: (g) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{new Date(g.lastSeen).toLocaleString()}</span>,
            },
            {
              header: 'Latest detail',
              render: (g) => (
                <span title={g.lastMessage} style={{ ...ellipsis, maxWidth: 320, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {g.lastMessage}
                </span>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}

function FailuresPanel({ d }: { d: Deployment }) {
  // Nothing when it fails: a worker or plane predating the route costs the panel, not the page.
  const rows = useLive(reads.listDeploymentFailures({ slug: d.slug })).data;

  if (!rows || rows.length === 0) return null;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>Recent failures</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          What the platform could not do, newest first. A <code>reference</code> is a Cloudflare
          support handle — the failure was platform-side, not your code.
        </p>
      </div>
      <div style={{ ...card, overflow: 'hidden' }}>
        <Table
          label="Recent failures"
          rows={rows}
          rowKey={(f) => f.id}
          columns={[
            { header: 'When', render: (f) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, whiteSpace: 'nowrap' }}>{new Date(f.at).toLocaleString()}</span> },
            {
              header: 'Operation',
              render: (f) => (
                <span>
                  <MonoTag>{f.operation}</MonoTag>
                  {f.stage && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}> · {f.stage}</span>}
                </span>
              ),
            },
            {
              header: 'Status',
              render: (f) => <Pill kind={f.status !== null && f.status >= 500 ? 'danger' : 'warning'}>{f.status ?? '—'}</Pill>,
            },
            {
              header: 'Detail',
              render: (f) => (
                <span title={f.message} style={{ ...ellipsis, maxWidth: 240, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {f.message}
                </span>
              ),
            },
            {
              header: 'Reference',
              render: (f) => (
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  {f.reference ? (
                    <>
                      <span style={{ ...ellipsis, maxWidth: 160, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                        {f.reference}
                      </span>
                      <CopyButton text={f.reference} size={12} />
                    </>
                  ) : (
                    <span style={{ color: 'var(--text-tertiary)' }}>—</span>
                  )}
                </span>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}

/**
 * What the owner of an app sees of it beyond one install's own state: the go-live history
 * with its rollback, previews, push issues and failed deploys. Drawn on the app's page across
 * its installs and on an owned install's Deployments tab — the same panels, so the two
 * cannot drift. Never drawn for an install of somebody else's app.
 */
export function OwnerPanels({
  teamId,
  d,
  busy,
  onPromote,
}: {
  teamId: string;
  d: Deployment;
  busy: boolean;
  onPromote: (versionId: string, channel: 'prod') => void;
}) {
  return (
    <>
      <ProdHistory d={d} busy={busy} onPromote={onPromote} />
      <PreviewsPanel teamId={teamId} d={d} busy={busy} />
      <IssuesPanel d={d} />
      <FailuresPanel d={d} />
    </>
  );
}

/**
 * The app across its installs (`/verticals/<slug>`), for the team that pushes it. Every
 * link that named a vertical lands here, on what it always showed — every pushed version,
 * self-serve promotion, the go-live history, the installs bound to it — now drawn as the
 * app, in its production environment, with this team's own installs one click away.
 */
export function VerticalDetail({
  teamId,
  d,
  deployments,
  installs,
  busy,
  onPromote,
  onRemove,
  onBack,
  onOpenInstall,
}: {
  /** The team the tab is on: every call below names it in its own URL (#2170). */
  teamId: string;
  d: Deployment;
  /** Every vertical this team owns — where a Move can land, and what a rename left behind. */
  deployments: readonly Deployment[];
  /** This team's installs of the app: its production installs, here. */
  installs: readonly AppRow[];
  busy: boolean;
  onPromote: (versionId: string, channel: 'prod') => void;
  onRemove: () => void;
  onBack: () => void;
  onOpenInstall: (scopeId: string) => void;
}) {
  const prod = d.channels.find((c) => c.channel === 'prod');
  // Pressing Remove opens Bound scopes: whatever would refuse the removal is listed there.
  const [manageInstalls, setManageInstalls] = useState(false);
  return (
    <Page>
      <div style={{ display: 'grid', gap: 20 }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              onBack();
            }}
            style={{ fontSize: 12.5, color: 'var(--text-tertiary)', width: 'fit-content' }}
          >
            ← All apps
          </a>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 20 }}>{d.name}</h2>
            <MonoTag>{d.displaySlug}</MonoTag>
            {/* Marketplace visibility (marketplace-publish.md §2): private on push; the
                staff-reviewed publish action flips it. */}
            <Pill kind={d.listed ? 'success' : 'neutral'}>{d.listed ? 'Published' : 'Private'}</Pill>
            <EnvironmentSwitcher />
            <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'baseline', gap: 12 }}>
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                {prod ? (
                  <>
                    prod at <MonoTag>{d.versions.find((v) => v.id === prod.versionId)?.version ?? prod.versionId}</MonoTag>
                  </>
                ) : (
                  'not in production'
                )}
              </span>
              {/* Removing a PUBLISHED vertical is a staff decision (same split as prod
                  promotion), so the button only renders while it's private. */}
              {!d.listed && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setManageInstalls(true);
                    onRemove();
                  }}
                  style={{ color: 'var(--status-danger-fg)' }}
                >
                  Remove
                </Button>
              )}
            </span>
          </div>
          <TeamInstalls installs={installs} onOpen={onOpenInstall} />
        </div>
        {/* Above the versions on purpose: it is what a refused Remove is counting, and a
            vertical with no versions can still back installs (the rename case). */}
        {/* Keyed by vertical: the section holds a selection, an open dialog and typed text, and
            a request still in flight must not land on the NEXT vertical's page. */}
        <BoundScopes
          key={d.slug}
          teamId={teamId}
          d={d}
          all={deployments}
          expanded={manageInstalls}
          onExpand={() => setManageInstalls(true)}
          // The Releases panel counts the same installs (pinned / following prod).
          onChanged={refreshLive}
        />
        {d.versions.length === 0 ? (
          <div style={{ padding: 16, color: 'var(--text-tertiary)', fontSize: 13 }}>
            No versions yet — <code>substrat push</code> one.
          </div>
        ) : (
          <>
            <div style={{ display: 'grid', gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>Versions</h3>
              <div style={{ ...card, overflow: 'hidden' }}>
                <Table label="Versions" columns={versionColumns(d, busy, onPromote)} rows={d.versions} rowKey={(v) => v.id} />
              </div>
            </div>
            <ReleasesPanel d={d} />
            <OwnerPanels teamId={teamId} d={d} busy={busy} onPromote={onPromote} />
          </>
        )}
      </div>
    </Page>
  );
}

/**
 * This team's installs of the app, each opening its own page with the four tabs. An app
 * pushed and never installed here says so, rather than leaving the reader to wonder where
 * its data is.
 */
function TeamInstalls({ installs, onOpen }: { installs: readonly AppRow[]; onOpen: (scopeId: string) => void }) {
  if (installs.length === 0) {
    return <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Not installed in this team yet — create an app from it to give it data and a hostname.</div>;
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
      <span>Installed here:</span>
      {installs.map((a) => (
        <a
          key={a.app_scope_id}
          href={teamPath(`/apps/${a.app_scope_id}/overview`)}
          onClick={(e) => {
            if (!isPlainClick(e)) return;
            e.preventDefault();
            onOpen(a.app_scope_id);
          }}
          style={{ color: 'var(--text-link)' }}
        >
          {a.name}
          {a.hostname && <span style={{ fontFamily: 'var(--font-mono)', marginLeft: 6, color: 'var(--text-tertiary)' }}>{a.hostname}</span>}
        </a>
      ))}
    </div>
  );
}

/**
 * Where an app comes from code: the GitHub import with its CI scaffold, and the CLI push.
 * It was the foot of the Verticals page; it is the foot of the Apps list now, beside the
 * catalog's Create App, since both are how an app comes to exist.
 */
export function AddFromCode({ teamId, loadGitRepos }: { teamId: string; loadGitRepos: (account?: string) => Promise<GitReposResult> }) {
  // The repo picked for CI setup — swaps the import section for the scaffold panel.
  const [repo, setRepo] = useState<{ fullName: string; branch: string; account?: string } | null>(null);
  const [git, setGit] = useState<GitReposResult | null>(null);
  // Which connected GitHub account (namespace) the repo list shows — undefined = default.
  const [gitAccount, setGitAccount] = useState<string | undefined>(undefined);
  const [gitError, setGitError] = useState(false);
  useEffect(() => {
    let live = true;
    setGit(null);
    setGitError(false);
    loadGitRepos(gitAccount)
      .then((r) => live && setGit(r))
      .catch(() => live && setGitError(true));
    return () => {
      live = false;
    };
  }, [loadGitRepos, gitAccount]);

  return (
    <div id="from-code" style={{ display: 'grid', gap: 12 }}>
      <h3 style={{ margin: 0, fontSize: 15 }}>Add an app from code</h3>
      {repo ? (
        <RepoDeploy teamId={teamId} repo={repo} onBack={() => setRepo(null)} onDone={() => setRepo(null)} />
      ) : (
        <div className="t-stack" style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 16, alignItems: 'start' }}>
          <GitImportCard teamId={teamId} git={git} error={gitError} onPick={setRepo} onSelectAccount={setGitAccount} />
          <CliPushPanel />
        </div>
      )}
    </div>
  );
}

/** One vertical card's header row — name, slug, visibility, prod — as blocks. */
function VerticalHeadSkeleton({ title }: { title: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <Skeleton w={160} h={title} />
      <Skeleton w={84} h={18} r={4} />
      <Skeleton w={64} h={20} r={999} />
      <span style={{ marginLeft: 'auto' }}>
        <Skeleton w={120} h={12} />
      </span>
    </div>
  );
}

/** A versions table's rows as blocks — the card the loaded page draws, at its row height. */
function VersionRowsSkeleton({ rows }: { rows: number }) {
  return (
    <div style={{ ...card, overflow: 'hidden' }}>
      {Array.from({ length: rows + 1 }, (_, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 16, height: i === 0 ? 36 : 44, padding: '0 16px', borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)' }}>
          <Skeleton w={i === 0 ? 60 : 72} h={i === 0 ? 10 : 12} />
          <Skeleton w="22%" h={i === 0 ? 10 : 12} />
          <Skeleton w="18%" h={i === 0 ? 10 : 12} />
          <span style={{ marginLeft: 'auto' }}>
            <Skeleton w={i === 0 ? 40 : 72} h={i === 0 ? 10 : 24} r={i === 0 ? 6 : 8} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** A deep-linked vertical while the team's verticals are read: its page's header and versions. */
export function VerticalDetailSkeleton() {
  return (
    <Page>
      <SkeletonRegion label="Loading app…" style={{ display: 'grid', gap: 20 }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Skeleton w={90} h={12} />
          <VerticalHeadSkeleton title={20} />
        </div>
        <div style={{ display: 'grid', gap: 8 }}>
          <Skeleton w={70} h={15} />
          <VersionRowsSkeleton rows={5} />
        </div>
      </SkeletonRegion>
    </Page>
  );
}

/**
 * The CLI alternative to the repo import — the same push seam, from a terminal.
 * The command carries no flags on purpose: run from the vertical's directory,
 * `push` derives the slug from package.json and auto-bumps the version, so the
 * shortest command is also the correct one (and it fits the narrow column).
 */
function CliPushPanel() {
  const cmd = 'npx @substrat-run/cli push';
  return (
    <div style={{ background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>Or push from your terminal</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 32, padding: '0 10px', background: 'var(--surface-card)', border: '1px solid var(--border-default)', borderRadius: 6, fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-primary)', minWidth: 0 }}>
        <span style={{ color: 'var(--text-tertiary)' }}>$</span>
        <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflowX: 'auto' }}>{cmd}</span>
        <CopyButton text={cmd} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
        Run <span style={{ fontFamily: 'var(--font-mono)' }}>login</span> first, then push from your app's directory —
        the name comes from package.json and the version bumps itself. Add{' '}
        <span style={{ fontFamily: 'var(--font-mono)' }}>--promote prod</span> to go live in one step.
      </div>
    </div>
  );
}

/**
 * Connect GitHub, then list + import repos. Picking one opens the CI scaffold panel.
 * Several GitHub accounts (namespaces, Vercel-style) may be connected; the picker
 * switches which account's repos are listed, and connecting another account is the
 * same App-install flow as the first.
 */
function GitImportCard({ teamId, git, error, onPick, onSelectAccount }: { teamId: string; git: GitReposResult | null; error: boolean; onPick: (repo: { fullName: string; branch: string; account?: string }) => void; onSelectAccount: (account: string) => void }) {
  const [filter, setFilter] = useState('');
  // A refused connect (no permission, GitHub not configured here) is said in the card, not swallowed.
  const [connectError, setConnectError] = useState<string>();
  const connect = () => void connectGithub(teamId).catch((e: Error) => setConnectError(e.message));
  const repos = git?.repos ?? [];
  const shown = filter.trim() ? repos.filter((r) => r.fullName.toLowerCase().includes(filter.toLowerCase())) : repos;

  return (
    <div style={{ ...card, overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '16px 16px 12px', borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Import a Git repository</span>
          {git?.connected && git.accounts.length > 1 ? (
            <Select
              options={git.accounts}
              value={git.account ?? git.accounts[0]}
              onChange={(e) => onSelectAccount(e.target.value)}
              style={{ width: 170, fontFamily: 'var(--font-mono)', fontSize: 12 }}
            />
          ) : git?.connected && git.account ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 24, padding: '0 8px', border: '1px solid var(--border-default)', borderRadius: 6, background: 'var(--surface-card)', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              {git.account}
            </span>
          ) : null}
        </div>
        {git?.connected && (
          <Input placeholder="Search repositories…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ flex: 1 }} />
        )}
      </div>

      {connectError && <div style={{ padding: '12px 16px 0', fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{connectError}</div>}
      {error ? (
        <div style={{ padding: '20px 16px', fontSize: 12.5, color: 'var(--status-danger-fg)' }}>Couldn’t load repositories — try again.</div>
      ) : git === null ? (
        <div style={{ padding: '20px 16px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading repositories…</div>
      ) : !git.configured ? (
        <div style={{ padding: '20px 16px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          GitHub import isn’t set up on this deployment yet. Push from your terminal instead →
        </div>
      ) : !git.connected ? (
        <div style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Connect GitHub to import a repository and push a version on every push.</div>
          <Button onClick={connect}>Connect GitHub</Button>
        </div>
      ) : shown.length === 0 ? (
        <div style={{ padding: '20px 16px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          {repos.length === 0 ? 'No repositories granted yet.' : 'No repositories match your search.'}
        </div>
      ) : (
        shown.map((r) => (
          <div key={r.fullName} style={{ display: 'flex', alignItems: 'center', gap: 10, height: 52, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--brand-600)' }} />
            <span style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
              <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{r.fullName}</span>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{`${r.private ? 'Private' : 'Public'} · default ${r.defaultBranch}`}</span>
            </span>
            <Button variant="secondary" size="sm" onClick={() => onPick({ fullName: r.fullName, branch: r.defaultBranch, account: git?.account ?? undefined })}>Import</Button>
          </div>
        ))
      )}

      {git?.connected && (
        <div style={{ padding: '12px 16px', fontSize: 12, color: 'var(--text-tertiary)' }}>
          Missing a repository?{' '}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              connect();
            }}
          >
            Adjust the GitHub App’s access
          </a>
          {' · '}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              // Same install flow — pick a different org/user on GitHub's chooser and
              // it lands as an additional namespace next to the ones already here.
              connect();
            }}
          >
            Connect another GitHub account
          </a>
        </div>
      )}
    </div>
  );
}

/**
 * What one-click setup did to the vertical's project repository (#2953). The outcome is the
 * plane's word, so one this view does not know is shown by its reason, like a refusal.
 */
type SetupProject = { outcome: string; reason?: string };

/**
 * One sentence on the project a release builds from. A refused or unavailable one names its
 * reason: the workflow still deploys, but a release the platform builds itself reads the project.
 */
function ProjectRepositoryLine({ project, repo, vertical }: { project: SetupProject; repo: string; vertical: string }) {
  const mono = { fontFamily: 'var(--font-mono)' } as const;
  if (project.outcome === 'created' || project.outcome === 'unchanged' || project.outcome === 'repointed') {
    return (
      <span>
        <span style={mono}>{vertical}</span> {project.outcome === 'unchanged' ? 'builds' : 'now builds'} from{' '}
        <span style={mono}>{repo}</span>: the platform builds each release from one of its commits.
      </span>
    );
  }
  return (
    <span>
      <span style={mono}>{repo}</span>{' '}
      {project.outcome === 'unavailable' ? 'could not be made the project repository, and re-running setup tries again: ' : 'was not made the project repository: '}
      {(project.reason ?? 'no reason was given').replace(/\.$/, '')}.
    </span>
  );
}

/**
 * Deploy-from-GitHub (customer CI, one-click). A repo can't be provisioned directly —
 * building arbitrary repo code server-side is the model-A gap (self-serve-deploy.md) —
 * so the shipping path is CI: pick a branch and Set up deployment mints a tenant-scoped
 * push token, writes it as the repo's `SUBSTRAT_SERVICE_TOKEN` secret, and commits the
 * workflow — which triggers the first run immediately. The first version lands *pending*
 * in the list above. The copy-paste manual path remains as the fallback (older App
 * installations may lack the write permissions until re-approved).
 */
function RepoDeploy({ teamId, repo, onBack, onDone }: { teamId: string; repo: { fullName: string; branch: string; account?: string }; onBack: () => void; onDone: () => void }) {
  const [branches, setBranches] = useState<string[] | null>(null);
  const [branch, setBranch] = useState(repo.branch);
  // Monorepo: the vertical's directory inside the repo. Empty = the repo root (the common
  // case). Trimmed of the decorations people paste (`./`, a trailing `/`) before sending.
  const [path, setPath] = useState('');
  const packageDir = path.trim().replace(/^\.\//, '').replace(/\/+$/, '') || undefined;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ workflowPath: string; workflowUpdated: boolean; vertical: string; previews: PreviewMode; project: SetupProject } | null>(null);
  const [needsPermissions, setNeedsPermissions] = useState(false);
  const [error, setError] = useState<string>();
  const [manual, setManual] = useState(false);
  // Preview every PR, or only the PRs somebody asks to see (the default: hosted builds queue per
  // vertical and every preview copies prod's data). Read from the repo's link, which holds an
  // explicit choice; sent only once changed here, so a re-run keeps that choice.
  const [previews, setPreviews] = useState<PreviewMode>('on-request');
  const [previewsTouched, setPreviewsTouched] = useState(false);
  // The link read may land after the person already chose: it must not undo that choice.
  const previewsTouchedRef = useRef(false);
  const [linked, setLinked] = useState(false);
  // The team's apps already on this repository (#2949). With several, the card asks which one it is
  // about before it reads or changes anything of one; `app` is that choice. Picking one also fills in
  // its directory, so Update deployment commits for it and not for a new app named by the repo.
  const [apps, setApps] = useState<Array<{ slug: string; path: string | null }>>([]);
  const [app, setApp] = useState<string>();
  // Building on push (D-66), a setting on the repo's link, so there is none until setup made one.
  const [pushBuilds, setPushBuilds] = useState<PushBuildsState | null>(null);
  // What the linked app builds from (#2953): asked only once there is a link, and a plane that
  // cannot say leaves the card without the choice rather than with a wrong one.
  const [project, setProject] = useState<LinkedProject | null>(null);
  const [moved, setMoved] = useState(false);
  // Consent changes made here. A link read begun before one may land after it, with the consent from before.
  const consentChanges = useRef(0);

  useEffect(() => {
    let live = true;
    teamApi(teamId)
      .listGithubBranches({ repo: repo.fullName, account: repo.account })
      .then((r) => {
        if (!live) return;
        const names = r.branches.map((b) => b.name);
        setBranches(names.length ? names : [repo.branch]);
      })
      // Branches are a nicety; the default branch always works (and dev-mock has no API).
      .catch(() => live && setBranches([repo.branch]));
    return () => {
      live = false;
    };
  }, [teamId, repo.fullName, repo.branch, repo.account]);

  useEffect(() => {
    let live = true;
    const changesBefore = consentChanges.current;
    teamApi(teamId)
      .githubRepoLink({ repo: repo.fullName, ...(app ? { slug: app } : {}) })
      .then((l) => {
        if (!live) return;
        setApps(l.apps);
        setLinked(l.linked);
        if (!previewsTouchedRef.current) setPreviews(l.previews);
        const changedSince = consentChanges.current !== changesBefore;
        setPushBuilds((s) => l.linked
          ? { consent: changedSince && s ? s.consent : l.pushBuilds, available: l.pushBuildsOn, canChange: l.canSetPushBuilds, from: l.pushBuildsFrom }
          : null);
      })
      // Unread, the server decides (stored mode, else what a first setup picks).
      .catch(() => {});
    return () => {
      live = false;
    };
    // Read again once setup is done: it made the link, or wrote it for another app. And once the
    // app was moved here: pushes to this repository can build from then on.
  }, [teamId, repo.fullName, app, done, moved]);

  useEffect(() => {
    let live = true;
    setProject(null);
    if (!linked) return;
    teamApi(teamId)
      .githubProject({ repo: repo.fullName, ...(app ? { slug: app } : {}) })
      .then((p) => live && setProject(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [teamId, repo.fullName, app, linked, done]);

  const setup = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await teamApi(teamId).setupGithubCi({ repo: repo.fullName, branch, account: repo.account, path: packageDir, ...(previewsTouched ? { previews } : {}) });
      if (result.ok) setDone(result);
      else setNeedsPermissions(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pushBuildsSetting = pushBuilds && (
    <PushBuildsSetting
      teamId={teamId}
      repo={repo.fullName}
      slug={app}
      state={pushBuilds}
      onChange={(consent) => {
        consentChanges.current += 1;
        setPushBuilds((s) => s && { ...s, consent });
      }}
    />
  );

  const hostedProject = project?.state === 'artifacts' ? (
    <HostedProject
      teamId={teamId}
      repo={repo.fullName}
      slug={app}
      branch={branch}
      project={project}
      onMoved={() => {
        setProject({ ...project, state: 'github' });
        setMoved(true);
      }}
    />
  ) : moved && project ? (
    <div role="status" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
      <ProjectRepositoryLine project={{ outcome: 'repointed' }} repo={repo.fullName} vertical={project.vertical} />
    </div>
  ) : null;

  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingBottom: 12, borderBottom: '1px solid var(--border-subtle)' }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--brand-600)' }} />
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
            {repo.fullName} <MonoTag>{branch}</MonoTag>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Push a version from GitHub on every push</div>
        </div>
        <div style={{ flex: 1 }} />
        <a href="#" onClick={(e) => { e.preventDefault(); onBack(); }} style={{ fontSize: 12.5 }}>Change</a>
      </div>

      {done ? (
        <>
          <div style={{ fontSize: 13, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Ic name="check" size={14} color="var(--status-success-fg)" /> Deployment set up — the first build is running.
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span>
              {done.workflowUpdated ? 'Updated' : 'Committed'}{' '}
              <span style={{ fontFamily: 'var(--font-mono)' }}>{done.workflowPath}</span> on{' '}
              <span style={{ fontFamily: 'var(--font-mono)' }}>{branch}</span> and stored a deploy credential scoped to your
              workspace as the repository secret <span style={{ fontFamily: 'var(--font-mono)' }}>SUBSTRAT_SERVICE_TOKEN</span>.
            </span>
            <span>
              Every push to <span style={{ fontFamily: 'var(--font-mono)' }}>{branch}</span> now builds, pushes and promotes a
              version of <span style={{ fontFamily: 'var(--font-mono)' }}>{done.vertical}</span> to prod — merge to{' '}
              <span style={{ fontFamily: 'var(--font-mono)' }}>{branch}</span> is the deploy. Roll back any time from the
              go-live history above.
            </span>
            {!hostedProject && <ProjectRepositoryLine project={done.project} repo={repo.fullName} vertical={done.vertical} />}
            <span>
              {done.previews === 'every-pr' ? (
                <>Every pull request gets a preview, and every push to it updates the preview.</>
              ) : (
                <>
                  Pull requests get a preview on request: each new one gets a comment with a <strong>Build preview</strong> link,
                  which adds the <span style={{ fontFamily: 'var(--font-mono)' }}>preview</span> label. Labelling a PR by hand does the
                  same.
                </>
              )}
            </span>
          </div>
          {hostedProject}
          {pushBuildsSetting}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
            <Button onClick={onDone}>Done</Button>
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Substrat commits a deploy workflow to your repo and stores a workspace-scoped deploy credential as a repository
            secret. Each push to the branch then builds a version and promotes it to prod — merging is the deploy, and the
            go-live history above is the rollback.
          </div>

          {apps.length > 1 && (
            <Select
              label="App on this repository"
              options={['', ...apps.map((a) => a.slug)]}
              value={app ?? ''}
              onChange={(e) => {
                const picked = apps.find((a) => a.slug === e.target.value);
                setApp(picked?.slug);
                setPath(picked?.path ?? '');
              }}
              style={{ width: 260 }}
            />
          )}
          {apps.length > 1 && (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: -8 }}>
              This repository deploys more than one of your apps. Pick the one to change, or leave it empty and give a directory below for a new one.
            </div>
          )}

          <Select
            label="Branch to deploy from"
            options={branches ?? [branch]}
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            style={{ width: 260 }}
          />

          <Input
            label="Directory in the repo (optional)"
            hint="For a monorepo: the app's package directory, e.g. apps/helpdesk. It names the deployed app and only changes under it trigger a deploy. Leave empty when the app is the repo root."
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="apps/helpdesk"
            style={{ width: 260 }}
          />

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <Checkbox
              label="Preview every PR"
              checked={previews === 'every-pr'}
              onChange={(on) => {
                setPreviews(on ? 'every-pr' : 'on-request');
                previewsTouchedRef.current = true;
                setPreviewsTouched(true);
              }}
              style={{ fontSize: 12.5 }}
            />
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              Off: a PR is previewed when someone asks — its comment carries a Build preview link, or label it{' '}
              <span style={{ fontFamily: 'var(--font-mono)' }}>preview</span>. Builds run one at a time per app, so previewing
              every push to every PR makes merges wait behind them.{linked ? ' Changing this re-commits the workflow.' : ''}
            </div>
          </div>

          {hostedProject}
          {pushBuildsSetting}

          {needsPermissions && (
            <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
              The GitHub App is missing write access on this repository (an older installation). Re-approve the App's updated
              permissions on GitHub, or{' '}
              <a href="#" onClick={(e) => { e.preventDefault(); setManual(true); }}>set it up manually</a>.{' '}
              <a href="#" onClick={(e) => { e.preventDefault(); void connectGithub(teamId).catch((err: Error) => setError(err.message)); }}>Review the App's access</a>
            </div>
          )}
          {error && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}

          {manual && <ManualCiSetup teamId={teamId} repo={repo.fullName} branch={branch} path={packageDir} previews={previews} />}

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
            <Button onClick={setup} disabled={busy || branches === null}>{busy ? 'Setting up…' : linked ? 'Update deployment' : 'Set up deployment'}</Button>
            <Button variant="ghost" onClick={onBack}>Back</Button>
            <div style={{ flex: 1 }} />
            {!manual && (
              <a href="#" onClick={(e) => { e.preventDefault(); setManual(true); }} style={{ fontSize: 12 }}>
                Set up manually instead
              </a>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** The copy-paste fallback: the same workflow the one-click path would commit. */
function ManualCiSetup({ teamId, repo, branch, path, previews }: { teamId: string; repo: string; branch: string; path?: string; previews: PreviewMode }) {
  const [preview, setPreview] = useState<WorkflowPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    // A file for other inputs (another branch, directory or preview mode) must never stay up
    // to be copied while this one loads, or after it fails.
    setPreview(null);
    setFailed(false);
    api
      .workflowPreview(teamId, repo, branch, path, previews)
      .then((p) => live && setPreview(p))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [teamId, repo, branch, path, previews, attempt]);

  if (failed) {
    return (
      <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
        Could not load the workflow.{' '}
        <a href="#" onClick={(e) => { e.preventDefault(); setAttempt((n) => n + 1); }}>Try again</a>
      </div>
    );
  }
  if (!preview) return <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading workflow…</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
        Add this workflow at <span style={{ fontFamily: 'var(--font-mono)' }}>{preview.workflowPath}</span>, and add a repository
        secret <span style={{ fontFamily: 'var(--font-mono)' }}>SUBSTRAT_SERVICE_TOKEN</span> (a deploy credential for your
        workspace — ask us for one, or use Set up deployment above to store it automatically).
      </div>
      <div style={{ position: 'relative', background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '12px 14px' }}>
        <div style={{ position: 'absolute', top: 8, right: 8 }}><CopyButton text={preview.workflow} /></div>
        <pre style={{ margin: 0, fontFamily: 'var(--font-mono)', fontSize: 12, lineHeight: 1.5, color: 'var(--text-primary)', whiteSpace: 'pre', overflowX: 'auto' }}>{preview.workflow}</pre>
      </div>
    </div>
  );
}
