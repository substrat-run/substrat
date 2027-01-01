import { useEffect, useState } from 'react';
import { Button, Checkbox, Dialog, Input } from '@substrat-run/ui/wa';
import { api, type AppRow } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { downloadAppExport } from '../lib/export-download';
import { KeptAddressNote, useKeptAddressForecast } from './KeptAddressForecast';

/**
 * D-84: whether the team's app list shows this app as a plugin of another (the fleet read's host link):
 * `null` while the read is pending or has failed, which the dialog treats as a plugin it cannot rule out.
 * `reload` asks again. A caller that already knows says so and nothing is read.
 */
function useIsPlugin(teamId: string, app: AppRow, known: boolean): { plugin: boolean | null; reload: () => void } {
  const [plugin, setPlugin] = useState<boolean | null>(known ? true : null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (known) return;
    if (DEV_MOCK) { setPlugin(false); return; }
    let live = true;
    setPlugin(null);
    api.fleetHealth(teamId).then(
      (r) => live && setPlugin(r.rows.some((x) => x.scopeId === app.app_scope_id && x.hostScopeId !== null)),
      () => live && setPlugin(null),
    );
    return () => { live = false; };
  }, [teamId, app.app_scope_id, round, known]);
  return { plugin, reload: () => setRound((n) => n + 1) };
}

/**
 * Deleting an app, from its own Settings or from its host's (#3614): what goes, the app's name typed to
 * confirm, and for a plugin the export offered first.
 */
export function DeleteAppDialog({
  teamId,
  app,
  open,
  isPlugin = false,
  onClose,
  onDeleted,
}: {
  teamId: string;
  app: AppRow;
  open: boolean;
  /** The caller lists it as a plugin, so it is not asked again. */
  isPlugin?: boolean;
  onClose: () => void;
  onDeleted: (opts?: { exportOffered: boolean }) => Promise<'export-first' | undefined> | void;
}) {
  const [confirm, setConfirm] = useState('');
  // D-84 (plugin-listing.md §7): a plugin's data goes with its scope, so the dialog offers the export first and
  // the delete carries that it was offered. The export taken, or the admin's own choice to go without it, is the offer.
  const detected = useIsPlugin(teamId, app, isPlugin);
  // The server's own refusal at the delete also makes it one, for a classification the page missed.
  const [refusedAsPlugin, setRefusedAsPlugin] = useState(false);
  // Not known yet, or not readable: the export is offered anyway, since an offer cannot hurt an ordinary app.
  const plugin = refusedAsPlugin || detected.plugin !== false;
  const [exported, setExported] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [withoutExport, setWithoutExport] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const exportFirst = async () => {
    setExporting(true);
    setExportErr(null);
    try {
      if (DEV_MOCK) setExported('Export is not available in the preview.');
      else {
        const dump = await downloadAppExport(teamId, app.app_scope_id);
        setExported(`Exported ${dump.tables.length} tables${dump.masked ? ', with recognized personal data pseudonymized. It cannot be imported back into an app' : ', full fidelity'}.`);
      }
    } catch (e) {
      setExportErr(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };
  const forecast = useKeptAddressForecast(teamId, open ? [app.app_scope_id] : []);
  const exportOffered = !plugin || exported !== null || withoutExport;
  return (
    <Dialog
      open={open}
      title={`Delete ${app.name}?`}
      danger
      confirmLabel="Delete app"
      onCancel={() => { onClose(); setConfirm(''); setExported(null); setWithoutExport(false); setExportErr(null); }}
      confirmDisabled={confirm !== app.name || !exportOffered || forecast.state === 'loading'}
      onConfirm={async () => {
        const refused = await onDeleted(plugin ? { exportOffered: true } : undefined);
        if (refused === 'export-first') setRefusedAsPlugin(true);
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ background: 'var(--status-danger-bg)', borderRadius: 6, padding: '12px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
          You cannot undo this. The moment you confirm:
          <div>→ {app.hostname ? <span style={{ fontFamily: 'var(--font-mono)' }}>{app.hostname}</span> : 'the app hostname'} goes dark, and stays kept for your team</div>
          <KeptAddressNote forecast={forecast} />
          <div>→ members lose access to this app</div>
          <div>→ its data is deleted, with every snapshot and test environment copied from it</div>
          <div style={{ marginTop: 8 }}>
            A backup is taken first, while the app is still running. If it cannot be taken, nothing changes and the app keeps running. Once it is offline nothing can be written to it, and a last backup is taken just before its data is deleted, so nothing written in between is lost.
          </div>
          <div style={{ marginTop: 8 }}>
            If the app is too large to copy while it runs, it goes offline at once and the copy is made after that. Nothing is deleted until the copy is whole: press Delete once more when it is. Until then the app still counts toward your storage. If the copy fails, nothing is deleted. The app stays offline with its data, and Substrat support can bring it back.
          </div>
          <div style={{ marginTop: 8 }}>
            What stays for up to 30 days: a last backup made now, and any earlier backups. Until they are deleted, Substrat support can restore the data into a new app. Uploaded files are not in a backup.
          </div>
        </div>
        {plugin && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            <div>{detected.plugin === true || refusedAsPlugin ? `${app.name} is a plugin. ` : 'Whether this app is a plugin could not be read; if it is, '}Its data is deleted with it, so export it first if you want to keep it.{detected.plugin === null && !refusedAsPlugin && <> <a href="#retry" onClick={(e) => { e.preventDefault(); detected.reload(); }}>Check again</a></>}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Button variant="secondary" size="sm" onClick={exportFirst} disabled={exporting}>{exporting ? 'Exporting…' : exported ? 'Export again' : 'Export data'}</Button>
              {exported && <span>{exported}</span>}
            </div>
            {exportErr && <div style={{ color: 'var(--status-danger-fg)' }}>{exportErr}</div>}
            {!exported && <Checkbox label="Delete without exporting its data" checked={withoutExport} onChange={setWithoutExport} style={{ fontSize: 12, color: 'var(--text-secondary)' }} />}
          </div>
        )}
        <Input label="Type the app name to confirm" placeholder={app.name} mono value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
    </Dialog>
  );
}
