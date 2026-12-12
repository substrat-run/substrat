import { useEffect, useState } from 'react';
import { Button, Dialog, Textarea } from '@substrat-run/ui/wa';
import { checkSettingsDocument } from '@substrat-run/contracts';
import { teamApi, isApiError, type AppRow } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { card, Eyebrow, MonoTag } from '../components/ui';
import { shortId } from '../lib/format';

/**
 * An app's store settings (D-100), on its Data tab: one section per store the version it runs
 * declares, and in each the namespaces the store's release takes. A namespace is a group of
 * settings the driver keeps, such as a search index's start and cap; the team edits its JSON text
 * here, and the driver judges it and may refuse it with a sentence, which is shown as the driver
 * wrote it.
 *
 * One list call per store reads every namespace with its document, revision and the driver's
 * `status`. A write names the revision it was read at, so a write that lost a race is refused as a
 * conflict, and the page offers to reload what is stored now. Owner and admin only: the dashboard
 * scope refuses anyone else, and this only decides what to draw.
 */

type Namespace = Awaited<ReturnType<ReturnType<typeof teamApi>['listAppStoreSettings']>>['namespaces'][number];

const MOCK_NAMESPACE: Namespace = { namespace: 'index', document: '{\n  "on": true\n}', revision: 'f'.repeat(64), status: 'Building: 40% of the store indexed.' };

/** Why the last act on a namespace did not go through, and what it offers. */
type Failure =
  | { is: 'invalid'; message: string }
  | { is: 'conflict' }
  | { is: 'refused'; message: string }
  | { is: 'other'; message: string };

/** What a refusal of the plane says it was: the store's own code rides in the problem body. */
function failureOf(e: unknown): Failure {
  if (!isApiError(e)) return { is: 'other', message: String(e) };
  const code = (e.body as { storeCode?: unknown } | null)?.storeCode;
  if (e.status === 409 && code === 'settings_conflict') return { is: 'conflict' };
  // The driver's sentence as it wrote it, and the plane's own refusal of the text (its 422 with no store code) likewise.
  if (e.status === 422) return { is: 'refused', message: e.message };
  return { is: 'other', message: e.message };
}

