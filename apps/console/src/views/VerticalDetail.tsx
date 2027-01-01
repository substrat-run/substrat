import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  ChannelName,
  OpsFailureEntry,
  PromotionAcknowledgement,
  Scope,
  ScopeId,
  Vertical,
  VerticalChannel,
  VerticalVersion,
} from '@substrat-run/contracts';
import { buildPackagesLabel, clipReviewText, connectorNote, issuerScopeNote, credentialsTheAppSees, REACHES_TYPED_HOST_NOTE, typedHostFieldOf, delegationNote, offerNote, isPrereleaseVersion, discardTally, scopeTypeNote, scopeTypesRunning, grantShapeHolderNotes, installReviewReasonIn, prePromoteCopySkipsIn, prePromoteNoCopyIn, promoteReviewReasonIn, promotionNeeds, RESERVED_KEY_MARK, reservationNote, reviewLine, reviewSql, roleHolderNote, type MigrationEntry, type PromoteCopySkip, type PromoteNoCopy } from '@substrat-run/contracts';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  Input,
  RequestError,
  Select,
  SelectBox,
  Skeleton,
  SkeletonRegion,
  Table,
  Tag,
  requestFailed,
  requestLoading,
  requestOk,
  type RequestState,
} from '../components';
import type { TableColumn } from '../components';
import { walkAll } from '../lib/api';
import { FORK_DELETE_COPY_DAYS, type InstallReview, type RetirePlan } from '@substrat-run/control-plane-api/browser';
import { KeptReleases } from '../patterns/KeptReleases';
import { ReconcileProgress } from './ReconcileProgress';
import type { Api, EgressReport } from '../lib/api';
import { bulkRetireApart, mayDeleteWithoutCopy, releasedWords, retireOutcomeWords, retireScope, WITHOUT_COPY_PHRASE, type RetireOutcome } from '../lib/retire';
import { afterWrite } from '../lib/write-cycle';
import { moveScopes, readMoveReviews, reviewsToShow, type ScopeMoveReview } from '../lib/rebind';
import {
  afterCopyRefusal,
  boundAcknowledgement,
  exportBreakAckNeeded,
  migrationReviewOf,
  promoteAckSatisfied,
  readReview,
  type CopyGap,
  type ImpactState,
  type MigrationReview,
  type PermissionReview,
  type ReviewState,
} from '../lib/promote';
import {
  admissionLabel,
  admissionTone,
  awaitingStaffVouch,
  effectiveAdmission,
  statusLabel,
  statusTone,
} from '../lib/fleet';

// `prod` is the only channel — dev/staging were retired (#509). A non-prod environment is
// a preview, not a second pointer at the same code.
const CHANNELS: readonly ChannelName[] = ['prod'];
const PAGE = 20;
/**
 * What a promote may be offered: an admitted RELEASE. Production moves to releases alone, so a
 * prerelease (a PR preview's `0.23.1-pr-1048.2`, the test environment's `-test.<run>`) is neither
 * the dialog's default nor among its choices.
 */
const promotable = (v: VerticalVersion): boolean => v.admission === 'admitted' && !isPrereleaseVersion(v.version);

export interface VerticalDetailProps {
  api: Api;
  vertical: Vertical;
  onBack: () => void;
  /** Refresh the parent list so the row (listed/blocked/provisioner) reflects a mutation. */
  onChanged: () => void;
  /** Jump to Operations → Failures pre-narrowed to this vertical (#559). */
  onOpenFailures: (slug: string) => void;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}

/**
 * The routed vertical detail — one vertical's versions, channels, bound installs, and
 * the two human checkpoints (admission + channel promotion), on its own page. Publishing
 * a version stays with CI/CLI; what this owns is the staff side: admit/reject a pending
 * version, promote a channel (refusing a changed permission/migration digest unless
 * acknowledged here), list/unlist, block installs, grant the provisioner capability,
 * retire bound scopes, and delete.
 */
