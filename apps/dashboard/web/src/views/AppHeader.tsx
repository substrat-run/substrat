import { useEffect, useId, useState, type ReactNode } from 'react';
import { Badge, Button, IconButton } from '@substrat-run/ui/wa';
import { api, type AppEnvironmentRow, type AppHealthRow, type AppRow } from '../lib/api';
import { PRODUCTION_ENVIRONMENT, environmentLabel } from '../lib/app-objects';
import { DEV_MOCK, MOCK_FLEET_HEALTH } from '../lib/mock';
import { VERDICTS, appVerdict } from '../lib/fleet-rows';
import { compareNamed } from '../lib/name-order';
import { appPagePath, navigate, obsPath, teamPath, isPlainClick } from '../lib/router';
import { Ic } from '../lib/icons';
import { Pill, type PillKind } from '../components/ui';
import { EnvironmentSwitcher } from '../components/EnvironmentSwitcher';

/**
 * The app page's header (#1767): the name with the app's fleet-health verdict beside it,
 * the vertical and hostname under it, and the two ways into Observability narrowed to
 * this app — the flow map and the logs — beside the app's own actions.
 *
 * The environment switcher sits beside the name (D-83, #3648): the page is about one
 * environment of the app, production unless the address names another. Under a named one the
 * line below the name is that environment's address. Logs read its scope, while the Flow
 * map remains a production view.
 *
 * The verdict is the Apps table's, by the same rule (`appVerdict`), so the row a reader
 * clicked and the page it opened say the same word. Until the health read answers, the
 * header shows the install status it always showed rather than a verdict it has not got.
 */
export function AppHeader({
  teamId,
  app,
  statusKind,
  statusLabel,
  actions,
  environments,
  shownEnvironment = PRODUCTION_ENVIRONMENT,
  onEnvironment,
}: {
  teamId: string;
  app: AppRow;
  /** The app's environments for the switcher: `undefined` while reading, `null` when the read failed. */
  environments?: readonly AppEnvironmentRow[] | null;
  /** The environment the page shows: `prod` for production. */
  shownEnvironment?: string;
  onEnvironment?: (name: string) => void;
  statusKind: PillKind;
  statusLabel: string;
  /** The app's own controls (Visit, the overflow menu), right of the Observability pair. */
  actions?: ReactNode;
}) {
  // `undefined` while asking, `null` when the read failed — which the verdict rule reads
  // as "unknown", the same word the Apps table prints for it. The answer is kept with the
  // scope it was read for: this header stays mounted across app navigation, and the last
  // app's rows would otherwise be judged against the next app for one render ("Unknown").
  const [read, setRead] = useState<{ scopeId: string; rows: AppHealthRow[] | null } | undefined>(undefined);
  useEffect(() => {
    // An app that is not running is judged by its install state alone, so no fleet read.
    if (app.status !== 'active') {
      setRead(undefined);
      return;
    }
    const scopeId = app.app_scope_id;
    if (DEV_MOCK) {
      setRead({ scopeId, rows: MOCK_FLEET_HEALTH });
      return;
    }
    let live = true;
    setRead(undefined);
    // There is no one-app health read; the fleet read is one row per app and the
    // same one the Apps table makes.
    api
      .fleetHealth(teamId)
      .then((r) => live && setRead({ scopeId, rows: r.rows }))
      .catch(() => live && setRead({ scopeId, rows: null }));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, app.status]);
  const health = read?.scopeId === app.app_scope_id ? read.rows : undefined;

  // An app that is not running is judged by its install state, which needs no read.
  const installing = app.status !== 'active';
  const judged = installing || health !== undefined ? appVerdict(app, health?.find((h) => h.scopeId === app.app_scope_id)) : null;
  // D-84: the app this one is a plugin of, and the plugins this one has.
  const related = health ? pluginsAround(health, app.app_scope_id) : null;
  const go = (view: string) => () => navigate(obsPath({ app: app.app_scope_id, view }));
  const named = shownEnvironment !== PRODUCTION_ENVIRONMENT;
  const hostname = named ? environments?.find((e) => !e.production && e.name === shownEnvironment)?.hostname ?? null : app.hostname;
  const obsTitle = named ? `Opens production's; Observability is not narrowed to ${environmentLabel(shownEnvironment)}` : undefined;

  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h1 style={{ margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>{app.name}</h1>
          <IconButton label="Rename" size="sm" style={{ color: 'var(--text-tertiary)' }}>
            <Ic name="pencil" size={14} />
          </IconButton>
          {named ? null : judged ? (
            <VerdictReason verdict={judged.verdict} why={judged.why} path={judged.verdict === 'failing' ? obsPath({ app: app.app_scope_id, view: 'failures', hours: '24' }) : undefined}>
              <Badge status={VERDICTS[judged.verdict].status}>{VERDICTS[judged.verdict].label}</Badge>
            </VerdictReason>
          ) : (
            <Pill kind={statusKind}>{statusLabel}</Pill>
          )}
          <EnvironmentSwitcher environments={environments} shown={shownEnvironment} onSelect={(name) => onEnvironment?.(name)} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 2, fontSize: 12.5, color: 'var(--text-tertiary)', minWidth: 0 }}>
          <span style={{ fontFamily: 'var(--font-mono)' }}>{app.vertical_slug}</span>
          {hostname && (
            <>
              <span aria-hidden>·</span>
              <a href={`https://${hostname}`} target="_blank" rel="noreferrer" style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-link)', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                {hostname}
              </a>
            </>
          )}
          {related?.host && (
            <>
              <span aria-hidden>·</span>
              <span>Plugin of <AppLink row={related.host} /></span>
            </>
          )}
          {related !== null && related.plugins.length > 0 && (
            <>
              <span aria-hidden>·</span>
              <span>{related.plugins.length === 1 ? 'Plugin' : 'Plugins'}: {related.plugins.map((p, i) => <span key={p.scopeId}>{i > 0 && ', '}<AppLink row={p} /></span>)}</span>
            </>
          )}
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Button variant="secondary" size="sm" onClick={go('flow')} title={obsTitle}>{named ? 'Production flow map' : 'Flow map'}</Button>
        <Button variant="secondary" size="sm" onClick={named ? () => navigate(appPagePath(app.app_scope_id, 'data/logs', shownEnvironment)) : go('logs')}>Logs</Button>
        {actions}
      </div>
    </div>
  );
}

