import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, Checkbox, Dialog, Input, Select, Table, type TableColumn } from '@substrat-run/ui/wa';
import { downloadAppExport } from '../lib/export-download';
import { teamApi, type BoundScopeRow, type BoundScopesView, type Deployment, type MoveReviewRow } from '../lib/api';
import {
  boundScopesSummary,
  dataLeftWords,
  hasBoundScopes,
  isRetireArmed,
  looksStrandedByRename,
  moveBindings,
  moveTargets,
  partitionBoundScopes,
  reviewMoved,
  reviewsToShow,
  WITHOUT_COPY_PHRASE,
} from '../lib/bound-scopes';
import { releasedWords } from '../lib/kept-addresses';
import { KeptAddressNote, useKeptAddressForecast } from '../components/KeptAddressForecast';
import { PromoteMigrations } from '../components/PromoteMigrations';
import { DEV_MOCK, MOCK_BOUND_SCOPES } from '../lib/mock';
import { card, MonoTag, Pill, type PillKind } from '../components/ui';

/**
 * The installs a vertical still backs (#1592).
 *
 * A vertical cannot be removed while a scope is bound to it, and the refusal names a
 * COUNT. This is what that count is counting, and the two things a person can do about
 * it — in the order that matches how they usually got here:
 *
 * - **Move** leads. The common case is not a cleanup: a vertical whose slug was derived
 *   from the package name was renamed, so new versions landed under the new slug while
 *   the installs stayed on the old one. Those are LIVE installs that need rebinding.
 * - **Retire** is the guarded one. It wipes storage, so it is armed by typing how many
 *   are being retired — and the worker refuses without that typed count no matter what
 *   this dialog did, so the dialog is honesty about the rule and not the rule itself.
 *
 * Renders nothing when the vertical backs nothing: an empty section would be a list of
 * zero under a heading that promises work. And it renders FOLDED — one summary line — unless
 * there is a reason to act: the installs look stranded by a rename, or the person pressed
 * Remove (`expanded`). A healthy vertical's installs are not a cleanup list, and showing them
 * under "can't be removed while anything is bound" reads as a problem that isn't there.
 * Snapshot forks fold again inside it, behind their own toggle.
 */

// A Map, not an object literal: a status named like an Object.prototype key must not find one.
const STATUS_PILL = new Map<string, PillKind>([
  ['active', 'success'],
  ['provisioning', 'warning'],
  ['suspended', 'warning'],
  ['archiving', 'warning'],
  ['archived', 'neutral'],
]);