export function VerticalDetail({ api, vertical, onBack, onChanged, onOpenFailures, onToast }: VerticalDetailProps) {
  const [versions, setVersions] = useState<VerticalVersion[]>([]);
  const [channels, setChannels] = useState<VerticalChannel[]>([]);
  // This vertical's recent operational failures (#559): the badge/strip below, and the
  // per-row explanation a stuck-`provisioning` preview joins against by scopeId.
  const [failures, setFailures] = useState<OpsFailureEntry[]>([]);
  // Observed-vs-declared outbound egress (#859). Null = not read (or not available on
  // this control plane), which is deliberately NOT the same as an empty report: one
  // means "we cannot see", the other "it reached nothing".
  const [egress, setEgress] = useState<EgressReport | null>(null);
  // Which page of the walked version list the TABLE shows. Clamped on read, so a
  // reload that shortens the list never strands the view past the last page.
  const [versionsPage, setVersionsPage] = useState(0);
  // Whether the walk below has answered (#3244). Every list above starts `[]`, and drawn
  // from those alone the page claimed "No versions published yet.", an unset prod channel
  // and a dead Promote until the walk landed — or for good, when it failed. A re-walk after
  // a mutation keeps what is shown; only the first read of a slug draws the skeleton.
  const [detail, setDetail] = useState<RequestState<true>>(requestLoading);
  const shown = useRef(false);
  // Which read is the newest. Reads overlap (a promote's re-walk with the next action's, or a
  // slug's with the one before it), and only the newest may write: an older one landing last
  // would show a channel pointer a later promotion already moved.
  const reads = useRef(0);

  // The promote dialog: a target (channel, version) plus the acknowledgements the
  // digest diff requires. Null when closed.
  const [promote, setPromote] = useState<{ channel: ChannelName; versionId: string } | null>(null);
  // D-84 (owner decision 2026-12-09): a published app is reviewed before it is listed. Admit and
  // Vouch read the version's install review first and approve against its digest, so the admission
  // row records what was read, and the control plane refuses it if the version's rows moved since.
  const [admit, setAdmit] = useState<AdmitState | null>(null);
  const [ack, setAck] = useState<PromotionAcknowledgement>({});
  // K-79 (amended): what the last refusal said has no safety copy: installs that get none at all, in
  // counts, and installs whose copy would be skipped, by id. Each has a box that acknowledges exactly it.
  const [copyGap, setCopyGap] = useState<CopyGap | null>(null);
  // #1705 PR 3: whom the promotion in the dialog breaks, re-read whenever its target changes.
  const [impact, setImpact] = useState<ImpactState>({ kind: 'loading' });
  useEffect(() => {
    if (!promote) return;
    let cancelled = false;
    setImpact({ kind: 'loading' });
    setAck((a) => ({ ...a, exportBreak: false }));
    api
      .promotionImpact(vertical.slug, promote.channel, promote.versionId)
      .then((r) => {
        if (!cancelled) setImpact({ kind: 'ready', affected: r.affected, otherTenants: r.otherTenants ?? 0 });
      })
      .catch((e: unknown) => {
        if (!cancelled) setImpact({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [api, vertical.slug, promote?.channel, promote?.versionId]);

  // The delete dialog's type-to-confirm guard. Null when closed.
  const [deleteInput, setDeleteInput] = useState<string | null>(null);

  // Which action is in flight, as the key the clicked control passes to `run`. Every
  // action here is a round trip plus a full re-walk of the detail — a second or more of
  // nothing, which is how an operator ends up clicking Admit twice and reading the
  // second refusal as the first one failing. One key, not a boolean: the spinner has to
  // land on the button that was pressed, and everything else merely goes flat.
  const [busy, setBusy] = useState<string | null>(null);

  // Scopes (installs) still bound to this vertical — what the delete refusal counts, and
  // what the retire panel below lets an operator clear. Excludes `reaped` tombstones
  // (terminal, they never block the delete). The retire dialog target + its hostnames,
  // plus a type-to-confirm guard because retiring a primary scope reaps it.
  const [boundScopes, setBoundScopes] = useState<Scope[]>([]);
  const [retire, setRetire] = useState<{ scope: Scope; hostnames: string[]; plan: RetirePlan; releases: string[] } | null>(null);
  const [retireInput, setRetireInput] = useState('');
  // #5537: a fork whose copy was just refused, and why. Set by that refusal alone, so deleting without a copy is
  // never offered first and never happens by itself.
  const [noCopy, setNoCopy] = useState<{ scope: Scope; plan: RetirePlan; why: string; unanswered: boolean } | null>(null);
  const [noCopyTyped, setNoCopyTyped] = useState('');
  const [noCopyReason, setNoCopyReason] = useState('');

  // Bulk selection over the bound scopes, keyed by id so a reload never carries a stale
  // row into an action — everything derives from the current `boundScopes`.
  const [selectedIds, setSelectedIds] = useState<Set<ScopeId>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  // Move-to-vertical (the #389 update-rebind): target lineages come from the registry,
  // loaded when the dialog opens. `ack` is the migration-digest override the control
  // plane demands when the two lineages' migration histories differ — bound (#2347) to
  // `reviews`, what each scope's crossing would apply, read before the dialog asks.
  // `reviewMoved`: a version changed since the review was first shown, so it asks again.
  const [move, setMove] = useState<{
    targets: { slug: string; name: string }[];
    choice: string;
    ack: boolean;
    reviews: ScopeMoveReview[] | null;
    reviewMoved?: boolean;
  } | null>(null);
  // Bulk retire: every selected scope with the hostnames each will release, armed by
  // typing the count (the Scopes-view convention for storage-wiping bulk actions).
  const [bulkRetire, setBulkRetire] = useState<{ scopes: Scope[]; hostnames: Map<ScopeId, string[]>; plans: Map<ScopeId, RetirePlan>; releases: string[] } | null>(null);
  const [bulkArmed, setBulkArmed] = useState('');

  // What every mutation control on the page is disabled by. Both halves matter: a bulk
  // run holds `bulkBusy` with no `busy` key of its own, so gating on `busy` alone left
  // Admit, Vouch, List/Unlist, the capability grants, Promote, Delete and single-scope
  // retire live while the selection was still being rebound or reaped — a second write
  // landing over rows the pending re-walk is about to replace.
  const pageBusy = busy !== null || bulkBusy;

  /**
   * Walk the detail and show it. Resolves to why a RE-walk failed — the answer already shown
   * stays, and the caller says so in the toast it was about to post anyway (App has one toast
   * slot, so a warning posted here would be replaced by the caller's success at once) — or
   * null when it landed, failed on the first read (the page's own error), or was superseded.
   */
  const loadDetail = useCallback(
    async (slug: string): Promise<string | null> => {
      const mine = ++reads.current;
      try {
        // Walked in FULL, not one page: the channel cards and the promote picker are
        // computations over the whole version set — a channel pointer whose version fell
        // outside a loaded page would render as "unset", a lie. Only the versions TABLE
        // below windows what it shows.
        const [vs, ch, sc, fl, eg] = await Promise.all([
          walkAll((p) => api.listVersions(slug, p)),
          walkAll((p) => api.listChannels(slug, p)),
          walkAll((p) => api.listScopes({ vertical: slug, ...p })),
          // The last 7 days of operational failures (#559) — one page is plenty for a
          // strip; the Failures view has the full history. Tolerated to empty: a control
          // plane predating the route must not fail the whole detail.
          api
            .listOpsFailures({
              vertical: slug,
              since: new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
              limit: 50,
            })
            .then((p) => p.entries)
            .catch(() => [] as OpsFailureEntry[]),
          // Observed egress (#859). Tolerated to null exactly like the failures strip: a
          // control plane with no span backend 501s here, and that must not take the whole
          // detail view down with it.
          api.verticalEgress(slug).catch(() => null),
        ]);
        if (mine !== reads.current) return null;
        setVersions(vs);
        setChannels(ch);
        setFailures(fl);
        setEgress(eg);
        // Reaped rows are terminal tombstones that never block the delete — the retire
        // panel lists only what still does (live + archived).
        setBoundScopes(sc.filter((s) => s.status !== 'reaped'));
        shown.current = true;
        setDetail(requestOk(true));
        return null;
      } catch (e) {
        if (mine !== reads.current) return null;
        // A failed first read is the page's error; a failed re-walk keeps the answer shown.
        if (shown.current) return (e as Error).message;
        setDetail(requestFailed(e));
        return null;
      }
    },
    [api],
  );

  /**
   * The toast after a write that landed, carrying a failed re-walk with it when there was one:
   * the write still happened, so the title stays what it did, and the page is said to be stale.
   */
  function toastAfter(stale: string | null, title: string, detail?: string, status?: 'success' | 'danger') {
    if (stale === null) onToast(title, detail, status);
    else onToast(title, `${detail ? `${detail} · ` : ''}this page could not re-read and may be out of date (${stale})`, 'danger');
  }

  // Re-walk versions + channels + bound scopes whenever the opened vertical changes.
  useEffect(() => {
    setVersions([]);
    setChannels([]);
    setBoundScopes([]);
    setFailures([]);
    setVersionsPage(0);
    setSelectedIds(new Set());
    shown.current = false;
    setDetail(requestLoading());
    void loadDetail(vertical.slug);
    // Leaving this slug (or the page) retires every read still out for it.
    return () => {
      reads.current++;
    };
  }, [vertical.slug, loadDetail]);

  /**
   * One mutation, with the whole visible cycle around it: the pressed control spins and
   * every other one goes inert until the request AND the re-walk that follows it have
   * landed, so the page never sits there looking as if the click missed.
   *
   * `key` is what the spinner is pinned to — a per-row string (`admit:<id>`) where the
   * action repeats down a table, a plain name where it does not.
   */
  // `notClean`: words for a write that landed but is not a plain success (#5537), shown instead of `title`.
  async function run(key: string, fn: () => Promise<unknown>, title: string, detail?: string | (() => string), notClean?: () => { title: string; detail: string } | null) {
    setBusy(key);
    try {
      // Read again after a refusal too: a write can fail after a step that landed (a retire's archive).
      const outcome = await afterWrite(fn, () => loadDetail(vertical.slug));
      onChanged();
      const words = outcome.ok ? (notClean?.() ?? null) : null;
      if (words) toastAfter(outcome.stale, words.title, words.detail, 'danger');
      else if (outcome.ok) toastAfter(outcome.stale, title, typeof detail === 'function' ? detail() : detail);
      else onToast('Refused', (outcome.error as Error).message, 'danger');
    } finally {
      setBusy(null);
    }
  }

  // Open the retire confirm for one bound scope, pre-loading the hostnames it will
  // release so the dialog can name exactly what goes offline (the visibility the
  // incident lacked — a reap that named nothing).
  async function openRetire(s: Scope) {
    setBusy(`open-retire:${s.id}`);
    try {
      // #4696: the plan this confirmation is about (the family, its states, every name), which the plane holds the retire to.
      const plan = await api.retirePlan(s.tenantId, s.id);
      const { releases } = await api.keptAddresses(s.tenantId, [s.id]);
      setRetireInput('');
      setRetire({ scope: s, hostnames: plan.hostnames.map((h) => h.hostname), plan, releases });
    } catch (e) {
      onToast('Failed to load hostnames', (e as Error).message, 'danger');
    } finally {
      setBusy(null);
    }
  }

  // Retire one scope, in `retireScope`'s order (a fork is hard-deleted).
  async function confirmRetire() {
    if (!retire) return;
    const s = retire.scope;
    let left: RetireOutcome = 'done';
    let released: string[] = [];
    await run(
      'retire',
      async () => {
        try {
          left = await retireScope(api, s, { archived: s.status === 'archived', plan: retire.plan, onReleased: (names) => { released = names; } });
        } catch (e) {
          const offer = mayDeleteWithoutCopy(s, e);
          if (offer) {
            setNoCopyTyped('');
            setNoCopyReason('');
            setNoCopy({ scope: s, plan: retire.plan, why: (e as Error).message, unanswered: offer === 'unanswered' });
          }
          // The archive landed and its reap did not: what the archive released stays released.
          if (released.length > 0) throw new Error(`${(e as Error).message}${releasedWords(released)}`);
          throw e;
        }
      },
      s.forkedFrom ? 'Snapshot deleted' : 'Scope retired',
      () => `${s.slug}${releasedWords(released)}`,
      () => {
        const words = retireOutcomeWords(left, s.slug);
        return words && { ...words, detail: `${words.detail}${releasedWords(released)}` };
      },
    ).then(() => setRetire(null));
  }

  // The second, explicit choice after a refused copy (#5537).
  async function confirmWithoutCopy() {
    if (!noCopy) return;
    const s = noCopy.scope;
    let left: RetireOutcome = 'done';
    await run(
      'retire-without-copy',
      async () => {
        left = await retireScope(api, s, { archived: s.status === 'archived', plan: noCopy.plan, withoutCopy: { reason: noCopyReason.trim() } });
      },
      'Snapshot deleted without a copy',
      s.slug,
      () => retireOutcomeWords(left, s.slug),
    ).then(() => setNoCopy(null));
  }

  const selectedScopes = boundScopes.filter((s) => selectedIds.has(s.id));
  // The rebind endpoint refuses a fork (reap and re-preview against the target instead),
  // so snapshots ride the selection for retire but never for a move.
  const movableScopes = selectedScopes.filter((s) => !s.forkedFrom);
  const allSelected = boundScopes.length > 0 && selectedScopes.length === boundScopes.length;

  function toggleOne(id: ScopeId, on: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // Open the move dialog: the target list is the registry minus this vertical, loaded
  // fresh so a just-created lineage (the exact migration use case) is offerable.
  async function openMove() {
    setBusy('open-move');
    try {
      const registry = await walkAll((p) => api.listVerticals(p));
      const targets = registry
        .filter((v) => v.slug !== vertical.slug)
        .map((v) => ({ slug: v.slug, name: v.name }));
      if (targets.length === 0) {
        onToast('No target apps', 'The registry has no other lineage to move onto.', 'danger');
        return;
      }
      setMove({ targets, choice: targets[0]!.slug, ack: false, reviews: null });
    } catch (e) {
      onToast('Failed to load apps', (e as Error).message, 'danger');
    } finally {
      setBusy(null);
    }
  }

  // Move every selected (non-fork) scope onto the target lineage's serving script —
  // sequential, each its own audited rebind; a mid-run refusal is surfaced verbatim
  // (the digest gate's message names the acknowledgement it wants) and stops the run,
  // so the operator re-runs the remainder rather than half-acknowledging.
  async function confirmMove() {
    if (!move) return;
    setBulkBusy(true);
    // #2347: the review first. Where a crossing's migrations differ, it is shown and the dialog
    // asks; every rebind then carries its own scope's binding.
    let reviews = move.reviews;
    if (reviews === null) {
      try {
        reviews = await readMoveReviews(api, movableScopes, move.choice);
      } catch (e) {
        setBulkBusy(false);
        onToast('Review unavailable', (e as Error).message, 'danger');
        return;
      }
      if (reviewsToShow(reviews).length > 0) {
        setMove({ ...move, reviews, ack: false });
        setBulkBusy(false);
        return;
      }
    }
    const run = await moveScopes(api, reviews, move.choice, move.ack);
    const ok = run.moved.length;
    if (run.reviewMoved) {
      // What the move would apply changed under the acknowledgement: read it again for the scopes
      // left, and ask again from scratch.
      const left = reviews.filter((r) => !run.moved.includes(r.scope.id)).map((r) => r.scope);
      setMove({ ...move, reviews: await readMoveReviews(api, left, move.choice).catch(() => null), ack: false, reviewMoved: true });
    } else if (run.refusal === null) {
      setMove(null);
      setSelectedIds(new Set());
    }
    // On a refusal the dialog stays open WITH the selection, so the operator can read the
    // message, tick the acknowledgement, and retry the remainder — scopes that did move drop
    // out of the selection naturally when the reload removes them from the bound list.
    onChanged();
    const stale = await loadDetail(vertical.slug);
    // Busy is released only once the re-walk has landed: a dialog that frees its confirm
    // while the page behind it is still the old one invites a second run over stale rows.
    setBulkBusy(false);
    toastAfter(
      stale,
      `${ok} scope${ok === 1 ? '' : 's'} moved to ${move.choice}`,
      run.reviewMoved ? 'A version changed while you were reviewing — this is what the move would apply now.' : (run.refusal ?? undefined),
      run.refusal ? 'danger' : 'success',
    );
  }

  // Open the bulk retire confirm: pre-load every selected scope's hostnames so the
  // dialog can name exactly what goes offline (the reap-safety lesson, at bulk scale).
  async function openBulkRetire() {
    setBusy('open-bulk-retire');
    try {
      const hostnames = new Map<ScopeId, string[]>();
      const plans = new Map<ScopeId, RetirePlan>();
      for (const s of selectedScopes) {
        const plan = await api.retirePlan(s.tenantId, s.id);
        hostnames.set(s.id, plan.hostnames.map((h) => h.hostname));
        plans.set(s.id, plan);
      }
      // #5796: each team's whole selection at once, since together they can pass a limit that each alone does not.
      const releases: string[] = [];
      for (const tenantId of new Set(selectedScopes.map((s) => s.tenantId))) {
        releases.push(...(await api.keptAddresses(tenantId, selectedScopes.filter((s) => s.tenantId === tenantId).map((s) => s.id))).releases);
      }
      setBulkArmed('');
      setBulkRetire({ scopes: selectedScopes, hostnames, plans, releases });
    } catch (e) {
      onToast('Failed to load hostnames', (e as Error).message, 'danger');
    } finally {
      setBusy(null);
    }
  }

  // Retire the whole selection, each scope in `retireScope`'s order. A mid-run failure is counted, not fatal — the
  // reload shows exactly which rows remain.
  async function confirmBulkRetire() {
    if (!bulkRetire) return;
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    // #5537: shown apart from the retired count, so staff see what needs a second look.
    let stranded = 0;
    let unconfirmed = 0;
    let uncopied = 0;
    const released: string[] = [];
    for (const s of bulkRetire.scopes) {
      try {
        const plan = bulkRetire.plans.get(s.id);
        // Every scope in the selection had its plan read when the dialog opened; one without is not retired.
        if (!plan) throw new Error(`no confirmed plan for ${s.id}`);
        const left = await retireScope(api, s, { archived: s.status === 'archived', plan, onReleased: (names) => released.push(...names) });
        if (left === 'stranded') stranded++;
        else if (left === 'unconfirmed') unconfirmed++;
        else ok++;
      } catch (e) {
        // A refused fork stays, and is offered the choice only when retired on its own. One that got no answer may be gone.
        const offer = mayDeleteWithoutCopy(s, e);
        if (offer === 'refused') uncopied++;
        else if (offer === 'unanswered') unconfirmed++;
        else failed++;
      }
    }
    setBulkRetire(null);
    setSelectedIds(new Set());
    onChanged();
    const stale = await loadDetail(vertical.slug);
    setBulkBusy(false);
    const apart = bulkRetireApart({ failed, stranded, unconfirmed, uncopied });
    toastAfter(stale, `${ok} scope${ok === 1 ? '' : 's'} retired${releasedWords(released)}`, apart ?? undefined, apart ? 'danger' : 'success');
  }

  const versionById = (id: string) => versions.find((v) => v.id === id);
  const channelVersion = (ch: ChannelName) =>
    versionById(channels.find((c) => c.channel === ch)?.versionId ?? '');

  // The walk keeps the route's default (asc by id, a ULID — so publish order). Everything
  // a HUMAN reads is newest-first instead: the last push is what a reader came for, and
  // burying it under a year of history is the wrong end of the list. Reversing the walked
  // array rather than re-sorting keeps the server's own ordering as the single authority.
  const newestFirst = useMemo(() => [...versions].reverse(), [versions]);

  // The versions table pages Prev/Next over that reversed set — a fixed window with a
  // position, not a list that only ever grows. `versionsPage` is clamped here so a
  // reload that shortens the list lands on the last page instead of an empty one.
  const versionPageCount = Math.max(1, Math.ceil(newestFirst.length / PAGE));
  const versionPage = Math.min(versionsPage, versionPageCount - 1);
  const versionStart = versionPage * PAGE;
  const versionRows = newestFirst.slice(versionStart, versionStart + PAGE);

  // What the promote dialog must surface: which digests differ between the version being
  // promoted and the one the channel points at now. A first promotion has nothing to
  // diff against, so nothing to acknowledge.
  const target = promote ? versionById(promote.versionId) : undefined;
  const current = promote ? channelVersion(promote.channel) : undefined;
  const { permissionChange: permChanged, migrationChange: migChanged } = target
    ? promotionNeeds(current, target)
    : { permissionChange: false, migrationChange: false };
  const breaks = exportBreakAckNeeded(impact);
  // #1677: the diffs the digests only hint at. A changed digest needs the review binding.
  const [review, setReview] = useState<ReviewState>({ kind: 'loading' });
  const ackSatisfied = promoteAckSatisfied({ permission: permChanged, migration: migChanged, exportBreak: breaks }, ack, review) &&
    (!copyGap?.none || ack.noCopy !== undefined) && (!copyGap?.skips || ack.copySkipped !== undefined);
  const reviewFrom = current?.id;
  const reviewTo = target?.id;
  useEffect(() => {
    if (!reviewFrom || !reviewTo || (!permChanged && !migChanged)) return;
    let cancelled = false;
    setReview({ kind: 'loading' });
    void readReview(api, vertical.slug, reviewFrom, reviewTo, { permission: permChanged, migration: migChanged }).then(
      (r) => {
        if (!cancelled) setReview(r);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, vertical.slug, reviewFrom, reviewTo, permChanged, migChanged]);

  const scopeColumns: TableColumn<Scope>[] = [
    {
      header: '',
      width: 36,
      render: (s) => (
        <SelectBox
          checked={selectedIds.has(s.id)}
          onChange={(on) => toggleOne(s.id, on)}
          ariaLabel={`Select ${s.slug}`}
        />
      ),
    },
    { header: 'Scope', render: (s) => <Tag mono>{s.slug}</Tag> },
    {
      header: 'Status',
      render: (s) => {
        // A row stuck in `provisioning` is a create that died mid-flight. Joined against
        // the failure record by scopeId (#559), the console can SAY why — "restore failed
        // (CF reference …)" — instead of showing an inert blue badge until the GC sweep
        // reaps it.
        const fail = s.status === 'provisioning' ? failures.find((f) => f.scopeId === s.id) : undefined;
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Badge status={fail ? 'danger' : statusTone(s.status)}>{statusLabel(s.status)}</Badge>
            {fail && (
              <span style={{ fontSize: 12, color: 'var(--status-danger-fg)' }}>
                {fail.stage ?? fail.operation} failed
                {fail.reference ? ` (CF reference ${fail.reference})` : ''}
              </span>
            )}
          </span>
        );
      },
    },
    { header: 'Kind', render: (s) => <Tag mono>{s.forkedFrom ? 'snapshot' : s.kind}</Tag> },
    {
      header: '',
      align: 'right',
      render: (s) => (
        <Button
          size="sm"
          variant="danger"
          loading={busy === `open-retire:${s.id}`}
          disabled={pageBusy}
          onClick={() => void openRetire(s)}
        >
          Retire…
        </Button>
      ),
    },
  ];

  const versionColumns: TableColumn<VerticalVersion>[] = [
    // A width of its own, `auto`: the table gives its first column ALL the slack otherwise,
    // and a short version string then sat in half the card while the Outbound hosts and the
    // Admit/Reject pair were squeezed to their narrowest and stacked. With every column auto,
    // the slack is shared by what each column holds.
    { header: 'Version', render: (v) => v.version, mono: true, width: 'auto' },
    { header: 'Pushed', render: (v) => v.createdAt.slice(0, 16).replace('T', ' '), mono: true, muted: true, width: 140 },
    // What the version was built with, as resolved at push: a deployed app keeps these until it is pushed again. `unknown` is not a guess, and what is shown is what the build reported, not proof.
    { header: 'Built with (reported)', render: (v) => buildPackagesLabel(v.origin?.packages), mono: true, muted: true, width: 'auto' },
    {
      header: 'Admission',
      // `effectiveAdmission`, not `v.admission`: an auto-admitted version is admitted AND
      // unpublishable, and collapsing the two into one green badge is what left an
      // operator staring at a List button that failed for no visible reason.
      render: (v) => {
        const a = effectiveAdmission(v);
        return (
          <span
            title={a === 'auto-admitted' || a === 'platform-built' ? (v.admissionNote ?? undefined) : undefined}
            style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}
          >
            <Badge status={admissionTone(a)}>{admissionLabel(a)}</Badge>
            {a === 'auto-admitted' && (
              <span style={{ color: 'var(--text-placeholder)', fontSize: 12 }}>
                needs a vouch to list
              </span>
            )}
            {a === 'platform-built' && (
              <span style={{ color: 'var(--text-placeholder)', fontSize: 12 }}>
                built from source, not reviewed
              </span>
            )}
          </span>
        );
      },
    },
    // K-74: `false` is what the platform read off the upload at push: no kernel scope, nothing to deliver, so the delivery-broker gate does not apply. Anything else says nothing of the code.
    {
      header: 'Kernel scope',
      render: (v) =>
        v.kernelScope === false ? (
          <span title="The platform read this upload as carrying no kernel scope: it has nothing to deliver, so the delivery-broker gate does not apply to it. The scheduled pass still holds its pair.">
            <Badge status="neutral">no kernel scope</Badge>
          </span>
        ) : (
          <span style={{ color: 'var(--text-placeholder)' }}>—</span>
        ),
      width: 'auto',
    },
    {
      // The declared outbound surface (#303, D-46) — part of what admitting means, so it
      // renders beside the Admit button: which third-party hosts this version's worker may
      // fetch. `none` is the healthy default (connectors + the email relay need no
      // declaration); `undeclared` = a pre-#303 push the egress worker meters but does not
      // enforce until the next push.
      header: 'Outbound',
      render: (v) => {
        // What this version was OBSERVED reaching (#859), beside what it DECLARED. The
        // two belong in one cell: the admit decision is about the difference, and a
        // reader comparing two columns by eye is how drift gets missed.
        // #3358: a version runs on its own preview script and, while it is the one served, on the
        // serving script too, so both are this version's.
        const scripts = egress?.byService.filter((b) => b.versionId === v.id) ?? [];
        const observed = egress?.rows.filter((r) => scripts.some((b) => b.service === r.service)) ?? [];
        const undeclared = observed.filter((r) => r.undeclared);
        const watched = scripts.filter((b) => b.spansRecorded);
        // Declared and seen by NO watched script. Only a watched script's silence counts.
        const unused = (v.outbound ?? []).filter((h) => watched.length > 0 && watched.every((b) => b.unused.includes(h)));
        return (
          <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
            {v.outbound == null ? (
              <span style={{ color: 'var(--text-placeholder)' }}>undeclared (unenforced)</span>
            ) : v.outbound.length === 0 ? (
              <span style={{ color: 'var(--text-placeholder)' }}>none</span>
            ) : (
              <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
                {v.outbound.map((h) => (
                  // A declared host not seen in the window is dimmed, never flagged: a
                  // quiet window is not evidence of anything, so it must not read as a fault.
                  <span
                    key={h}
                    title={unused.includes(h) ? 'declared — not seen in this window' : undefined}
                    style={unused.includes(h) ? { opacity: 0.55 } : undefined}
                  >
                    <Tag mono>{h}</Tag>
                  </span>
                ))}
              </span>
            )}
            {/* #3358: no span of any kind, so nothing it called could have been seen. Said here,
                because an empty cell would read as "reached nothing it should not". */}
            {scripts.length > 0 && watched.length === 0 && (
              <span style={{ color: 'var(--text-placeholder)', fontSize: 12 }} title="This version's scripts recorded no spans in the window: tracing is off for them, or they served nothing. Its egress was not observed.">
                egress not observed — no spans recorded
              </span>
            )}
            {undeclared.length > 0 && (
              <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>
                {undeclared.map((r) => (
                  <span key={`${r.host}-${r.origin}`} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                    <Badge status="danger">undeclared</Badge>
                    <span title={r.sampleUrl ?? undefined}>
                      <Tag mono>{r.host}</Tag>
                    </span>
                    {/* The origin is the point: DO-originated egress is the half the
                        egress worker never intercepted, so it was never refused. */}
                    <span style={{ color: 'var(--text-placeholder)', fontSize: 12 }}>
                      {r.origin === 'durable-object' ? 'from a durable object — not enforced' : `from the ${r.origin}`}
                      {` · ${r.calls}×`}
                    </span>
                  </span>
                ))}
              </span>
            )}
          </span>
        );
      },
    },
    {
      header: 'Deployment',
      render: (v) =>
        v.deploymentRef ? (
          <Tag mono>{v.deploymentRef}</Tag>
        ) : (
          <span style={{ color: 'var(--text-placeholder)' }}>not deployed</span>
        ),
    },
    {
      header: '',
      align: 'right',
      render: (v) =>
        v.admission === 'pending' ? (
          // One line, always: wrapped, a narrow cell put Reject under Admit.
          <span style={{ display: 'inline-flex', gap: 8 }}>
            <Button
              size="sm"
              loading={busy === `admit:${v.id}`}
              disabled={pageBusy}
              onClick={() => openAdmit(v, 'admit')}
            >
              Admit
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={busy === `reject:${v.id}`}
              disabled={pageBusy}
              onClick={() =>
                run(
                  `reject:${v.id}`,
                  () => api.rejectVersion(vertical.slug, v.id, 'rejected from console'),
                  'Version rejected',
                  v.version,
                )
              }
            >
              Reject
            </Button>
          </span>
        ) : awaitingStaffVouch(v) ? (
          // The SAME endpoint as Admit — `admitVersion` upgrades an auto-admission to a
          // manual one by clearing the note (audited). It was previously unreachable from
          // here, because this cell only rendered for `pending`, so a private vertical
          // could never be listed through the console at all: the one action that unblocks
          // publishing had no button. Labelled "Vouch" because that is what it records —
          // the version is already admitted; what is missing is a human behind it.
          <Button
            size="sm"
            loading={busy === `vouch:${v.id}`}
            disabled={pageBusy}
            onClick={() => openAdmit(v, 'vouch')}
          >
            Vouch
          </Button>
        ) : null,
    },
  ];

  async function readAdmissionReview(versionId: string) {
    try {
      const value = await api.versionInstallReview(vertical.slug, versionId);
      setAdmit((a) => (a && a.versionId === versionId ? { ...a, review: { kind: 'ready', value } } : a));
    } catch (e) {
      const message = (e as Error).message;
      setAdmit((a) => (a && a.versionId === versionId ? { ...a, review: { kind: 'error', message } } : a));
    }
  }

  function openAdmit(v: { id: string; version: string }, mode: AdmitState['mode']) {
    setAdmit({ versionId: v.id, version: v.version, mode, review: { kind: 'loading' } });
    void readAdmissionReview(v.id);
  }

  async function confirmAdmit() {
    if (!admit || admit.review.kind !== 'ready') return;
    const { versionId, version, mode } = admit;
    const key = `${mode}:${versionId}`;
    setBusy(key);
    try {
      await api.admitVersion(vertical.slug, versionId, { digest: admit.review.value.review.digest });
    } catch (e) {
      if (installReviewReasonIn((e as { body?: unknown }).body) !== undefined) {
        // The version's stored rows no longer give the digest this review was read with: show
        // the review as it is now, in this same dialog, and ask again.
        setAdmit((a) => (a ? { ...a, review: { kind: 'loading' } } : a));
        void readAdmissionReview(versionId);
        onToast('Review again', 'The version changed while you were reviewing it — this is the review as it is now.', 'danger');
      } else {
        onToast('Refused', (e as Error).message, 'danger');
      }
      return;
    } finally {
      setBusy(null);
    }
    onChanged();
    toastAfter(await loadDetail(vertical.slug), mode === 'admit' ? 'Version admitted' : 'Version vouched for', version);
    setAdmit(null);
  }

  async function confirmPromote() {
    if (!promote) return;
    if (!ackSatisfied) {
      onToast('Review and acknowledge the change to promote', 'The permission or migration surface changed.', 'danger');
      return;
    }
    setBusy('promote');
    try {
      await api.promoteVersion(vertical.slug, promote.channel, promote.versionId, boundAcknowledgement(ack, review));
    } catch (e) {
      // #2333: the review these boxes were ticked against is no longer what the promote would apply
      // (or an acknowledgement went without one). Reload what the channel points at, which
      // re-reads the review in this same dialog, and ask again from scratch.
      const body = (e as { body?: unknown }).body;
      const none = prePromoteNoCopyIn(body);
      const skips = prePromoteCopySkipsIn(body);
      if (none || skips) {
        const next = afterCopyRefusal(ack, copyGap, { none, skips });
        setCopyGap(next.gap);
        setAck(next.ack);
        onToast('No safety copy', 'Read what this release takes no copy of, and acknowledge it to promote.', 'danger');
      } else if (promoteReviewReasonIn(body) !== undefined) {
        setCopyGap(null);
        setAck({});
        await loadDetail(vertical.slug);
        onToast('Review again', 'The channel changed while you were reviewing — this is what the promotion would apply now.', 'danger');
      } else {
        onToast('Refused', (e as Error).message, 'danger');
      }
      return;
    } finally {
      setBusy(null);
    }
    onChanged();
    toastAfter(await loadDetail(vertical.slug), `Promoted ${promote.channel}`, versionById(promote.versionId)?.version);
    setPromote(null);
    setAck({});
    setCopyGap(null);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <Card
        title={vertical.name}
        description={`Versions and channels — ${vertical.slug}`}
        actions={
          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 8 }}>
            {/* List = the staff publish admission (marketplace-publish.md §5), so it gets
                the primary variant — it widens the audience to every tenant; Unlist is
                danger because it pulls a live listing. The API refuses listing while prod
                points at an auto-admitted version — that refusal surfaces verbatim via
                `run` (409, once errors.ts stopped collapsing it into a generic 500), and
                the Vouch button in the versions table below is the way out. Deliberately
                not pre-checked here: the server owns the rule. */}
            <Button
              variant={vertical.listed ? 'danger' : 'primary'}
              loading={busy === 'listed'}
              disabled={pageBusy}
              onClick={() =>
                run(
                  'listed',
                  () => api.setVerticalListed(vertical.slug, !vertical.listed),
                  vertical.listed ? 'App unlisted' : 'App listed',
                  vertical.slug,
                )
              }
            >
              {vertical.listed ? 'Unlist' : 'List'}
            </Button>
            <Button
              variant="secondary"
              loading={busy === 'installs'}
              disabled={pageBusy}
              onClick={() =>
                run(
                  'installs',
                  () => api.setInstallsBlocked(vertical.slug, !vertical.installsBlocked),
                  vertical.installsBlocked ? 'Installs allowed' : 'Installs blocked',
                  vertical.slug,
                )
              }
            >
              {vertical.installsBlocked ? 'Allow installs' : 'Block installs'}
            </Button>
            {/* The tenant-provisioner capability (#412/#444) — grant = this vertical's
                scopes may create customer tenants via platform intents, so revoke is the
                safe direction and grant deliberately reads as the loud one. With a
                manifest-declared `provisions` request pending (#455) it reads as the
                approval it is. */}
            <Button
              variant="secondary"
              loading={busy === 'provisioner'}
              disabled={pageBusy}
              onClick={() =>
                run(
                  'provisioner',
                  () => api.setTenantProvisioner(vertical.slug, !vertical.tenantProvisioner),
                  vertical.tenantProvisioner ? 'Provisioner capability revoked' : 'Provisioner capability granted',
                  vertical.slug,
                )
              }
            >
              {vertical.tenantProvisioner
                ? 'Revoke provisioner'
                : vertical.provisions?.length
                  ? 'Approve provisioner'
                  : 'Grant provisioner'}
            </Button>
            {/* The email-sender capability (#303) — grant = this vertical's scopes may send
                transactional mail through the platform relay. Revoke is the safe direction;
                a manifest-declared `sendsEmail` request reads the grant as the approval it is. */}
            <Button
              variant="secondary"
              loading={busy === 'emailSender'}
              disabled={pageBusy}
              onClick={() =>
                run(
                  'emailSender',
                  () => api.setEmailSender(vertical.slug, !vertical.emailSender),
                  vertical.emailSender ? 'Email-sender capability revoked' : 'Email-sender capability granted',
                  vertical.slug,
                )
              }
            >
              {vertical.emailSender
                ? 'Revoke email sender'
                : vertical.sendsEmail
                  ? 'Approve email sender'
                  : 'Grant email sender'}
            </Button>
            <Button variant="danger" disabled={pageBusy} onClick={() => setDeleteInput('')}>
              Delete…
            </Button>
            <Button variant="secondary" onClick={onBack}>
              All apps
            </Button>
          </span>
        }
      >
        {/* Declared provisioner intent (#455): what the manifest asks to provision, shown
            against the grant state so the approve action is an informed read. */}
        {vertical.provisions?.length ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, fontSize: 12.5 }}>
            <Badge status={vertical.tenantProvisioner ? 'warning' : 'info'}>
              {vertical.tenantProvisioner ? 'provisions' : 'requests to provision'}
            </Badge>
            {vertical.provisions.map((prov) => (
              <Tag key={prov} mono>
                {prov}
              </Tag>
            ))}
          </div>
        ) : null}

        {/* Declared email-sender intent (#303): the manifest asks to send transactional mail,
            shown against the grant state so approving is an informed read. */}
        {vertical.sendsEmail ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, fontSize: 12.5 }}>
            <Badge status={vertical.emailSender ? 'warning' : 'info'}>
              {vertical.emailSender ? 'sends email' : 'requests to send email'}
            </Badge>
          </div>
        ) : null}

        {/* Recent operational failures (#559): the week the crm-eff incident made the case
            for — 5 failed restores would have been visible HERE at a glance instead of
            reconstructed from expiring per-version observability logs. */}
        {failures.length > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              marginBottom: 16,
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid var(--status-danger-border, var(--border-default))',
              background: 'var(--status-danger-bg, var(--surface-card))',
              fontSize: 12.5,
            }}
          >
            <Badge status="danger">
              {failures.length} failure{failures.length === 1 ? '' : 's'} · 7 days
            </Badge>
            <span style={{ color: 'var(--text-secondary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              latest: {failures[0]!.operation}
              {failures[0]!.stage ? ` · ${failures[0]!.stage}` : ''} at{' '}
              {failures[0]!.at.slice(0, 16).replace('T', ' ')}
              {failures[0]!.reference ? ` — reference ${failures[0]!.reference}` : ''}
            </span>
            <Button size="sm" variant="ghost" onClick={() => onOpenFailures(vertical.slug)}>
              View all
            </Button>
          </div>
        )}

        {detail.state === 'loading' ? (
          <VersionsSkeleton />
        ) : detail.state === 'error' ? (
          <RequestError
            what="this app's versions"
            error={detail.error}
            style={{ padding: '8px 0' }}
            onRetry={() => {
              setDetail(requestLoading());
              void loadDetail(vertical.slug);
            }}
          />
        ) : (
          <>
          {/* Channels: the named pointers promotion moves. */}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
            {CHANNELS.map((ch) => {
              const v = channelVersion(ch);
              const pointer = channels.find((c) => c.channel === ch);
              return (
                <div
                  key={ch}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    border: '1px solid var(--border-default)',
                    borderRadius: 8,
                    padding: '8px 12px',
                    background: 'var(--surface-card)',
                  }}
                >
                  <span style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)' }}>
                    {ch}
                  </span>
                  {v ? (
                    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 8 }}>
                      <Tag mono>{v.version}</Tag>
                      {pointer && (
                        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                          {pointer.updatedAt.slice(0, 16).replace('T', ' ')}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span style={{ color: 'var(--text-placeholder)', fontSize: 12.5 }}>unset</span>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pageBusy || !versions.some(promotable)}
                    onClick={() => {
                      setAck({});
                      // The NEWEST admitted release, matching the order the picker lists
                      // them in — an oldest-first default sat at the bottom of the list.
                      setPromote({ channel: ch, versionId: newestFirst.find(promotable)?.id ?? '' });
                    }}
                  >
                    Promote…
                  </Button>
                </div>
              );
            })}
          </div>

          {/* What the Outbound column's observed half is worth (#859). An egress read is
              head-sampled and row-capped, so an absent host is NOT evidence a version never
              called it — and a reader who takes "no undeclared hosts" as a clean bill of
              health has been misled by a partial answer. Say the coverage out loud, every
              time, rather than only when something looks wrong. */}
          {egress && (
            <div style={{ padding: '8px 0 0', color: 'var(--text-placeholder)', fontSize: 12 }}>
              Observed egress: last {egress.hours}h
              {egress.samplingRate === null
                ? ', sampling rate unknown — absence of a host is not proof it was never called'
                : `, sampled at ${Math.round(egress.samplingRate * 100)}%`}
              {egress.unobserved.length > 0 &&
                (egress.unobserved.length === egress.byService.length
                  ? ' · NOT OBSERVED: no script recorded a span, so an empty list is not a clean result'
                  : ` · ${egress.unobserved.length} of ${egress.byService.length} scripts recorded no spans and were not observed`)}
              {egress.truncated && ' · TRUNCATED: the host list is a floor, not the whole set'}
              {egress.servicesTruncated &&
                ` · only ${egress.versionsConsidered} of ${egress.versionsTotal} deployed versions were queried`}
            </div>
          )}

          {/* Newest first — the most recent push is the row a reader opened this page for.
              Paged Prev/Next over the already-walked set (the Scopes-view footer), so the
              position is stated rather than implied by how many times Load-more was hit. */}
          <Table columns={versionColumns} rows={versionRows} emptyText="No versions published yet." />
          {newestFirst.length > PAGE && (
            <div
              style={{
                padding: '12px 0 0',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                Showing {versionStart + 1}–{Math.min(versionStart + PAGE, newestFirst.length)} of {newestFirst.length}
              </span>
              <span style={{ flex: 1 }} />
              <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                Page {versionPage + 1} of {versionPageCount}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={versionPage === 0}
                onClick={() => setVersionsPage(versionPage - 1)}
              >
                Prev
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={versionPage >= versionPageCount - 1}
                onClick={() => setVersionsPage(versionPage + 1)}
              >
                Next
              </Button>
            </div>
          )}

          {/* Bound scopes — the installs this vertical still backs, and what the delete
              refusal counts. Retiring each (release names → reap; forks are hard-deleted)
              is what frees the vertical for deletion, done here where the operator can see
              exactly which scope and which names, per the reap-safety lesson. */}
          {boundScopes.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
                <h4 style={{ margin: 0, fontSize: 13 }}>Bound scopes ({boundScopes.length})</h4>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  installs still on this app — move or retire each before the app can be deleted
                </span>
                <span style={{ flex: 1 }} />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedIds(allSelected ? new Set() : new Set(boundScopes.map((s) => s.id)))}
                >
                  {allSelected ? 'Clear selection' : 'Select all'}
                </Button>
              </div>
              {/* Bulk bar — Move rides the #389 rebind (data-first, source kept as backout);
                  Retire wipes storage and is armed by typing the count in its dialog. */}
              {selectedScopes.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '8px 12px',
                    marginBottom: 8,
                    borderRadius: 8,
                    border: '1px solid var(--border-default)',
                    background: 'var(--surface-inset)',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                    {selectedScopes.length} selected
                  </span>
                  <span style={{ flex: 1 }} />
                  {movableScopes.length > 0 && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={busy === 'open-move'}
                      disabled={pageBusy}
                      onClick={() => void openMove()}
                    >
                      Move to app… ({movableScopes.length})
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    loading={busy === 'open-bulk-retire'}
                    disabled={pageBusy}
                    onClick={() => void openBulkRetire()}
                  >
                    Retire… ({selectedScopes.length})
                  </Button>
                </div>
              )}
              <Table columns={scopeColumns} rows={boundScopes} emptyText="" />
            </div>
          )}
          </>
        )}
      </Card>

      {/* K-69: how far a promote's provision reconcile has reached this vertical's installs. */}
      <ReconcileProgress api={api} slug={vertical.slug} />

      {/* Admit or vouch for one version: its install review first, approved against its digest. */}
      <Dialog
        open={admit !== null}
        width={720}
        title={admit ? `${admit.mode === 'admit' ? 'Admit' : 'Vouch for'} ${vertical.slug} ${admit.version}` : ''}
        description="What an install of this version is asked to accept. The admission records this review's digest, and is refused if the version's stored rows change before it lands."
        confirmLabel={admit?.mode === 'vouch' ? 'Vouch for this version' : 'Admit this version'}
        confirmDisabled={admit?.review.kind !== 'ready'}
        busy={admit !== null && busy === `${admit.mode}:${admit.versionId}`}
        onConfirm={() => void confirmAdmit()}
        onCancel={() => setAdmit(null)}
      >
        {admit?.review.kind === 'loading' && <Skeleton w="100%" h={120} />}
        {admit?.review.kind === 'error' && (
          <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
            Could not read the install review ({admit.review.message}). Reopen this dialog to retry before admitting.
          </div>
        )}
        {admit?.review.kind === 'ready' && <InstallReviewView review={admit.review.value} />}
      </Dialog>

      {/* Delete — type the slug to confirm. The control plane refuses while any scope is
          still bound, so a mistaken confirm cannot strand a live scope. */}
      <Dialog
        open={deleteInput !== null}
        danger
        title={`Delete ${vertical.slug}`}
        description="Removes the app, its versions, and its channels from the registry. Refused while any scope is still bound to it. Its serving scripts are deleted with it; scripts of archived installs stay."
        confirmLabel="Delete vertical"
        confirmDisabled={deleteInput !== vertical.slug || boundScopes.length > 0}
        busy={busy === 'delete'}
        onConfirm={() => {
          void run('delete', () => api.deleteVertical(vertical.slug), 'App deleted', vertical.slug).then(() => {
            setDeleteInput(null);
            onBack();
          });
        }}
        onCancel={() => setDeleteInput(null)}
      >
        {boundScopes.length > 0 && (
          <div style={{ marginBottom: 12, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
            {boundScopes.length} scope(s) still bound — retire them above first.
          </div>
        )}
        <Input
          label={`Type ${vertical.slug} to confirm`}
          mono
          placeholder={vertical.slug}
          value={deleteInput ?? ''}
          onChange={(e) => setDeleteInput(e.target.value)}
        />
      </Dialog>

      {/* Retire one bound scope — the reap, made visible. Names every hostname that
          goes offline, and arms behind a type-the-slug confirm because retiring a primary scope
          reaps its storage (a fork is hard-deleted). Both take a copy first; only a primary's can be restored. */}
      <Dialog
        open={retire !== null}
        danger
        title={retire ? `Retire ${retire.scope.slug}` : ''}
        description={
          retire?.scope.forkedFrom
            ? 'Deletes this snapshot fork — its storage, hostnames, and directory row — once a copy is taken and checked (if none can be made, you are asked whether to delete without one). Irreversible: the copy is held for up to ' + FORK_DELETE_COPY_DAYS + ' days, and the console and the API cannot restore a deleted fork’s copy.'
            : 'Archives the scope, then reaps it. Its platform addresses are kept for its team, and its other hostnames are released. Its storage is wiped after a copy is taken, which is kept for up to 30 days; staff restore it into a new scope (uploaded files are not in it). The wipe itself is irreversible.'
        }
        confirmLabel={retire?.scope.forkedFrom ? 'Delete snapshot' : 'Retire scope'}
        confirmDisabled={retireInput !== retire?.scope.slug}
        busy={busy === 'retire'}
        onConfirm={() => void confirmRetire()}
        onCancel={() => setRetire(null)}
      >
        {retire && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {retire.hostnames.length > 0 ? (
              <div style={{ fontSize: 12.5 }}>
                <div style={{ color: 'var(--text-tertiary)', marginBottom: 6 }}>
                  These names go offline:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {retire.hostnames.map((h) => (
                    <Tag key={h} mono>
                      {h}
                    </Tag>
                  ))}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>No hostnames bound.</div>
            )}
            <KeptReleases releases={retire.releases} />
            <Input
              label={`Type ${retire.scope.slug} to confirm`}
              mono
              placeholder={retire.scope.slug}
              value={retireInput}
              onChange={(e) => setRetireInput(e.target.value)}
            />
          </div>
        )}
      </Dialog>

      {/* #5537: reached only from a refused copy. A fork holds real people's data, so deleting it is never a dead end. */}
      <Dialog
        open={noCopy !== null}
        danger
        title={noCopy ? `Delete ${noCopy.scope.slug} without a copy` : ''}
        description={
          noCopy?.unanswered
            ? 'The delete got no answer, so it is not known whether this snapshot fork was deleted, or is still being deleted. Reload and check the list first. If it is still there, you can delete it without a copy; that takes no copy, and it cannot be undone.'
            : 'No copy of this snapshot fork could be made, so it was not deleted. You can delete it anyway. This delete takes no copy, and it cannot be undone.'
        }
        confirmLabel="Delete without a copy"
        confirmDisabled={noCopyTyped !== WITHOUT_COPY_PHRASE || noCopyReason.trim() === '' || pageBusy}
        busy={busy === 'retire-without-copy'}
        onConfirm={() => void confirmWithoutCopy()}
        onCancel={() => setNoCopy(null)}
      >
        {noCopy && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{noCopy.why}</div>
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
          </div>
        )}
      </Dialog>

      {/* Move — the #389 update-rebind, from the console. Data-first: the target's serving
          script gets the data, the source script stays as the backout, and the control
          plane's digest gate refuses a crossing between diverged migration histories
          unless acknowledged. Forks never move (reap and re-preview against the target). */}
      <Dialog
        open={move !== null}
        title={`Move ${movableScopes.length} scope${movableScopes.length === 1 ? '' : 's'} to another vertical`}
        description="Rebinds each scope onto the target lineage's serving script, data first. The source script is kept as the backout. Refused per scope when the migration digests differ, unless acknowledged."
        confirmLabel="Move scopes"
        confirmDisabled={
          !move?.choice || movableScopes.length === 0 || (move.reviews !== null && reviewsToShow(move.reviews).length > 0 && !move.ack)
        }
        busy={bulkBusy}
        onConfirm={() => void confirmMove()}
        onCancel={() => setMove(null)}
      >
        {move && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {movableScopes.map((s) => (
                <Tag key={s.id} mono>
                  {s.slug}
                </Tag>
              ))}
            </div>
            {selectedScopes.length > movableScopes.length && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                {selectedScopes.length - movableScopes.length} selected snapshot fork(s) stay behind — a fork
                cannot be rebound; reap it and re-preview against the target.
              </span>
            )}
            <Select
              label="Target app"
              value={move.choice}
              onChange={(e) => setMove({ ...move, choice: e.target.value, ack: false, reviews: null, reviewMoved: false })}
              options={move.targets.map((t) => ({ value: t.slug, label: `${t.name} — ${t.slug}` }))}
            />
            {move.reviewMoved && (
              <span role="status" style={{ fontSize: 12.5, color: 'var(--status-warning-fg)' }}>
                A version changed while you were reviewing this move, so what it would apply changed too. This is the review as it
                stands now — read it again; nothing ticked before carries over.
              </span>
            )}
            {move.reviews !== null &&
              reviewsToShow(move.reviews).map(({ review, scopes: on }) => (
                <div key={review.review.digest} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {on.map((s) => s.slug).join(', ')}: {review.base ? `${review.base.vertical} ${review.base.versionId}` : 'no bound version'} →{' '}
                    {review.target.vertical} {review.target.versionId}. The migrations differ; this is what the move applies.
                  </span>
                  {review.migrationsWithheld ? (
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      The SQL is shown only to the owner of both apps.
                    </span>
                  ) : (
                    <MigrationDiffView review={migrationReviewOf(review.migrations, review.classes)} />
                  )}
                </div>
              ))}
            {move.reviews !== null && reviewsToShow(move.reviews).length > 0 && (
              <Checkbox
                label="I have read the migrations above and acknowledge them"
                description="The acknowledgement answers exactly this review; if a version changes before the move lands, the control plane refuses it and this dialog asks again."
                checked={move.ack}
                onChange={(v) => setMove({ ...move, ack: v })}
              />
            )}
          </div>
        )}
      </Dialog>

      {/* Bulk retire — the single-scope retire at selection scale. Names every hostname
          that goes offline, and arms by typing the count (the storage-wiping bulk
          convention from the fleet view). */}
      <Dialog
        open={bulkRetire !== null}
        danger
        title={bulkRetire ? `Retire ${bulkRetire.scopes.length} scope${bulkRetire.scopes.length === 1 ? '' : 's'}` : ''}
        description="For each scope: archives it, then reaps it (a snapshot fork is hard-deleted). An archived app’s platform addresses are kept for its team; every other hostname is released. Storage is wiped after a copy is taken, kept for up to 30 days; staff restore it into a new scope (uploaded files are not in it), except a deleted fork’s copy, which the console and the API cannot restore. The wipe itself is irreversible."
        confirmLabel="Retire scopes"
        confirmDisabled={bulkArmed !== String(bulkRetire?.scopes.length ?? 0)}
        busy={bulkBusy}
        onConfirm={() => void confirmBulkRetire()}
        onCancel={() => setBulkRetire(null)}
      >
        {bulkRetire && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
              {bulkRetire.scopes.map((s) => {
                const names = bulkRetire.hostnames.get(s.id) ?? [];
                return (
                  <div key={s.id} style={{ fontSize: 12.5, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6 }}>
                    <Tag mono>{s.slug}</Tag>
                    {names.length > 0 ? (
                      names.map((h) => (
                        <span key={h} style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-tertiary)' }}>
                          {h}
                        </span>
                      ))
                    ) : (
                      <span style={{ color: 'var(--text-placeholder)' }}>no hostnames</span>
                    )}
                  </div>
                );
              })}
            </div>
            <KeptReleases releases={bulkRetire.releases} />
            <Input
              label={`Type ${bulkRetire.scopes.length} to confirm`}
              mono
              placeholder={String(bulkRetire.scopes.length)}
              value={bulkArmed}
              onChange={(e) => setBulkArmed(e.target.value)}
            />
          </div>
        )}
      </Dialog>

      {/* Promote — the blast-radius moment. The digest diff is shown, and a changed
          permission or migration surface must be acknowledged before the confirm frees. */}
      <Dialog
        open={promote !== null}
        title={promote ? `Promote ${promote.channel}` : ''}
        description="Point a channel at an admitted release."
        confirmLabel="Promote"
        confirmDisabled={!ackSatisfied}
        busy={busy === 'promote'}
        onConfirm={() => void confirmPromote()}
        onCancel={() => {
          setPromote(null);
          setAck({});
          setCopyGap(null);
        }}
      >
        {promote && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Select
              label="Version"
              value={promote.versionId}
              onChange={(e) => {
                setPromote({ ...promote, versionId: e.target.value });
                setCopyGap(null);
                setAck(({ noCopy: _n, copySkipped: _s, ...rest }) => rest);
              }}
              options={newestFirst
                .filter(promotable)
                .map((v) => ({ value: v.id, label: `${v.version} — ${v.createdAt.slice(0, 16).replace('T', ' ')}` }))}
            />
            {current && (
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                {promote.channel} currently points at <Tag mono>{current.version}</Tag>.
                {!permChanged && !migChanged ? ' No permission or migration change.' : ' Review the change below.'}
              </p>
            )}
            {(permChanged || migChanged) && review.kind === 'loading' && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Reading the diff…</span>
            )}
            {(permChanged || migChanged) && review.kind === 'error' && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                Could not read the diff ({review.message}). Reopen this dialog to retry the review before promoting.
              </span>
            )}
            {permChanged && review.kind === 'ready' && review.permission && <PermissionDiffView review={review.permission} />}
            {permChanged && (
              <Checkbox
                label="Permission surface changed"
                description="The permission digest differs — acknowledge you have read the permission diff."
                checked={!!ack.permissionChange}
                onChange={(v) => setAck((a) => ({ ...a, permissionChange: v }))}
              />
            )}
            {migChanged && review.kind === 'ready' && review.migration && <MigrationDiffView review={review.migration} />}
            {migChanged && (
              <Checkbox
                label="Migrations changed"
                description="The migration digest differs — acknowledge you have read the migration diff."
                checked={!!ack.migrationChange}
                onChange={(v) => setAck((a) => ({ ...a, migrationChange: v }))}
              />
            )}
            {/* #1705 PR 3: installed apps that import an export this version drops or re-versions. */}
            {breaks && impact.kind === 'ready' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  These installed apps import an event this version no longer exports at the version they read:
                </span>
                {impact.affected.map((b) => (
                  <span key={`${b.scopeId}:${b.type}`} style={{ fontSize: 12.5 }}>
                    <Tag mono>{b.vertical}</Tag> in <Tag mono>{b.tenantId}</Tag> imports <Tag mono>{b.type}</Tag> v{b.schemaVersion}
                    {b.incoming === null ? ' — no longer exported' : ` — now v${b.incoming}`}
                  </span>
                ))}
                <Checkbox
                  label="Installed apps stop receiving these events"
                  description="Their edges withhold the type until each app is updated. Nothing is lost, and nothing arrives either."
                  checked={!!ack.exportBreak}
                  onChange={(v) => setAck((a) => ({ ...a, exportBreak: v }))}
                />
              </div>
            )}
            {impact.kind === 'error' && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                Could not read which installed apps this promotion affects ({impact.message}). The registry still refuses one
                that breaks an import.
              </span>
            )}
            {copyGap?.skips && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  No safety copy can be taken of these installs: the copy their script serves holds none of their data.
                </span>
                {copyGap.skips.map((x) => (
                  <span key={x.scopeId} style={{ fontSize: 12.5 }}>
                    <Tag mono>{x.scopeId}</Tag> {x.reason}
                  </span>
                ))}
                <Checkbox
                  label={`Release without a copy of ${copyGap.skips.length === 1 ? 'this install' : `these ${copyGap.skips.length} installs`}`}
                  description="Releasing it is how such an install is served from its data again. An install not listed here refuses the promote again."
                  checked={ack.copySkipped !== undefined}
                  onChange={(v) => setAck((a) => ({ ...a, copySkipped: v ? copyGap.skips!.map((x) => x.scopeId) : undefined }))}
                />
              </div>
            )}
            {copyGap?.none && (
              <Checkbox
                label={`Release without a copy of ${copyGap.none.installs} install(s) in ${copyGap.none.teams} team(s)`}
                description="This version changes the database, and no safety copy is taken of these installs. If either count grows before the promote lands, it asks again."
                checked={ack.noCopy !== undefined}
                onChange={(v) => setAck((a) => ({ ...a, noCopy: v ? copyGap.none! : undefined }))}
              />
            )}
            {!ackSatisfied && (
              <span style={{ fontSize: 12, color: 'var(--status-warning-fg, var(--text-tertiary))' }}>
                Read and acknowledge the current review to promote.
              </span>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}

const diffBox = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12.5,
  maxHeight: 220,
  overflow: 'auto',
} as const;