export function StoreSettings({ teamId, app, canManage }: { teamId: string; app: AppRow; canManage: boolean }) {
  const [bindings, setBindings] = useState<string[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!canManage) return;
    if (DEV_MOCK) {
      setBindings(['GRAPH']);
      return;
    }
    let live = true;
    setLoadErr(null);
    teamApi(teamId)
      .getAppPermissions({ scopeId: app.app_scope_id })
      .then((view) => {
        const stores = (view.running.registry as { stores?: { binding: string }[] } | null)?.stores ?? [];
        if (live) setBindings(stores.map((s) => s.binding));
      })
      .catch((e) => live && setLoadErr(isApiError(e) ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, canManage, nonce]);

  if (!canManage) {
    return (
      <div style={{ ...card, padding: 20, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        Changing the settings of an app’s stores needs an owner or admin of the team.
      </div>
    );
  }
  if (loadErr) {
    return (
      <div style={{ ...card, padding: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
        <div role="alert" style={{ flex: 1, fontSize: 13, color: 'var(--status-danger-fg)' }}>
          Couldn’t load the app’s stores — {loadErr}
        </div>
        <Button variant="secondary" size="sm" onClick={() => setNonce((n) => n + 1)}>
          Retry
        </Button>
      </div>
    );
  }
  if (!bindings) return null;
  if (bindings.length === 0) {
    return <div style={{ ...card, padding: 20, fontSize: 12.5, color: 'var(--text-tertiary)' }}>The version this app runs declares no stores.</div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {bindings.map((binding) => (
        <StoreSection key={`${teamId}/${app.app_scope_id}/${binding}`} teamId={teamId} app={app} binding={binding} />
      ))}
    </div>
  );
}

/** One store: its namespaces, read with one list call. */
function StoreSection({ teamId, app, binding }: { teamId: string; app: AppRow; binding: string }) {
  const [namespaces, setNamespaces] = useState<Namespace[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (DEV_MOCK) {
      setNamespaces([MOCK_NAMESPACE]);
      return;
    }
    let live = true;
    setErr(null);
    teamApi(teamId)
      .listAppStoreSettings({ scopeId: app.app_scope_id, binding })
      .then((list) => live && setNamespaces(list.namespaces))
      .catch((e) => live && setErr(isApiError(e) ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, binding, nonce]);

  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Eyebrow>Store settings</Eyebrow>
        <MonoTag>{binding}</MonoTag>
      </div>
      {err && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div role="alert" style={{ flex: 1, fontSize: 13, color: 'var(--status-danger-fg)' }}>
            Couldn’t read the settings of {binding} — {err}
          </div>
          <Button variant="secondary" size="sm" onClick={() => setNonce((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}
      {!err && namespaces === null && <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Reading…</div>}
      {namespaces?.length === 0 && (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>The release this store runs takes no settings.</div>
      )}
      {namespaces?.map((n) => (
        <NamespaceEditor key={n.namespace} teamId={teamId} app={app} binding={binding} initial={n} />
      ))}
    </div>
  );
}

/** One namespace: its JSON text, the revision it was read at, the driver's status, and the acts on it. */
function NamespaceEditor({ teamId, app, binding, initial }: { teamId: string; app: AppRow; binding: string; initial: Namespace }) {
  const [read, setRead] = useState<Namespace>(initial);
  const [text, setText] = useState(initial.document ?? '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { namespace } = initial;

  const dirty = text !== (read.document ?? '');

  /** Read what the store holds now, and make it the text and the revision the next write names. */
  const reload = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const now = DEV_MOCK ? read : await teamApi(teamId).readAppStoreSettings({ scopeId: app.app_scope_id, binding, namespace });
      setRead({ namespace, ...now });
      setText(now.document ?? '');
    } catch (e) {
      setFailure(failureOf(e));
    }
    setBusy(false);
  };

  /** Send `document` (`null` removes it) against the revision this page read, then read what the store holds. */
  const write = async (document: string | null) => {
    if (busy) return;
    setNote(null);
    if (document !== null) {
      const check = checkSettingsDocument(document);
      if (!check.ok) {
        setFailure({ is: 'invalid', message: check.reason });
        return;
      }
    }
    setBusy(true);
    setFailure(null);
    let done: { revision: string | null; changed: boolean } | null = null;
    try {
      if (!DEV_MOCK) {
        done = await teamApi(teamId).writeAppStoreSettings({ scopeId: app.app_scope_id, binding, namespace, document, ifRevision: read.revision });
      }
    } catch (e) {
      setFailure(failureOf(e));
    }
    if (done) {
      // The write landed: what the page holds is what it sent, at the revision the store answered, so a
      // read-back that fails below leaves the next write naming the right revision.
      const saved = done.changed ? 'Saved.' : 'Nothing changed: the store already held this.';
      setRead((r) => ({ namespace, document, revision: done!.revision, ...(r.status !== undefined ? { status: r.status } : {}) }));
      setText(document ?? '');
      setNote(saved);
      try {
        const now = await teamApi(teamId).readAppStoreSettings({ scopeId: app.app_scope_id, binding, namespace });
        setRead({ namespace, ...now });
        setText(now.document ?? '');
      } catch (e) {
        setNote(`${saved} The page could not read it back (${isApiError(e) ? e.message : String(e)}); reload to see what is stored.`);
      }
    }
    setBusy(false);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border-default)', paddingTop: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{namespace}</span>
        <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
          read at revision {read.revision ? <MonoTag>{shortId(read.revision)}</MonoTag> : 'none yet'}
        </span>
        {read.status !== undefined && <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Driver status: {read.status}</span>}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        Configuration only: no personal data and no credentials. This is kept in backups.
      </div>
      <Textarea ariaLabel={`Settings for ${namespace}`} mono rows={8} placeholder='{ "key": "value" }' value={text} onChange={(e) => setText(e.target.value)} />
      {failure?.is === 'conflict' && (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
          <span style={{ flex: 1 }}>Someone else changed these settings first, so nothing was saved. Reload to see what is stored now; the text above is replaced.</span>
          <Button variant="secondary" size="sm" onClick={reload} disabled={busy}>
            Reload
          </Button>
        </div>
      )}
      {failure && failure.is !== 'conflict' && (
        <div role="alert" style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
          {failure.message}
        </div>
      )}
      {note && !failure && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={() => write(text)} disabled={busy || !dirty || text.trim() === ''}>
          {busy ? 'Working…' : 'Save'}
        </Button>
        <Button variant="secondary" onClick={() => setConfirmRemove(true)} disabled={busy || read.document === null}>
          Remove settings
        </Button>
        <Button variant="ghost" onClick={reload} disabled={busy}>
          Reload
        </Button>
      </div>
      <Dialog
        open={confirmRemove}
        title={`Remove the ${namespace} settings?`}
        danger
        confirmLabel="Remove"
        description={`The store ${binding} goes back to the driver’s default for ${namespace}. A search index, for one, is off until settings are set again.`}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          void write(null);
        }}
      />
    </div>
  );
}