// Taller than the default row: the install cell is two lines and the names wrap.
const TALL_ROWS = { '--sub-table-cell-padding-block': '10px' } as CSSProperties;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function BoundScopes({
  teamId,
  d,
  all,
  expanded = false,
  onExpand,
  onChanged,
}: {
  teamId: string;
  d: Deployment;
  all: readonly Deployment[];
  /** Open the section whatever the installs look like — the person pressed Remove. */
  expanded?: boolean;
  onExpand?: () => void;
  onChanged: () => void;
}) {
  const [view, setView] = useState<BoundScopesView | null>(DEV_MOCK ? mockView(d.slug) : null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<'move' | 'retire' | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // What the open dialog last heard back: a refusal from the plane, shown where the
  // person is looking rather than in a toast behind a modal.
  const [refusal, setRefusal] = useState<string | null>(null);
  const [target, setTarget] = useState('');
  const [ack, setAck] = useState(false);
  // #2347: what the Move would apply, read before it asks, and whether it moved since it was first
  // shown (then every earlier tick is gone, and the dialog says why it asks again).
  const [review, setReview] = useState<MoveReviewRow[] | null>(null);
  const [reviewChanged, setReviewChanged] = useState(false);
  const [typed, setTyped] = useState('');
  const [noCopy, setNoCopy] = useState<{ scopeId: string; name: string; unanswered: boolean } | null>(null);
  const [noCopyTyped, setNoCopyTyped] = useState('');
  const [noCopyReason, setNoCopyReason] = useState('');
  // Set once the worker says a plugin is among the chosen installs: its data goes with it (D-84).
  const [pluginAmong, setPluginAmong] = useState<{ scopeId: string; name: string; canExport?: boolean }[]>([]);
  const [exportErr, setExportErr] = useState<string | null>(null);
  // Which export attempt may still write its failure: bumped by each export, a closed dialog and a changed selection.
  const exportRun = useRef(0);
  const [withoutExport, setWithoutExport] = useState(false);
  const [showForks, setShowForks] = useState(false);

  // The caller keys this component by vertical, so a request still in flight when the person
  // moves to another vertical resolves into a component that is gone — it cannot paint the
  // next page with the last one's installs, selection or dialog.
  const load = useCallback(async () => {
    if (DEV_MOCK) return;
    try {
      setView(await teamApi(teamId).listBoundScopes({ slug: d.slug }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [teamId, d.slug]);

  useEffect(() => {
    void load();
  }, [load]);

  const scopes = view?.scopes ?? [];
  // Memoised: a new `rows` array is the table's cue to read its rows again, and every tick renders.
  const { installs, forks } = useMemo(() => partitionBoundScopes(view?.scopes ?? []), [view]);
  const chosen = scopes.filter((s) => selected.has(s.id));
  const movable = chosen.filter((s) => s.movable);
  const targets = useMemo(() => moveTargets(d, all), [d, all]);
  const stranded = useMemo(() => looksStrandedByRename(d, all), [d, all]);

  const forgetReview = () => {
    setReview(null);
    setReviewChanged(false);
    setAck(false);
  };

  const closeDialog = () => {
    setDialog(null);
    setRefusal(null);
    forgetReview();
    setTyped('');
    setNoCopy(null);
    setPluginAmong([]);
    setWithoutExport(false);
    exportRun.current += 1;
    setExportErr(null);
  };

  const openMove = () => {
    setTarget(targets[0]?.slug ?? '');
    forgetReview();
    setRefusal(null);
    setNotice(null);
    setDialog('move');
  };

  const shown = review ? reviewsToShow(review) : [];

  const forecast = useKeptAddressForecast(teamId, dialog === 'retire' ? chosen.map((s) => s.id) : []);

  const openRetire = () => {
    setTyped('');
    setNoCopy(null);
    setRefusal(null);
    setNotice(null);
    setDialog('retire');
  };

  const move = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const ids = movable.map((s) => s.id);
      // #2347: the review comes first. Where the lineages' migrations differ, it is shown and the
      // dialog asks; the move then sends each install's binding with the acknowledgement.
      const read = DEV_MOCK ? [] : (review ?? (await teamApi(teamId).reviewScopeMove({ slug: d.slug, scopeIds: ids, target })).scopes);
      if (review === null && !DEV_MOCK) {
        setReview(read);
        if (reviewsToShow(read).length > 0) return;
      }
      const result = DEV_MOCK
        ? { moved: ids, refusal: null }
        : await teamApi(teamId).moveScopes({
            slug: d.slug,
            scopeIds: ids,
            target,
            ...(reviewsToShow(read).length > 0 && ack ? { ackMigrations: true } : {}),
            reviews: moveBindings(read),
          });
      if (DEV_MOCK) setView((v) => dropScopes(v, result.moved));
      else await load();
      // Partial or whole: something may have left this vertical, so what reads its installs
      // elsewhere on the page (release adoption) has to look again.
      if (result.moved.length > 0) onChanged();
      // Whatever moved is off the list now; whatever did not stays selected for the re-run.
      setSelected((sel) => new Set([...sel].filter((id) => !result.moved.includes(id))));
      if (result.refusal && reviewMoved(result.refusal.reason)) {
        // What the move would apply changed under the acknowledgement: show it as it stands now,
        // for what is left, and ask again from scratch.
        const left = ids.filter((id) => !result.moved.includes(id));
        setReview((await teamApi(teamId).reviewScopeMove({ slug: d.slug, scopeIds: left, target })).scopes);
        setReviewChanged(true);
        setAck(false);
        if (result.moved.length > 0) setNotice(`${plural(result.moved.length, 'install')} moved to ${targetName(target, all)}.`);
      } else if (result.refusal) {
        const who = scopes.find((s) => s.id === result.refusal!.scopeId)?.slug ?? result.refusal.scopeId;
        setRefusal(`${result.moved.length > 0 ? `${plural(result.moved.length, 'install')} moved. ` : ''}${who}: ${result.refusal.message}`);
      } else {
        setNotice(`${plural(result.moved.length, 'install')} moved to ${targetName(target, all)}.`);
        closeDialog();
      }
    } catch (e) {
      setRefusal(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportOne = async (scopeId: string, name: string) => {
    const run = ++exportRun.current;
    setExportErr(null);
    try {
      if (!DEV_MOCK) await downloadAppExport(teamId, scopeId);
    } catch (e) {
      if (run !== exportRun.current) return; // the dialog closed or the selection changed meanwhile
      // Only found out here when the page was read before it was known (an older answer): said as the row says it.
      const noPage = e instanceof Error && /app not found/i.test(e.message);
      setExportErr(
        `${name} could not be exported${noPage ? `: it has no app page in this dashboard` : e instanceof Error ? `: ${e.message}` : ''}. ` +
          'This export attempt did not retire or remove anything. Retire without an export only if you do not need its data.',
      );
    }
  };

  // The confirmation belongs to the selection it was asked for: a different one asks again.
  useEffect(() => {
    setPluginAmong([]);
    setWithoutExport(false);
    exportRun.current += 1;
    setExportErr(null);
  }, [selected]);

  // #5537: a fork whose copy was just refused. Set by that refusal alone, so deleting without a copy is never
  // offered first and never happens by itself.
  const offerWithoutCopy = (failure: { scopeId: string; copyRefused?: true; unanswered?: true }) => {
    const name = scopes.find((s) => s.id === failure.scopeId)?.slug ?? failure.scopeId;
    setNoCopy(failure.copyRefused ? { scopeId: failure.scopeId, name, unanswered: failure.unanswered === true } : null);
    setNoCopyTyped('');
    setNoCopyReason('');
  };

  const deleteWithoutCopy = async () => {
    if (!noCopy) return;
    setBusy(true);
    setRefusal(null);
    try {
      // That one fork alone, armed by the typed phrase; the rest of the selection waits for its own Retire.
      const result = await teamApi(teamId).retireScopes({
        slug: d.slug,
        scopeIds: [noCopy.scopeId],
        confirm: '1',
        ...(withoutExport ? { exportOffered: true } : {}),
        withoutCopy: { scopeId: noCopy.scopeId, acknowledge: noCopyTyped, reason: noCopyReason.trim() },
      });
      await load();
      if (result.failure) {
        setRefusal(`${noCopy.name}: ${result.failure.message}`);
      } else {
        onChanged();
        setSelected((sel) => new Set([...sel].filter((id) => id !== noCopy.scopeId)));
        setNotice(`${noCopy.name} deleted without a copy.${dataLeftWords(result.dataLeft, scopes)}`);
        setNoCopy(null);
        closeDialog();
      }
    } catch (e) {
      setRefusal(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const retire = async () => {
    setBusy(true);
    setRefusal(null);
    setNoCopy(null);
    try {
      const ids = chosen.map((s) => s.id);
      const result = DEV_MOCK
        ? { retired: ids, failure: null, releasedAddresses: [] }
        : await teamApi(teamId).retireScopes({ slug: d.slug, scopeIds: ids, confirm: typed, ...(withoutExport ? { exportOffered: true } : {}) });
      if (DEV_MOCK) setView((v) => dropScopes(v, result.retired));
      else await load();
      if (result.retired.length > 0) onChanged();
      setSelected((sel) => (result.retired.length === 0 ? sel : new Set([...sel].filter((id) => !result.retired.includes(id)))));
      if (result.needsExport?.length) {
        setPluginAmong(result.needsExport);
        setRefusal(result.failure?.message ?? null);
      } else if (result.failure) {
        offerWithoutCopy(result.failure);
        const who = scopes.find((s) => s.id === result.failure!.scopeId)?.slug ?? result.failure.scopeId;
        setRefusal(`${result.retired.length > 0 ? `${plural(result.retired.length, 'install')} retired.${dataLeftWords(result.dataLeft, scopes)} ` : ''}Stopped at ${who}: ${result.failure.message}${releasedWords(result.releasedAddresses)}`);
      } else {
        setNotice(`${plural(result.retired.length, 'install')} retired.${dataLeftWords(result.dataLeft, scopes)}${releasedWords(result.releasedAddresses)}`);
        closeDialog();
      }
    } catch (e) {
      setRefusal(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
        Couldn’t read the installs on this vertical: {error}
        <Button variant="ghost" size="sm" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!hasBoundScopes(view)) {
    // The last install just left — say so, and that the removal is now possible. With no
    // outcome to report there is nothing to render at all (and while loading, likewise).
    return notice ? (
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{notice} Nothing is bound to this app now, so it can be removed.</div>
    ) : null;
  }

  const open = expanded || stranded;
  const summary = boundScopesSummary(scopes);
  if (!open) {
    return (
      <section id="bound-scopes" style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>Bound scopes</h3>
        <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{summary}</span>
        <Button variant="ghost" size="sm" onClick={onExpand}>
          Manage…
        </Button>
      </section>
    );
  }

  const visible = showForks ? scopes : installs;
  const allSelected = visible.length > 0 && visible.every((s) => selected.has(s.id));
  const versionLabel = (s: BoundScopeRow) =>
    s.verticalVersionId === null ? 'follows prod' : (d.versions.find((v) => v.id === s.verticalVersionId)?.version ?? 'another app’s version');

  const columns = (first: string): TableColumn<BoundScopeRow>[] => [
    {
      header: first,
      render: (s) => (
        <Checkbox
          label={s.name}
          description={s.fork ? `${s.slug} · snapshot fork` : s.slug}
          checked={selected.has(s.id)}
          onChange={(on) =>
            setSelected((sel) => {
              const next = new Set(sel);
              if (on) next.add(s.id);
              else next.delete(s.id);
              return next;
            })
          }
        />
      ),
    },
    { header: 'Status', render: (s) => <Pill kind={STATUS_PILL.get(s.status) ?? 'neutral'}>{s.status}</Pill> },
    { header: 'Pinned to', render: (s) => <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{versionLabel(s)}</span> },
    {
      header: 'Names',
      render: (s) => (
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0 }}>
          {s.hostnames.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>none</span>
          ) : (
            s.hostnames.map((h) => <MonoTag key={h}>{h}</MonoTag>)
          )}
        </span>
      ),
    },
  ];

  return (
    <section id="bound-scopes" style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>Bound scopes</h3>
        <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
          {summary}
        </span>
      </div>
      <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        This app can’t be removed while anything is bound to it. Move installs to the app your versions now land under; retire the ones that are finished.
      </p>
      {stranded && (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
          These may have been left behind by a package rename — pin <code>"substrat": {'{'} "slug": "…" {'}'}</code> in <code>package.json</code> so new versions keep landing here.
        </p>
      )}
      {notice && <div style={{ fontSize: 12.5, color: 'var(--status-success-fg)' }}>{notice}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setSelected(allSelected ? new Set() : new Set(visible.map((s) => s.id)))}>
          {allSelected ? 'Clear selection' : 'Select all'}
        </Button>
        <span style={{ flex: 1 }} />
        <Button size="sm" disabled={busy || movable.length === 0 || targets.length === 0} onClick={openMove}>
          Move… ({movable.length})
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || chosen.length === 0}
          onClick={openRetire}
          style={{ color: 'var(--status-danger-fg)' }}
        >
          Retire… ({chosen.length})
        </Button>
      </div>
      {targets.length === 0 && (
        <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
          Move needs another app of yours with a version in prod to land on — push and promote one first.
        </span>
      )}

      {installs.length > 0 && (
        <div style={{ ...card, overflow: 'hidden' }}>
          <Table label="Installs" columns={columns('Install')} rows={installs} rowKey={(s) => s.id} style={TALL_ROWS} />
        </div>
      )}
      {forks.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              // A hidden row must not stay selected: Retire would act on something off screen.
              if (showForks) setSelected((sel) => new Set([...sel].filter((id) => !forks.some((f) => f.id === id))));
              setShowForks(!showForks);
            }}
          >
            {showForks ? 'Hide' : 'Show'} {plural(forks.length, 'snapshot fork')}
          </Button>
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            Copies a preview took of an install. They serve no names and can’t be moved — retiring one deletes it.
          </span>
        </div>
      )}
      {showForks && forks.length > 0 && (
        <div style={{ ...card, overflow: 'hidden' }}>
          <Table label="Snapshot forks" columns={columns('Snapshot fork')} rows={forks} rowKey={(s) => s.id} style={TALL_ROWS} />
        </div>
      )}

      <Dialog
        open={dialog === 'move'}
        title={`Move ${plural(movable.length, 'install')} to another app`}
        description="Each install is rebound onto the target’s serving version, data first. This app keeps its copy of the data."
        confirmLabel="Move"
        confirmDisabled={movable.length === 0 || target === '' || (shown.length > 0 && !ack)}
        busy={busy}
        onConfirm={() => void move()}
        onCancel={closeDialog}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {movable.map((s) => (
              <MonoTag key={s.id}>{s.slug}</MonoTag>
            ))}
          </div>
          {chosen.length > movable.length && (
            <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              {plural(chosen.length - movable.length, 'selected scope')} {chosen.length - movable.length === 1 ? 'stays' : 'stay'} behind — a snapshot fork or an archived scope has no live install to move. Retire {chosen.length - movable.length === 1 ? 'it' : 'them'} instead.
            </span>
          )}
          <Select
            label="Move to"
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              forgetReview();
            }}
            options={targets.map((t) => ({ value: t.slug, label: `${t.name} — ${t.displaySlug}` }))}
          />
          {reviewChanged && (
            <div role="status" style={{ fontSize: 12.5, color: 'var(--status-warning-fg)', lineHeight: 1.5 }}>
              A version changed while you were reviewing this move, so what it would apply changed too. This is the review as it
              stands now — read it again; nothing you ticked before carries over.
            </div>
          )}
          {shown.map(({ review: r, installs }) => (
            <div key={r.review.digest} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {plural(installs.length, 'install')} ({installs.map((i) => i.slug).join(', ')}) on{' '}
                {r.base ? <MonoTag>{r.base.versionId}</MonoTag> : 'no version'} would run{' '}
                <MonoTag>{r.target.versionId}</MonoTag>, whose migrations differ{r.migrationsWithheld ? '.' : '. These are what the move applies:'}
              </span>
              {r.migrationsWithheld ? (
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  The migration histories differ. Their SQL is shown only to the team that owns both apps.
                </span>
              ) : (
                <PromoteMigrations section={{ digests: null, sql: r.migrations, enforced: true, classes: r.classes }} />
              )}
            </div>
          ))}
          {shown.length > 0 && (
            <Checkbox
              key={shown.map((g) => g.review.review.digest).join()}
              label="I have read the migrations above and acknowledge them"
              description="The acknowledgement answers exactly this review. If a version changes before the move lands, the platform refuses it and this dialog asks again."
              checked={ack}
              onChange={setAck}
            />
          )}
          {refusal && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{refusal}</div>}
        </div>
      </Dialog>

      <Dialog
        open={dialog === 'retire'}
        danger
        title={`Retire ${plural(chosen.length, 'install')}`}
        description="For each: a backup is taken while it is still running — if it can’t be, that install is left running and nothing changes. Then it is archived, its platform addresses stay kept for your team and its other names are released, a last backup is taken, and its storage is wiped; if that one can’t be, the install is left archived, not wiped. A snapshot fork is copied first and then deleted; if no copy can be made it is left as it was, and you can then choose to delete it without one. Every backup of a wiped install or a deleted fork is itself deleted within 30 days. There is no restore from here."
        confirmLabel="Retire"
        confirmDisabled={!isRetireArmed(typed, chosen.length) || forecast.state === 'loading'}
        busy={busy}
        onConfirm={() => void retire()}
        onCancel={closeDialog}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
            {chosen.map((s) => (
              <div key={s.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6, fontSize: 12.5 }}>
                <MonoTag>{s.slug}</MonoTag>
                {s.hostnames.length > 0 ? (
                  s.hostnames.map((h) => (
                    <span key={h} style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-tertiary)' }}>
                      {h}
                    </span>
                  ))
                ) : (
                  <span style={{ color: 'var(--text-tertiary)' }}>no names</span>
                )}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}><KeptAddressNote forecast={forecast} /></div>
          <Input
            label={`Type ${chosen.length} to confirm`}
            mono
            placeholder={String(chosen.length)}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          {pluginAmong.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
              {pluginAmong.map((p) => (
                <div key={p.scopeId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <MonoTag>{p.name}</MonoTag>
                  {p.canExport === false ? (
                    <span style={{ color: 'var(--text-tertiary)' }}>
                      is a plugin; its data is deleted with it. It has no app page in this dashboard, so it cannot be exported from here.
                    </span>
                  ) : (
                    <>
                      <span style={{ color: 'var(--text-tertiary)' }}>is a plugin; its data is deleted with it.</span>
                      <Button variant="ghost" onClick={() => void exportOne(p.scopeId, p.name)}>Export</Button>
                    </>
                  )}
                </div>
              ))}
              {exportErr && <div style={{ color: 'var(--status-danger-fg)' }}>{exportErr}</div>}
              <Checkbox checked={withoutExport} onChange={setWithoutExport} label="I have exported what I need, or I retire them without an export." />
            </div>
          )}
          {refusal && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{refusal}</div>}
          {noCopy && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12.5 }}>
                {noCopy.unanswered ? (
                  <>
                    The delete of <MonoTag>{noCopy.name}</MonoTag> got no answer, so it is not known whether it was deleted, or is
                    still being deleted. Reload and check first. If it is still there, you can delete it without a copy.
                  </>
                ) : (
                  <>
                    No copy of <MonoTag>{noCopy.name}</MonoTag> could be made, so it was not deleted. You can delete it anyway.
                  </>
                )}{' '}
                That takes no copy, and it cannot be undone.
              </div>
              <Input
                label="Why it has to be deleted without one (kept in the audit log)"
                value={noCopyReason}
                onChange={(e) => setNoCopyReason(e.target.value.slice(0, 500))}
              />
              <Input
                label={`Type ${WITHOUT_COPY_PHRASE} to confirm`}
                mono
                placeholder={WITHOUT_COPY_PHRASE}
                value={noCopyTyped}
                onChange={(e) => setNoCopyTyped(e.target.value)}
              />
              <Button
                variant="danger"
                disabled={busy || noCopyTyped !== WITHOUT_COPY_PHRASE || noCopyReason.trim() === ''}
                onClick={() => void deleteWithoutCopy()}
              >
                Delete without a copy
              </Button>
            </div>
          )}
        </div>
      </Dialog>
    </section>
  );
}

const targetName = (slug: string, all: readonly Deployment[]) => all.find((d) => d.slug === slug)?.name ?? slug;

/** The dev preview has no worker behind it: what a "move" or "retire" did is dropping the rows. */
function dropScopes(view: BoundScopesView | null, ids: readonly string[]): BoundScopesView | null {
  if (!view) return view;
  const scopes = view.scopes.filter((s) => !ids.includes(s.id));
  const archived = scopes.filter((s) => s.status === 'archived').length;
  return { live: scopes.length - archived, archived, scopes };
}

function mockView(slug: string): BoundScopesView | null {
  return MOCK_BOUND_SCOPES[slug] ?? null;
}