export function PermissionDiffView({ review }: { review: PermissionReview }) {
  if (review.kind === 'cannot-diff') {
    return (
      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
        One of the two versions declares no permission registry, so the diff cannot be shown. That is not “no change”: the
        digests differ.
      </span>
    );
  }
  const { diff, unitemised } = review;
  const lines: string[] = [
    ...diff.addedKeys.map((k) => `+ permission ${k}${diff.reservedAddedKeys.includes(k) ? ` (${RESERVED_KEY_MARK})` : ''}`),
    ...diff.removedKeys.map((k) => `− permission ${k}`),
    ...diff.changedKeys.map((k) => `~ permission ${k} (description)`),
    ...diff.reservationChanges.map((c) => `! ${reservationNote(c)}`),
    ...diff.roleChanges.flatMap((r) => {
      const held = roleHolderNote(r);
      return [
        `role ${r.key}: ${r.isNew ? 'new' : r.isGone ? 'removed' : ''} ${r.added.map((k) => `+${k}`).concat(r.removed.map((k) => `−${k}`)).join(' ')}`.trim(),
        ...(held ? [`  ${held}`] : []),
      ];
    }),
    ...diff.grantChanges.flatMap((g) => [
      `entity grant ${g.entityType}: ${g.isNew ? 'new' : g.isGone ? 'removed' : ''} ${g.added.map((k) => `+${k}`).concat(g.removed.map((k) => `−${k}`)).join(' ')}`.trim(),
      ...grantShapeHolderNotes(g).map((n) => `  ${n}`),
    ]),
    ...diff.delegationChanges.map((c) => `! ${delegationNote(c)}`),
    ...diff.offerChanges.map((c) => `! ${offerNote(c)}`),
    // #2993 part 4: the declared scope types, one line per type that moved.
    ...diff.scopeTypeChanges.map((t) => `${t.isGone ? '−' : t.isNew ? '+' : '~'} ${scopeTypeNote(t)}`),
    ...diff.connectorChanges.map((c) => `! ${connectorNote(c)}`),
    ...diff.issuerScopeChanges.map((c) => `! ${issuerScopeNote(c)}`),
    ...unitemised.map((f) => `~ ${f} (not itemised)`),
  ];
  return (
    <div style={diffBox}>
      <span style={{ color: 'var(--text-secondary)' }}>Permission diff</span>
      {lines.length === 0 ? (
        <span style={{ color: 'var(--text-tertiary)' }}>The registries list the same permissions, roles and grants.</span>
      ) : (
        lines.map((l) => (
          <code key={l} style={{ whiteSpace: 'pre-wrap' }}>
            {l}
          </code>
        ))
      )}
    </div>
  );
}