/** An app's host and plugins among the team's, from the rows the header already reads. */
function pluginsAround(rows: readonly AppHealthRow[], scopeId: string) {
  const hostScopeId = rows.find((r) => r.scopeId === scopeId)?.hostScopeId ?? null;
  return { host: rows.find((r) => r.scopeId === hostScopeId) ?? null, plugins: rows.filter((r) => r.hostScopeId === scopeId).sort(compareNamed) };
}

function AppLink({ row }: { row: AppHealthRow }) {
  const path = appPagePath(row.scopeId, 'overview');
  return (
    <a href={teamPath(path)} onClick={(e) => { if (isPlainClick(e)) { e.preventDefault(); navigate(path); } }} style={{ color: 'var(--text-link)' }}>
      {row.name}
    </a>
  );
}

/**
 * The verdict with its reason on hover and on keyboard focus, tied to it by
 * `aria-describedby` so a screen reader reads the reason too. A `title` is out of reach
 * of keyboard and touch.
 */
function VerdictReason({ verdict, why, children, path }: { verdict: string; why: string; children: ReactNode; path?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const Tag = path ? 'a' : 'span';
  return (
    <Tag
      href={path ? teamPath(path) : undefined}
      onClick={(e) => { if (path && isPlainClick(e)) { e.preventDefault(); navigate(path); } }}
      data-verdict={verdict}
      tabIndex={0}
      aria-describedby={id}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      style={{ position: 'relative', display: 'inline-flex', borderRadius: 'var(--radius-sm)', cursor: 'default' }}
    >
      {children}
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        style={{
          position: 'absolute',
          top: '100%',
          left: '50%',
          transform: 'translate(-50%,6px)',
          zIndex: 50,
          whiteSpace: 'nowrap',
          pointerEvents: 'none',
          background: 'var(--surface-inverse)',
          color: 'var(--text-inverse)',
          fontSize: 'var(--text-xs)',
          lineHeight: '16px',
          padding: '5px 8px',
          borderRadius: 'var(--radius-sm)',
          boxShadow: 'var(--shadow-md)',
        }}
      >
        {why}
      </span>
    </Tag>
  );
}
