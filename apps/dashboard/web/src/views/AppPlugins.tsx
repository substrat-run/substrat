import { useState } from 'react';
import { Badge, Button } from '@substrat-run/ui/wa';
import type { AppHealthRow, AppRow } from '../lib/api';
import { VERDICTS, appVerdict } from '../lib/fleet-rows';
import { reads, refreshLive, settledOf, useLive } from '../lib/live';
import { compareNamed } from '../lib/name-order';
import { appPagePath, isPlainClick, navigate, teamPath } from '../lib/router';
import { card, Eyebrow } from '../components/ui';
import { DeleteAppDialog } from '../components/DeleteAppDialog';

/**
 * The plugins an app hosts, on the host's own page (D-84, plugin-listing.md Q8): listed on its
 * Overview and managed under its Settings, in the tabs it already has. A plugin is an app of the
 * team, so its own pages stay where its configuration is; here the host's admin finds them.
 */

/**
 * The team's plugins of the app at `scopeId`, from the fleet read's host links the header draws from.
 * `undefined` while it is being read and `null` when it could not be: neither is "none".
 */
export function useHostedPlugins(scopeId: string): AppHealthRow[] | null | undefined {
  const fleet = settledOf(useLive(reads.fleetHealth()));
  return fleet && fleet.rows.filter((r) => r.hostScopeId === scopeId).sort(compareNamed);
}

const link = (path: string, children: string) => (
  <a href={teamPath(path)} onClick={(e) => { if (isPlainClick(e)) { e.preventDefault(); navigate(path); } }} style={{ color: 'var(--text-link)' }}>
    {children}
  </a>
);

/** One plugin's name, what it runs and how it is doing; `children` are what can be done with it. */
function PluginRow({ plugin, app, last, children }: { plugin: AppHealthRow; app: AppRow | undefined; last: boolean; children?: React.ReactNode }) {
  const { verdict, why } = appVerdict(app ?? { status: 'active', provision_result: null }, plugin);
  return (
    <li style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: last ? 'none' : '1px solid var(--border-subtle)' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500 }}>{link(appPagePath(plugin.scopeId, 'overview'), plugin.name)}</div>
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {plugin.vertical}{app?.hostname ? ` · ${app.hostname}` : ''}
        </div>
      </div>
      <span title={why}><Badge status={VERDICTS[verdict].status}>{VERDICTS[verdict].label}</Badge></span>
      {children}
    </li>
  );
}

/** The Overview card. Nothing to draw for an app with no plugins. */
export function PluginsOverview({ hostScopeId, plugins, apps }: { hostScopeId: string; plugins: readonly AppHealthRow[]; apps: readonly AppRow[] }) {
  if (plugins.length === 0) return null;
  return (
    <section aria-label="Plugins" style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Eyebrow>Plugins</Eyebrow>
        <span style={{ fontSize: 12.5 }}>{link(appPagePath(hostScopeId, 'settings/plugins'), 'Manage plugins')}</span>
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {plugins.map((p, i) => <PluginRow key={p.scopeId} plugin={p} app={apps.find((a) => a.app_scope_id === p.scopeId)} last={i === plugins.length - 1} />)}
      </ul>
    </section>
  );
}

/** The Settings section: each plugin's settings, and its delete with the export offered first. */
export function PluginsSettings({
  teamId,
  plugins,
  apps,
  onDelete,
}: {
  teamId: string;
  plugins: readonly AppHealthRow[] | null | undefined;
  apps: readonly AppRow[];
  onDelete: (plugin: AppRow, opts?: { exportOffered: boolean }) => Promise<'export-first' | undefined> | void;
}) {
  const [deleting, setDeleting] = useState<AppRow | null>(null);
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 720 }}>
      <Eyebrow>Plugins</Eyebrow>
      {!plugins?.length ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          {plugins === undefined ? 'Reading…' : plugins === null ? 'The plugins could not be read.' : 'This app has no plugins.'}
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {plugins.map((p, i) => {
            const app = apps.find((a) => a.app_scope_id === p.scopeId);
            return (
              <PluginRow key={p.scopeId} plugin={p} app={app} last={i === plugins.length - 1}>
                <Button variant="secondary" size="sm" onClick={() => navigate(appPagePath(p.scopeId, 'settings'))} aria-label={`Settings of ${p.name}`}>Settings</Button>
                {app && <Button variant="ghost" size="sm" onClick={() => setDeleting(app)} aria-label={`Delete ${p.name}`}>Delete…</Button>}
              </PluginRow>
            );
          })}
        </ul>
      )}
      {deleting && (
        <DeleteAppDialog
          key={deleting.app_scope_id}
          teamId={teamId}
          app={deleting}
          isPlugin
          open
          onClose={() => setDeleting(null)}
          onDeleted={async (opts) => {
            if ((await onDelete(deleting, opts)) === 'export-first') return 'export-first';
            setDeleting(null);
            refreshLive();
            return undefined;
          }}
        />
      )}
    </div>
  );
}