type AdmitState = {
  versionId: string;
  version: string;
  mode: 'admit' | 'vouch';
  review: { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; value: InstallReview };
};

/**
 * One version's install review (D-84): what an install is asked to accept, as the control plane
 * computed it from the version's stored rows. Every string is the pusher's, so each goes through
 * `reviewLine`, and the SQL through `reviewSql`.
 */
export function InstallReviewView({ review }: { review: InstallReview }) {
  const section = (title: string, body: ReactNode) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ fontWeight: 600 }}>{title}</div>
      {body}
    </div>
  );
  const quiet = (text: string) => <span style={{ color: 'var(--text-tertiary)' }}>{text}</span>;
  const tags = (items: readonly string[]) => (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
      {items.map((i) => (
        <Tag key={i} mono>
          {reviewLine(i)}
        </Tag>
      ))}
    </span>
  );
  const { permissions } = review;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
      {review.unreadable.length > 0 && (
        <div style={{ color: 'var(--status-danger-fg)' }}>
          These declarations are present and do not parse, so this review cannot show them: {review.unreadable.map(reviewLine).join(', ')}.
        </div>
      )}
      {section(
        'Permissions',
        permissions === null ? (
          quiet('No permission registry recorded for this version.')
        ) : (
          <>
            {permissions.permissions.map((p) => (
              <div key={p.key}>
                <Tag mono>{reviewLine(p.key)}</Tag> {reviewLine(p.description)}
                {p.holder === 'system' && <> ({RESERVED_KEY_MARK})</>}
              </div>
            ))}
            {permissions.roles.map((r) => (
              <div key={r.key}>
                role <Tag mono>{reviewLine(r.key)}</Tag>
                {r.holder === 'system' && ' (held by the system)'}: {tags(r.permissions)}
              </div>
            ))}
          </>
        ),
      )}
      {section(
        'Granted to the installing admin',
        review.ownerGrants === null ? quiet('Nothing beyond the owner role.') : tags(review.ownerGrants),
      )}
      {section(
        'Migrations',
        review.migrations === null
          ? quiet('Not available for this version.')
          : review.migrations.length === 0
            ? quiet('None.')
            : review.migrations.map((m) => (
                <div key={`${m.moduleId}:${m.version}`}>
                  <Tag mono>{reviewLine(`${m.moduleId}@${m.version}`)}</Tag>
                  <DeclarationLines entry={m} />
                  {m.sql === null ? (
                    quiet('SQL withheld.')
                  ) : (
                    <pre style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', fontSize: 12 }}>{reviewSql(m.sql)}</pre>
                  )}
                </div>
              )),
      )}
      {section(
        'Other apps it names',
        !review.apps.declared && review.apps.named.length === 0
          ? quiet('Declares none.')
          : review.apps.named.length === 0
            ? quiet('None.')
            : review.apps.named.map((a) => (
                <div key={a.app}>
                  <Tag mono>{reviewLine(a.app)}</Tag> by {a.via.join(' and ')}
                </div>
              )),
      )}
      {section(
        'Contracts',
        review.contracts === null ? (
          quiet('Declares none.')
        ) : (
          <>
            {review.contracts.plugin && <div>A plugin: every contract it uses binds to one host install.</div>}
            {(
              [
                ['Uses', review.contracts.uses],
                ['Offers', review.contracts.offers],
                ['Defines', review.contracts.contracts],
              ] as const
            ).map(([label, declared]) =>
              declared && Object.keys(declared).length > 0 ? (
                <div key={label}>
                  {label}:{' '}
                  {Object.entries(declared).map(([name, members]) => (
                    <div key={name} style={{ marginLeft: 12 }}>
                      <Tag mono>{reviewLine(name)}</Tag>{' '}
                      {tags([...Object.keys(members.operations ?? {}), ...Object.keys(members.events ?? {})].sort())}
                    </div>
                  ))}
                </div>
              ) : null,
            )}
          </>
        ),
      )}
      {section(
        'Reaches outside the platform',
        <>
          <div>
            Outbound hosts:{' '}
            {review.outbound === null ? quiet('not recorded for this version') : review.outbound.length === 0 ? quiet('none') : tags(review.outbound)}
          </div>
          <div>
            Public read: {review.publicRead === null ? quiet('none') : `up to ${review.publicRead.maxBytes} bytes per answer`}
          </div>
          <div>
            Connectors:{' '}
            {review.connectors === null
              ? quiet('none')
              : review.connectors.map((c) => (
                  <div key={c.provider} style={{ marginLeft: 12 }}>
                    <Tag mono>{reviewLine(c.provider)}</Tag> {reviewLine(c.label)}
                    {c.grants.length > 0 && <> — grants {tags(c.grants)}</>}
                    {typedHostFieldOf(c) && (
                      <div style={{ marginLeft: 12 }}>
                        <Badge status="warning">any address</Badge> This connector {REACHES_TYPED_HOST_NOTE}: no host above names it.
                      </div>
                    )}
                    {credentialsTheAppSees(c).map((f) => (
                      <div key={f.key} style={{ marginLeft: 12 }}>
                        This app sees this credential: {reviewLine(f.label)}
                      </div>
                    ))}
                  </div>
                ))}
          </div>
        </>,
      )}
      <div style={{ color: 'var(--text-tertiary)' }}>
        Review digest <Tag mono>{review.review.digest.slice(0, 12)}</Tag>
      </div>
    </div>
  );
}

/**
 * What one migration declares it moves and discards (#2322). Every string is the pusher's:
 * React text with every control, format and bidi character made visible, and a long or
 * many-line reason cut behind a `<details>`. An id, table or column goes through `reviewLine`, which shows a
 * newline too (the line sits in a pre-wrap block), and the SQL through `reviewSql`.
 */
function DeclarationLines({ entry }: { entry: MigrationEntry }) {
  if (entry.declarationsLeftOut) {
    return <div style={{ color: 'var(--text-tertiary)' }}>Declares moves or discards left out by the read's bounds.</div>;
  }
  return (
    <>
      {Object.entries(entry.discards ?? {}).map(([target, why]) => {
        const reason = clipReviewText(why);
        return (
          <div key={`d${target}`} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            discards <Tag mono>{reviewLine(target)}</Tag> —{' '}
            {reason.clipped ? (
              <details style={{ display: 'inline' }}>
                <summary style={{ display: 'inline', cursor: 'pointer' }}>{reason.shown}… show all</summary>
                {reason.full}
              </details>
            ) : (
              reason.full
            )}
          </div>
        );
      })}
      {Object.entries(entry.moves ?? {}).map(([from, to]) => (
        <div key={`m${from}`}>
          moves <Tag mono>{reviewLine(from)}</Tag> → <Tag mono>{reviewLine(to)}</Tag> (verified when it runs)
        </div>
      ))}
    </>
  );
}

/** The classes come first: they are the part no SQL shows, and the part that cannot be taken back. */
export function MigrationDiffView({ review }: { review: MigrationReview }) {
  const classes = review.classes.map((n) => (
    <span key={n.text}>
      {n.kind !== 'note' && <Tag>{n.kind === 'added' ? 'class added' : 'class removed'}</Tag>} {n.text}
    </span>
  ));
  if (review.kind === 'unavailable') {
    return (
      <div style={diffBox}>
        {classes}
        <span style={{ color: 'var(--text-secondary)' }}>
          The migration SQL is not available for this version, so it cannot be shown. That is not “no migrations”: the
          digests differ.
        </span>
      </div>
    );
  }
  const { diff, scopeTypes } = review;
  const entries = [
    ...diff.changed.map((m) => ({ ...m, tag: m.edited === 'declarations' ? 'redeclared' : 'edited' })),
    ...diff.added.map((m) => ({ ...m, tag: 'new' })),
  ];
  const discards = discardTally(diff);
  // #3649 (K-64): the scope types whose scopes run a migration, as `substrat promote` names them.
  const typesOf = (moduleId: string) => {
    const running = scopeTypesRunning(scopeTypes, moduleId);
    return running === undefined ? null : `scope type${running.length === 1 ? '' : 's'}: ${running.join(', ') || 'none'}`;
  };
  return (
    <div style={diffBox}>
      <span style={{ color: 'var(--text-secondary)' }}>
        Migrations{diff.baseline === 'version' ? '' : ' (every one — nothing to compare against)'}
      </span>
      {classes}
      {entries.length === 0 && (
        <span style={{ color: 'var(--text-tertiary)' }}>No migration is new or edited.</span>
      )}
      {discards.count > 0 ? (
        <span>
          <Tag>discards data</Tag> This promote deliberately discards data in {discards.atLeast ? 'at least ' : ''}
          {discards.count} place{discards.count === 1 ? '' : 's'}. Each reason is the migration author’s own.
        </span>
      ) : (
        discards.atLeast && (
          <span style={{ color: 'var(--text-tertiary)' }}>
            This list is cut, so it cannot show whether a migration left out of it discards data.
          </span>
        )
      )}
      {entries.map((m) => (
        <div key={`${m.tag}:${m.moduleId}:${m.version}`}>
          <Tag mono>{reviewLine(`${m.moduleId}@${m.version}`)}</Tag>{' '}
          {typesOf(m.moduleId) && <Tag>{typesOf(m.moduleId)}</Tag>}{' '}
          {m.tag === 'edited'
            ? 'edited after shipping — scopes that ran it will not run the new SQL'
            : m.tag === 'redeclared'
              ? 'declarations edited after shipping — scopes that ran it are unaffected; the rest are held to these'
              : 'new'}
          <DeclarationLines entry={m} />
          {m.sql === null ? (
            <div style={{ color: 'var(--text-tertiary)' }}>SQL left out: over the read's size bound.</div>
          ) : (
            <pre style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', fontSize: 12 }}>{reviewSql(m.sql)}</pre>
          )}
        </div>
      ))}
      {diff.truncated && (
        <span style={{ color: 'var(--text-tertiary)' }}>
          Showing part of {diff.total} changed migrations; the rest are left out by the read's bounds.
        </span>
      )}
    </div>
  );
}

/**
 * The versions half of the detail while its first walk is out (#3244): the prod channel's
 * pill and a few table rows, laid out like what replaces them so nothing jumps.
 */
function VersionsSkeleton() {
  return (
    <SkeletonRegion label="Loading versions…">
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          border: '1px solid var(--border-default)',
          borderRadius: 8,
          padding: '8px 12px',
          marginBottom: 16,
        }}
      >
        <Skeleton w={32} h={10} />
        <Skeleton w={72} h={18} r={4} />
        <Skeleton w={64} h={24} />
      </div>
      <div style={{ border: '1px solid var(--border-default)', borderRadius: 8 }}>
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 24,
              padding: '0 12px',
              height: 40,
              borderTop: i === 0 ? undefined : '1px solid var(--border-default)',
            }}
          >
            <Skeleton w={i === 0 ? 56 : 120} h={i === 0 ? 10 : 12} />
            <Skeleton w={i === 0 ? 48 : 110} h={i === 0 ? 10 : 12} />
            <Skeleton w={i === 0 ? 64 : 72} h={i === 0 ? 10 : 18} r={i === 0 ? 6 : 4} />
            <Skeleton w="22%" h={i === 0 ? 10 : 12} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}
