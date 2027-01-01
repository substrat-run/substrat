import { BUILD_PAGE } from '@substrat-run/contracts';
import { sortApps } from './lib/name-order';
import { releasedWords } from './lib/kept-addresses';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SupportWidget } from '@substrat-run/ui';
import { Button, Toast, Dialog, Input, RequestError, mapOk, requestFailed, requestLoading, requestOk, settleFailure, valueOr, type RequestState } from '@substrat-run/ui/wa';
import { api, signIn, signOut, teamApi, isApiError, needsOnboarding, readSwitchAccount, showsSignedOut, signedOutSignIn, signOutToSwitchAccount, type AppRow, type PeopleMasterChoices, type ContractChoices, type InstallReview, type CatalogEntry, type Deployment, type GitReposResult, type Me, type MeResult, type Member, type InviteRole } from './lib/api';
import { DEV_MOCK, MOCK_APPS, MOCK_CATALOG, MOCK_GIT_REPOS, MOCK_INSTALL_REVIEW, MOCK_ME, MOCK_MEMBERS } from './lib/mock';
import { act, answered, goLive, reads, refreshLive, requestOf, useLive } from './lib/live';
import { mockPromote, mockRemove, mockTeam } from './lib/mock-live';
import { removalRefusalDetail } from './lib/bound-scopes';
import { promotedToast, promoteFailureToast, promoteReviewOf, promoteWithCheckpoint, type Acks, type Checkpoint, type HeldInstalls, type SkippedSafetyCopy } from './lib/promote-review';
import { navigate as go, appPagePath, obsPath, setTeamSlug, teamPath } from './lib/router';
import { verticalMeta } from './lib/demo';
import { DashShell, type Crumb, type NavKey } from './components/DashShell';
import { canManageFindings } from './lib/findings';
import { rememberApp, rememberedApp } from './lib/last-app';
import { sectionLabel, sectionOf, sectionQuery } from './lib/obs-sections';
import { CommandPalette, type AskFn } from './components/CommandPalette';
import { mockAsk } from './lib/ask';
import { mergePaletteModels, type PaletteContext, type PaletteGo } from './lib/palette';
import { openRecordInUrl, openRequestInUrl } from './lib/request-url';
import { MOCK_TIMELINE_TARGETS } from './lib/mock-timeline';
import { StudioApprovals } from './components/StudioApprovals';
import { NotificationsPopover } from './components/NotificationsPopover';
import { PromoteDialog } from './components/PromoteDialog';
import { failureDetail } from './components/RequestIdNote';
import { SignIn, SignedOut, Interstitial, InviteBlocked } from './views/SignIn';
import { Onboarding } from './views/Onboarding';
import { Apps } from './views/Apps';
import { Overview } from './views/Overview';
import { AddFromCode, VerticalDetail, VerticalDetailSkeleton } from './views/Verticals';
import { installsOf, ownedVerticalOf } from './lib/app-objects';
import { CreateApp, type CreateAppInput } from './views/CreateApp';
import { InstallChoiceDialog, installChoiceOwed, type InstallChoice } from './components/InstallChoiceDialog';
import { AppDetail } from './views/AppDetail';
import { Team } from './views/Team';
import { Domains } from './views/Domains';
import { Integrations } from './views/Integrations';
import { Billing } from './views/Billing';
import { Observability } from './views/Observability';
import { AuditLog } from './views/Audit';
import { Settings } from './views/Settings';
import { BuildPage } from './views/BuildPage';
import { PreviewRequest } from './views/PreviewRequest';
import { SupportTrace } from './views/SupportTrace';

/** The path route, parsed. `section` maps to the sidebar; `app`/`tab`/`vertical` drive detail. */
interface Route {
  section: NavKey | 'verticals' | 'new' | 'preview-request' | 'build' | 'support-trace';
  /**
   * For `preview-request`, the pull request a "No preview yet" comment links to. `team` is
   * the team's id: the link is written by the repo's link DO, which knows the team's id and
   * not its URL slug, so it rides the query string.
   */
  request?: { team?: string; repo: string; pr: number; slug?: string };
  /** For `build`, the platform build a check run links to; `team` is the tenant's id, as above. */
  build?: { team?: string; id: string };
  /**
   * For `support-trace` (D-92 Q3), the support grant another team gave one of this team's apps:
   * the link that team's admin sends names that team's id and the grant's, and may name the trace.
   */
  support?: { grantor: string; grant: string; trace?: string; at?: string };
  /** For `apps`, the scope id in the path. For `audit` and `observability`, the OPTIONAL
   *  app filter the query string carries — the page is team-level, so the app narrows it,
   *  not addresses it. */
  app?: string;
  tab?: string;
  /**
   * For `apps`, the environment the page shows (D-83, #3648), from `?env=`. Absent is
   * production, which is every link written before environments had a place here.
   */
  env?: string;
  vertical?: string;
  /** For `observability`, which sub-view is open (`logs`, `events`, …) — a filter on a
   *  team page, so it rides the query string beside the app. */
  view?: string;
  /** For `observability`, the event type the Events sub-view opens grouped on — the flow
   *  map's deep link, carried as a param for the same reason. */
  type?: string;
  /** For `observability`, the time cursor's window as ISO instants (#1447 step 3c). It
   *  rides the URL for the reason `app` and `view` do, and this is the sharpest case of
   *  it: a shared link should open on the minute that was worth sharing, not on whatever
   *  the trailing hours happen to hold by the time somebody follows it. */
  from?: string;
  to?: string;
  /** For `audit`, the entry id a deep link opens (#1825). */
  entry?: string;
  /** The team slug the URL is scoped to (its first segment); absent on legacy slug-less paths. */
  team?: string;
}

/**
 * Every first path segment that names a page. `verticals` is no longer in the menu — the
 * Verticals page merged into Apps (D-83 step 1, #3530) — but every link that named it still
 * resolves, so it stays a section here and is drawn as the app.
 */
const SECTIONS: Route['section'][] = ['overview', 'apps', 'verticals', 'observability', 'audit', 'domains', 'team', 'integrations', 'billing', 'settings'];

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parsePath(): Route {
  let parts = window.location.pathname.split('/').filter(Boolean);
  // The first segment is the team slug (`/acme-x1y2z3/apps`) unless it's a section
  // (a legacy slug-less path) or a reserved word. Real slugs always carry a ULID
  // tail (worker's `teamSlug()`), so they can never shadow a section name. A retired
  // section name stays reserved here for as long as its alias below exists: a slug-less
  // `/analytics` would otherwise be read as a team called "analytics" and land on the
  // overview, and the alias would be unreachable.
  let team: string | undefined;
  if (parts[0] && !SECTIONS.includes(parts[0] as Route['section']) && !['invite', 'deployments', 'analytics', 'api', 'preview-request', BUILD_PAGE, 'support-trace'].includes(parts[0])) {
    team = parts[0];
    parts = parts.slice(1);
  }
  if (parts[0] === 'apps' && parts[1] === 'new') return { section: 'new', team };
  if (parts[0] === 'support-trace') {
    const q = new URLSearchParams(window.location.search);
    const grantor = q.get('grantor') ?? '';
    const grant = q.get('grant') ?? '';
    if (grantor && grant) return { section: 'support-trace', team, support: { grantor, grant, trace: q.get('trace') ?? undefined, at: q.get('at') ?? undefined } };
    return { section: 'overview', team };
  }
  if (parts[0] === 'preview-request') {
    const q = new URLSearchParams(window.location.search);
    const pr = Number(q.get('pr'));
    const repo = q.get('repo') ?? '';
    if (repo && Number.isInteger(pr) && pr > 0) return { section: 'preview-request', team, request: { team: q.get('team') ?? undefined, repo, pr, ...(q.get('slug') ? { slug: q.get('slug')! } : {}) } };
    return { section: 'verticals', team };
  }
  // One platform build: where its check runs on GitHub link (`buildPagePath`). `team` is the tenant it is for.
  if (parts[0] === BUILD_PAGE) {
    const q = new URLSearchParams(window.location.search);
    const id = q.get('id');
    return id ? { section: 'build', team, build: { team: q.get('team') ?? undefined, id } } : { section: 'apps', team };
  }
  // The tab may carry a sub-section (settings/environment); AppDetail parses it.
  // D-83 (#3648): the environment rides the query string, a filter on the app's page; no
  // `env`, or `env=prod`, is production.
  if (parts[0] === 'apps' && parts[1]) {
    const env = new URLSearchParams(window.location.search).get('env');
    return { section: 'apps', app: parts[1], tab: parts.slice(2).join('/') || 'overview', team, ...(env && env !== 'prod' ? { env } : {}) };
  }
  // A vertical's slug (acme-co/helpdesk) carries a slash. In-app links URI-encode it into one
  // segment, but a deep link or refresh is redirected by the asset layer with `%2F` decoded to
  // `/`, so the slug can arrive split across two parts: the rest of the path is the slug.
  // A malformed escape (`%E0`) is kept as typed: it matches no vertical, so the page says
  // not found instead of the whole app failing to start.
  if (parts[0] === 'verticals' && parts[1]) return { section: 'verticals', vertical: parts.slice(1).map(decodeSegment).join('/'), team };
  // The audit page is team-level; an app narrows it, so the scope rides as a query
  // param rather than a path segment — `/audit` and `/audit?app=x` are one page.
  // `entry` opens one entry in place — the Overview's Recent activity rows link to it.
  if (parts[0] === 'audit') {
    const q = new URLSearchParams(window.location.search);
    return { section: 'audit', team, app: q.get('app') ?? undefined, entry: q.get('entry') ?? undefined };
  }
  // Observability is team-level for the same reason, and carries three more filters:
  // which sub-view is open, the event type the Events explorer opens grouped on, and the
  // time cursor's window. Each is a filter on one page rather than an address of its own,
  // so each rides the query string.
  // `/analytics` is the same page — the "Preview" screen it replaced (#1447).
  if (parts[0] === 'observability' || parts[0] === 'analytics') {
    const q = new URLSearchParams(window.location.search);
    return {
      section: 'observability',
      team,
      app: q.get('app') ?? undefined,
      view: q.get('view') ?? undefined,
      type: q.get('type') ?? undefined,
      from: q.get('from') ?? undefined,
      to: q.get('to') ?? undefined,
    };
  }
  // Legacy alias: the page was called "Deployments" before the apps/verticals split. Both
  // land on the one Apps list now (#3530).
  if (parts[0] === 'deployments') return { section: 'verticals', team };
  const section = (SECTIONS.includes(parts[0] as Route['section']) ? parts[0] : 'overview') as Route['section'];
  return { section, team };
}

/** Fallback org label from the signed-in email domain (acme.com → "Acme"). */
function orgFrom(email?: string | null): string {
  const domain = email?.split('@')[1]?.split('.')[0];
  return domain ? domain.charAt(0).toUpperCase() + domain.slice(1) : 'Workspace';
}

const NO_MEMBERS: Member[] = [];
const NO_CATALOG: CatalogEntry[] = [];
const NO_DEPLOYMENTS: Deployment[] = [];

/**
 * Settle one list's request from a read (#3244): its answer, or — when nothing is shown yet —
 * its error. A failed refresh over a shown answer keeps the answer. Never rejects.
 */
function settleInto<T>(set: (fn: RequestState<T> | ((prev: RequestState<T>) => RequestState<T>)) => void, read: Promise<T>, live: () => boolean): Promise<void> {
  return read.then(
    (value) => {
      if (live()) set(requestOk(value));
    },
    (error) => {
      if (live()) set(settleFailure<T>(error));
    },
  );
}

/** The roster's first page; its cursor is the paged list's own state. */
function readMembers(team: ReturnType<typeof teamApi>, setCursor: (c: string | null) => void): Promise<Member[]> {
  return team.listMembers({}).then((page) => {
    setCursor(page.nextCursor);
    return page.entries;
  });
}

type Notice = { status: 'success' | 'warning' | 'danger'; title: string; detail?: string };

export function App() {
  const [me, setMe] = useState<MeResult | null | undefined>(undefined);
  const [newTeamOpen, setNewTeamOpen] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [appRows, setApps] = useState<AppRow[]>([]);
  const apps = useMemo(() => sortApps(appRows), [appRows]);
  // True until the FIRST listApps() lands. `apps` starting as [] is indistinguishable
  // from "no apps yet", and rendering on that guess flashed the "Create your first
  // app" onboarding at everyone (and a 404 at app deep-links) on every load. In the
  // dev preview `?loading=1` pins it, so the skeleton is previewable like `?onboarding=1`.
  const [appsLoading, setAppsLoading] = useState(
    () => !DEV_MOCK || new URLSearchParams(window.location.search).get('loading') === '1',
  );
  // Keyset cursors for the paged lists (#458-shape): non-null ⇒ older entries exist
  // ("Load more"); null ⇒ the loaded window is the whole list.
  // A failed FIRST read of the apps (#3244). Without it a rejected listApps() left the
  // skeleton up forever; with only `appsLoading` cleared it would flash the onboarding.
  const [appsError, setAppsError] = useState<{ error: unknown } | null>(null);
  const [appsCursor, setAppsCursor] = useState<string | null>(null);
  const [appsLoadingMore, setAppsLoadingMore] = useState(false);
  // #3244: each team list is a request, not an array defaulting to [] — `[]` before the
  // first answer read as "no members", "nothing pushed yet" and "nothing published", and a
  // failed read was swallowed into the same empty page. Each settles on its own.
  const [membersReq, setMembersReq] = useState<RequestState<Member[]>>(requestLoading);
  const members = useMemo(() => valueOr(membersReq, NO_MEMBERS), [membersReq]);
  // #977: the admin log names a member by principal; the page names them by email.
  const personName = useCallback(
    (principal: string) => members.find((m) => m.principal === principal)?.email || null,
    [members],
  );
  const [membersCursor, setMembersCursor] = useState<string | null>(null);
  const [membersLoadingMore, setMembersLoadingMore] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [route, setRoute] = useState<Route>(parsePath);
  const [palette, setPalette] = useState(false);
  // #1921: each app's declared lifecycles and entities, read the first time the overlay
  // opens and kept for the session — what lets it offer process maps and open a pasted id
  // as a record. Absent until read; an app whose model cannot be read offers neither.
  const [paletteModels, setPaletteModels] = useState<PaletteContext['models']>({});
  const [notifs, setNotifs] = useState(false);
  const [unread, setUnread] = useState(DEV_MOCK);
  const [toast, setPassingToast] = useState<Notice>();
  // A warning says what a person has to do, so each stays until they close it, whatever is said after it.
  const [warnings, setWarnings] = useState<Notice[]>([]);
  const setToast = useCallback((notice: Notice) => {
    if (notice.status === 'warning') setWarnings((open) => [...open, notice]);
    else setPassingToast(notice);
  }, []);
  // Set when a signed-in user follows an invite meant for a different email — shown
  // instead of dropping them into onboarding ("create a team").
  const [inviteBlock, setInviteBlock] = useState<{ token: string; teamName?: string; invitedEmail?: string; signedInAs?: string; refusal?: string } | null>(null);

  // Path routing (History API): Back/Forward and our own `navigate()` both fire
  // `popstate`, so re-parse the location from there.
  useEffect(() => {
    const onPop = () => setRoute(parsePath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!palette) return;
    let live = true;
    // Bounded: a team with many apps reads the first dozen; the rest still jump by name.
    const missing = apps.filter((a) => a.status === 'active' && !(a.app_scope_id in paletteModels)).slice(0, 12);
    if (missing.length === 0) return;
    if (DEV_MOCK) {
      const account = Object.values(MOCK_TIMELINE_TARGETS)[0]!;
      setPaletteModels((m) => ({
        ...m,
        ...Object.fromEntries(missing.map((a) => [a.app_scope_id, { lifecycles: [account.entityType], entities: [account.entityType] }])),
      }));
      return;
    }
    const team = me && !needsOnboarding(me) ? me.currentTeamId : null;
    if (!team) return;
    void Promise.allSettled(missing.map((a) => api.appModel(team, a.app_scope_id).then((v) => v.running.model))).then((answers) => {
      if (!live) return;
      setPaletteModels((m) => mergePaletteModels(m, missing.map((a) => a.app_scope_id), answers));
    });
    return () => {
      live = false;
    };
  }, [palette, apps, me]);

  // ⌘K opens the palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The team the TAB is on (#2170): the app list and the lifecycle writes name it in their
  // own URL, so a second tab on another team cannot decide which team this tab lists,
  // installs into or deletes from.
  const currentTeamId = me && !needsOnboarding(me) ? me.currentTeamId : null;
  // The team's own apps. `goLive` runs before `me` is set, so there is a team to ask from here on.
  const deploymentsLive = useLive(currentTeamId ? reads.listDeployments({}) : undefined);
  // The catalog follows what is pushed to it (#4454): a vertical published elsewhere shows within half a minute.
  const catalogLive = useLive(currentTeamId ? reads.listCatalog() : undefined);
  // The apps and the members are live reads too (#4454): each is asked again every half minute while the tab is
  // visible, and when it is looked at again. The first page of each is what the lists below walk from; the
  // pages "Load more" appended go when a fresh first page comes in, as they did when a write reloaded it.
  const appsAnswered = useRef(false);
  const appsLive = useLive(currentTeamId && !DEV_MOCK ? reads.listApps({}) : undefined);
  const membersLive = useLive(currentTeamId && !DEV_MOCK ? reads.listMembers({}) : undefined);
  // Only an answer that has not been applied yet: a flip to `refreshing` hands back the held one, which a
  // write's direct read may already have passed.
  const appliedApps = useRef<unknown>(undefined);
  const appliedMembers = useRef<unknown>(undefined);
  useEffect(() => {
    if (appsLive.status === 'ready') {
      if (appliedApps.current === appsLive.data) return;
      appliedApps.current = appsLive.data;
      setApps(appsLive.data.entries);
      setAppsCursor(appsLive.data.nextCursor);
      setAppsError(null);
      setAppsLoading(false);
      appsAnswered.current = true;
    } else if ((appsLive.status === 'refused' || appsLive.status === 'failed') && !appsAnswered.current) {
      // A refresh that failed leaves the list there was; only a first read with no answer is an error.
      setAppsError({ error: appsLive.error });
      setAppsLoading(false);
    }
  }, [appsLive]);
  useEffect(() => {
    if (membersLive.status === 'ready') {
      if (appliedMembers.current === membersLive.data) return;
      appliedMembers.current = membersLive.data;
      setMembersReq(requestOk(membersLive.data.entries));
      setMembersCursor(membersLive.data.nextCursor);
    } else if (membersLive.status === 'refused' || membersLive.status === 'failed') {
      // Keeps the roster shown when there was one (#3244).
      setMembersReq(settleFailure<Member[]>(membersLive.error));
    }
  }, [membersLive]);
  const catalogReq = useMemo<RequestState<CatalogEntry[]>>(() => requestOf(catalogLive), [catalogLive]);
  const catalog = useMemo(() => valueOr(catalogReq, NO_CATALOG), [catalogReq]);
  const deploymentsReq = useMemo<RequestState<Deployment[]>>(() => requestOf(deploymentsLive), [deploymentsLive]);
  const deployments = useMemo(() => valueOr(deploymentsReq, NO_DEPLOYMENTS), [deploymentsReq]);
  const teamClient = useCallback(() => {
    if (!currentTeamId) throw new Error('no current team');
    return teamApi(currentTeamId);
  }, [currentTeamId]);

  // The install form's model picker (#1054): the same priced catalog the Environment tab reads.
  const loadModelCatalog = useCallback(
    () => (DEV_MOCK || !currentTeamId ? Promise.resolve([]) : teamApi(currentTeamId).modelCatalog()),
    [currentTeamId],
  );

  // K-63: where an install of a vertical would take its people from, for the form and the resume.
  const loadPeopleChoices = useCallback(
    (verticalSlug: string): Promise<PeopleMasterChoices> =>
      DEV_MOCK || !currentTeamId ? Promise.resolve({ master: null, candidates: [] }) : teamApi(currentTeamId).peopleMasterChoices({ verticalSlug }),
    [currentTeamId],
  );

  // App-contracts guard 2: what an install of a vertical would bind its contract uses to, for the form.
  const loadContractChoices = useCallback(
    (verticalSlug: string): Promise<ContractChoices> =>
      DEV_MOCK || !currentTeamId
        ? Promise.resolve({ plugin: false, hosts: [], uses: [], refusal: null, hostUses: [] })
        : teamApi(currentTeamId).contractChoices({ verticalSlug }),
    [currentTeamId],
  );

  // D-84 (#3614): what an install of somebody else's app asks of the team, for the Configure step.
  const loadInstallReview = useCallback(
    (verticalSlug: string): Promise<InstallReview | null> =>
      DEV_MOCK || !currentTeamId ? Promise.resolve(DEV_MOCK ? MOCK_INSTALL_REVIEW : null) : teamApi(currentTeamId).installReview({ verticalSlug }).then((r) => r.review),
    [currentTeamId],
  );

  // ⌘K Ask (#2283): offered only where this deployment writes AI text, asked once per team.
  const [aiOffered, setAiOffered] = useState(false);
  useEffect(() => {
    if (DEV_MOCK) {
      setAiOffered(true);
      return;
    }
    if (!currentTeamId) return;
    let live = true;
    teamApi(currentTeamId)
      .explanationsStatus({})
      .then((v) => live && setAiOffered(v.available))
      .catch(() => live && setAiOffered(false));
    return () => {
      live = false;
    };
  }, [currentTeamId]);
  const ask = useMemo<AskFn | null>(() => {
    if (!aiOffered) return null;
    if (DEV_MOCK) return mockAsk();
    return currentTeamId ? (input) => teamApi(currentTeamId).ask(input) : null;
  }, [aiOffered, currentTeamId]);

  // Refresh = back to the FIRST page (the newest window); "Load more" appends below.
  const reloadApps = useCallback(async (afterWrite = true) => {
    if (DEV_MOCK || !currentTeamId) return;
    const page = await teamApi(currentTeamId).listApps({});
    setApps(page.entries);
    setAppsCursor(page.nextCursor);
    setAppsError(null);
    appsAnswered.current = true;
    // A live read asked before the write that brought us here may still be on its way, holding what the
    // write changed: the store drops it and asks again. The install poll is not a write.
    if (afterWrite) refreshLive();
  }, [currentTeamId]);

  const appsMoreRef = useRef(false);
  const loadMoreApps = useCallback(async () => {
    if (DEV_MOCK || appsMoreRef.current || !appsCursor || !currentTeamId) return;
    appsMoreRef.current = true;
    setAppsLoadingMore(true);
    try {
      const page = await teamApi(currentTeamId).listApps({ cursor: appsCursor });
      // Dedupe against a refresh that raced this append (the provisioning poll).
      setApps((prev) => [...prev, ...page.entries.filter((e) => !prev.some((p) => p.id === e.id))]);
      setAppsCursor(page.nextCursor);
    } finally {
      appsMoreRef.current = false;
      setAppsLoadingMore(false);
    }
  }, [appsCursor, currentTeamId]);

  /** The install's durable step record (#424), for the cards' live progress list. */
  const loadInstallSteps = useCallback(
    (scopeId: string) => (DEV_MOCK || !currentTeamId ? Promise.resolve([]) : teamApi(currentTeamId).getAppInstallSteps({ scopeId })),
    [currentTeamId],
  );

  // Git-import state is fetched lazily by the Create-App view (it hits GitHub), so it
  // isn't loaded on every dashboard open. Mock-aware so the dev preview renders it.
  const loadGitRepos = useCallback(
    async (account?: string): Promise<GitReposResult> => (DEV_MOCK ? MOCK_GIT_REPOS : teamClient().listGithubRepos({ account })),
    [teamClient],
  );

  // Session check → on sign-in, load apps + members + catalog + deployments. First,
  // handle an invite acceptance (a `/invite/<token>` link, or one stashed across the
  // login round-trip). Dev-preview short-circuits to the demo tenant, no OIDC.
  useEffect(() => {
    if (DEV_MOCK) {
      // `?onboarding=1` previews the teamless first-run screen without a backend.
      if (new URLSearchParams(window.location.search).get('onboarding') === '1') {
        setMe({ needsOnboarding: true, email: MOCK_ME.email, name: MOCK_ME.name });
        return;
      }
      // `?loading=1` pins every list in flight, so each view's skeleton is previewable.
      const pinned = new URLSearchParams(window.location.search).get('loading') === '1';
      goLive(pinned ? { listDeployments: () => new Promise(() => {}), listCatalog: () => new Promise(() => {}), fleetHealth: () => new Promise(() => {}), appMetrics: () => new Promise(() => {}) } : mockTeam);
      setMe(MOCK_ME);
      if (pinned) return;
      setApps(MOCK_APPS);
      setMembersReq(requestOk(MOCK_MEMBERS));
      return;
    }
    let live = true;
    void (async () => {
      // 1. Invite acceptance. The invite is carried THROUGH auth by the OIDC layer's
      //    `returnTo` (the callback returns here to `/invite/<token>`), so there is no
      //    localStorage stash and the accept always runs with a session in hand.
      const token = window.location.pathname.match(/^\/invite\/([^/]+)$/)?.[1] ?? null;
      if (token) {
        const who = await api.me();
        const preview = await api.previewInvite(token).catch(() => null);
        if (!who) {
          // Prefill the invited email at the issuer. Its sign-in screen offers GitHub
          // for new and returning accounts, then comes back to this link to accept.
          signIn({ returnTo: `/invite/${token}`, loginHint: preview?.email });
          return;
        }
        // Signed in: this invite belongs to a specific email, so verify it is THIS
        // account before doing anything. An existing member (e.g. the team owner) would
        // otherwise be silently switched in by the server's "already a member" shortcut
        // when they open an invite meant for someone else — never learning it wasn't
        // theirs. If it doesn't match, block and offer to sign out into the invited email.
        const myEmail = (who as { email?: string | null }).email?.trim().toLowerCase();
        const invitedEmail = preview?.email?.trim().toLowerCase();
        if (preview && invitedEmail && invitedEmail !== myEmail) {
          if (!live) return;
          window.history.replaceState(null, '', '/');
          setInviteBlock({ token, teamName: preview.teamName, invitedEmail: preview.email, signedInAs: (who as { email?: string | null }).email ?? undefined });
          return;
        }
        try {
          await api.acceptInvite(token);
          window.history.replaceState(null, '', '/team');
          window.location.reload();
          return;
        } catch (err) {
          // Signed in with the right email but the engine still refused (the invite
          // lapsed or was revoked). Show a clear block, never the onboarding dead-end.
          // A 409 is the membership executor refusing it (#1184): the sender no longer
          // holds what it grants. That card says so, in the server's words.
          if (!live) return;
          window.history.replaceState(null, '', '/');
          const refusal = isApiError(err) && err.status === 409 ? err.message : undefined;
          setInviteBlock({ token, teamName: preview?.teamName, invitedEmail: preview?.email, signedInAs: (who as { email?: string | null }).email ?? undefined, refusal });
          return;
        }
      }

      // 2. Normal session load. Signed out → hand straight off to the IdP (there is
      //    no local sign-in page). Two exceptions render a card and wait for a click: a
      //    failed login round-trip (`?error=auth`), where redirecting again would loop, and
      //    a visit right after signing out, where it would undo the sign-out.
      let m = await api.me();
      if (!live) return;
      if (m === null && new URLSearchParams(window.location.search).get('error') !== 'auth' && !showsSignedOut()) {
        // After a "use another account" sign-out this asks for the chooser (and returns to a
        // path without the marker), so a plain sign-in never signs the old account back in.
        signIn(signedOutSignIn());
        return; // `me` stays undefined → interstitial while the browser navigates
      }
      // Signed in with the marker still on the URL (the sign-out did not happen, or the
      // chooser returned the same account's session): the marker has done its work.
      const stale = m ? readSwitchAccount() : null;
      if (stale) window.history.replaceState(null, '', stale.returnTo);
      // A team-prefixed deep link (`/other-team/apps`) may name a DIFFERENT team than the
      // one `/api/me` opened on (the last team used) — switch BEFORE the fetch burst below
      // so the tab adopts the team the URL asks for. An unknown slug is left alone here;
      // the normalize effect rewrites it onto the tab's team.
      if (m && !needsOnboarding(m)) {
        const session = m;
        const urlTeam = parsePath().team;
        const current = session.teams.find((t) => t.id === session.currentTeamId);
        const target = urlTeam && urlTeam !== current?.slug ? session.teams.find((t) => t.slug === urlTeam) : undefined;
        if (target) {
          await api.switchTeam(target.id);
          m = (await api.me()) ?? m;
          if (!live) return;
        }
      }
      if (m && !needsOnboarding(m)) goLive(teamApi(m.currentTeamId));
      setMe(m);
      // A teamless login (onboarding) has nothing to load yet — skip the fetches.
      if (m && !needsOnboarding(m)) {
        // The team's lists are live reads (#4454), asked for as soon as `currentTeamId` is known.
        return;
      }
      setAppsLoading(false);
    })();
    return () => {
      live = false;
    };
  }, []);

  // Team-in-URL bookkeeping: pin the current team's slug so `navigate()` prefixes
  // every path, rewrite legacy slug-less paths (`/apps` → `/<team>/apps`) and
  // unknown slugs onto the pinned team, and honor a Back/Forward landing on
  // ANOTHER team's history entry by re-scoping onto that team (full reload — the
  // whole portal re-scopes server-side, same as the switcher).
  useEffect(() => {
    if (!me || needsOnboarding(me) || window.location.pathname.startsWith('/invite/')) return;
    const slug = me.teams.find((t) => t.id === me.currentTeamId)?.slug;
    if (!slug) return;
    setTeamSlug(slug);
    if (route.team === slug) return;
    const target = route.team ? me.teams.find((t) => t.slug === route.team) : undefined;
    if (target) {
      // First loads switch in the session effect above (before data fetches); this
      // branch covers in-page history traversal across teams.
      if (DEV_MOCK) setMe({ ...me, currentTeamId: target.id, tenant: target.id });
      else void api.switchTeam(target.id).then(() => window.location.reload()).catch(() => {});
      return;
    }
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (route.team) parts.shift(); // an unknown slug — swap it for the pinned team's
    window.history.replaceState(null, '', `/${[slug, ...parts].join('/')}${window.location.search}`);
    setRoute(parsePath());
  }, [me, route.team]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setPassingToast(undefined), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // While any install is running, refresh the list on a short poll (#424): the row's
  // status flip (and the server-side reconcile of a stranded 'provisioning' row against
  // the directory) lands without a manual reload. There is no poll otherwise — the list
  // is event-driven (create/retry/resume all reload explicitly).
  useEffect(() => {
    if (DEV_MOCK || !apps.some((a) => a.status === 'provisioning')) return;
    const t = setInterval(() => {
      // A hidden tab asks for nothing (#4454); coming back to it asks at once, through the live read.
      if (document.visibilityState === 'visible') void reloadApps(false).catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [apps, reloadApps]);

  const createApp = useCallback(
    async (input: CreateAppInput) => {
      let name = input.name;
      try {
        if (DEV_MOCK) {
          const row: AppRow = { id: String(Date.now()), app_scope_id: `01J${Date.now()}`, vertical_slug: input.verticalSlug, name, status: 'provisioning', hostname: null, created_by: MOCK_ME.email!, created_at: new Date().toISOString() };
          setApps((a) => [row, ...a]);
        } else {
          const row = await teamClient().installApp(input);
          name = row.name;
          await reloadApps();
        }
        go('/apps');
        setToast({ status: 'success', title: `${name} is provisioning`, detail: 'It will appear in your grid as it comes up.' });
      } catch (e) {
        // The row (if any) is now `failed`, not silently `provisioning` — surface why.
        await reloadApps().catch(() => {});
        go('/apps');
        setToast({ status: 'danger', title: `Couldn’t create ${name}`, detail: failureDetail(e) });
      }
    },
    [reloadApps, teamClient],
  );

  // The promote checkpoint's open question (#1677): what the dialog is showing, and the
  // promise the promote flow is waiting on. `round` remounts the dialog per question so a
  // tick never carries from one checkpoint to the next.
  const [promoteAsk, setPromoteAsk] = useState<{
    slug: string;
    servingLabel: string | null;
    incomingLabel: string;
    checkpoint: Checkpoint;
    round: number;
    resolve: (answer: Acks | null) => void;
  } | null>(null);
  const promoteRound = useRef(0);

  // A deleted app whose data the plane kept: it stays up until closed, since the team has an id to quote.
  const [dataKept, setDataKept] = useState<{ app: AppRow; why: string } | null>(null);
  const deletingRef = useRef(false);
  const deleteApp = useCallback(
    async (app: AppRow, opts?: { exportOffered: boolean; stay?: boolean }): Promise<'export-first' | undefined> => {
      // Guard the double-click: ignore a second delete while one is already in flight.
      if (deletingRef.current) return;
      deletingRef.current = true;
      try {
        // #5537: the words for stored data the plane could not delete, or nothing.
        let dataLeft = '';
        let released = '';
        if (DEV_MOCK) setApps((a) => a.filter((x) => x.id !== app.id));
        else {
          const answer = await teamClient().removeApp({ id: app.id, ...(opts?.exportOffered ? { exportOffered: 'true' as const } : {}) });
          const why = answer.dataKept;
          if (answer.dataLeft) dataLeft = ' Some of its stored data could not be deleted; we have recorded it.';
          released = releasedWords(answer.releasedAddresses);
          await reloadApps();
          if (why !== undefined) {
            if (!opts?.stay) go('/apps');
            setDataKept({ app, why: why + dataLeft + released });
            return;
          }
        }
        // #3614: a plugin deleted from its host's page leaves the reader there.
        if (!opts?.stay) go('/apps');
        setToast({ status: dataLeft ? 'warning' : 'success', title: `${app.name} deleted`, detail: `Its hostname is offline; audit history is retained.${dataLeft}${released}` });
      } catch (e) {
        // D-84: the server found a plugin the page did not know was one; the dialog then asks for the export.
        if (isApiError(e) && e.status === 412 && JSON.stringify(e.body ?? '').includes('plugin_export_not_offered')) return 'export-first';
        // Already gone (e.g. a slipped double-submit) is the state we wanted, not an error.
        if (isApiError(e) && e.status === 404) {
          await reloadApps();
          if (!opts?.stay) go('/apps');
        } else {
          setToast({ status: 'danger', title: 'Delete failed', detail: e instanceof Error ? e.message : String(e) });
        }
      } finally {
        deletingRef.current = false;
      }
    },
    [reloadApps, teamClient],
  );

  // A resume and a retry ask the install form's two choices again, when the app owes one: where its
  // people come from (K-63) and which installs its contract uses bind to. The first attempt's own
  // choices were not recorded.
  const [choiceAsk, setChoiceAsk] = useState<{
    verb: 'Resume' | 'Retry';
    appName: string;
    people: PeopleMasterChoices | null;
    contracts: ContractChoices | null;
    resolve: (choice: InstallChoice | null) => void;
  } | null>(null);
  const askInstallChoice = useCallback(
    async (verb: 'Resume' | 'Retry', scopeId: string): Promise<InstallChoice | null> => {
      const row = apps.find((a) => a.app_scope_id === scopeId);
      if (!row) return {};
      // Unreadable choices offer none: the server then binds, or refuses, as it would without one.
      const [people, contracts] = await Promise.all([
        loadPeopleChoices(row.vertical_slug).catch(() => null),
        loadContractChoices(row.vertical_slug).catch(() => null),
      ]);
      if (!installChoiceOwed(people, contracts)) return {};
      return new Promise((resolve) => setChoiceAsk({ verb, appName: row.name, people, contracts, resolve }));
    },
    [apps, loadContractChoices, loadPeopleChoices],
  );

  const retryingRef = useRef(false);
  const retryApp = useCallback(
    async (scopeId: string) => {
      // Guard the double-click, same as delete.
      if (retryingRef.current) return;
      retryingRef.current = true;
      try {
        if (DEV_MOCK) {
          setApps((a) => a.map((x) => (x.app_scope_id === scopeId ? { ...x, status: 'provisioning' } : x)));
        } else {
          const choice = await askInstallChoice('Retry', scopeId);
          if (choice === null) return;
          await teamClient().retryApp({ scopeId, ...choice });
          await reloadApps();
        }
        go('/apps');
        setToast({ status: 'success', title: 'Retrying', detail: 'Re-provisioning the app — it will update in your grid as it comes up.' });
      } catch (e) {
        // A retry that still fails re-marks the row failed and surfaces the REAL error.
        await reloadApps().catch(() => {});
        go('/apps');
        setToast({ status: 'danger', title: 'Retry failed', detail: failureDetail(e) });
      } finally {
        retryingRef.current = false;
      }
    },
    [askInstallChoice, reloadApps, teamClient],
  );

  const resumingRef = useRef(false);
  const resumeApp = useCallback(
    async (scopeId: string) => {
      if (resumingRef.current) return;
      resumingRef.current = true;
      try {
        if (DEV_MOCK) {
          setApps((a) => a.map((x) => (x.app_scope_id === scopeId ? { ...x, status: 'active' } : x)));
        } else {
          const choice = await askInstallChoice('Resume', scopeId);
          if (choice === null) return;
          await teamClient().resumeApp({ scopeId, ...choice });
          await reloadApps();
        }
        setToast({ status: 'success', title: 'Resumed', detail: 'Setup finished — the app is active.' });
      } catch (e) {
        // A resume that still can't come up marks the row failed with the REAL error,
        // which unlocks Retry on the card.
        await reloadApps().catch(() => {});
        setToast({ status: 'danger', title: 'Resume failed', detail: failureDetail(e) });
      } finally {
        resumingRef.current = false;
      }
    },
    [askInstallChoice, reloadApps, teamClient],
  );

  const promoteDeployment = useCallback(
    async (slug: string, versionId: string, channel: 'prod') => {
      if (promoting) return;
      setPromoting(true);
      // K-79: the installs the promote took no safety copy of, named in the toast.
      let skipped: SkippedSafetyCopy[] = [];
      let notMoved: SkippedSafetyCopy[] = [];
      let held: HeldInstalls | undefined;
      let warnings: string[] = [];
      try {
        if (DEV_MOCK) {
          await act(async () => mockPromote(slug, versionId, channel));
        } else {
          // The §4 checkpoint (#1677): read what the promotion changes BEFORE promoting, put
          // it in a dialog, and send only the acknowledgements the person gave, one per kind.
          // No change → no dialog, and the promote is the request it always was.
          let incomingLabel = versionId;
          // The version prod serves is the registry's answer, not this page's copy of the
          // channels — the copy can be a reload behind, the answer is what the gate compares.
          let serving: string | null = null;
          const outcome = await promoteWithCheckpoint({
            review: async () => {
              const r = await teamClient().getPromotionReview({ slug, versionId });
              serving = r.serving?.version ?? r.serving?.versionId ?? null;
              incomingLabel = r.incoming.version ?? r.incoming.versionId;
              return promoteReviewOf(r);
            },
            promote: async (acknowledge) => {
              const answer = await act(() => teamClient().promoteDeployment({ slug, channel, versionId, ...(acknowledge ? { acknowledge } : {}) }));
              skipped = answer?.safetyCopiesSkipped ?? [];
              notMoved = answer?.installsNotMoved ?? [];
              held = answer?.heldInstalls;
              warnings = answer?.warnings ?? [];
            },
            ask: (checkpoint) =>
              new Promise<Acks | null>((resolve) => {
                setPromoteAsk({
                  slug,
                  servingLabel: serving,
                  incomingLabel,
                  checkpoint,
                  round: ++promoteRound.current,
                  resolve,
                });
              }),
          });
          if (outcome === 'cancelled') {
            setToast({ status: 'danger', title: 'Promotion cancelled', detail: 'The changes were not acknowledged, so nothing was promoted.' });
            return;
          }
        }
        await answered(reads.listDeployments({}));
        setToast(promotedToast(slug, channel, skipped, notMoved, held, warnings));
      } catch (e) {
        setToast({ status: 'danger', ...promoteFailureToast(e) });
      } finally {
        setPromoting(false);
      }
    },
    [promoting, teamClient],
  );

  // Remove a pushed vertical (versions + channels included). The registry refuses while
  // any app still runs it — the refusal names the count — so this can never strand an
  // install; the confirm carries that rule so the refusal is never a surprise.
  const removeDeployment = useCallback(
    async (slug: string) => {
      if (promoting) return;
      if (
        !window.confirm(
          `Remove ${slug}?\n\nIts pushed versions and release channels are deleted from the registry. Installs still bound to it block the removal — move or retire them first, from its page.`,
        )
      )
        return;
      setPromoting(true);
      try {
        if (DEV_MOCK) {
          await act(async () => mockRemove(slug));
        } else {
          await act(() => teamClient().deleteDeployment({ slug }));
        }
        await answered(reads.listDeployments({}));
        setToast({ status: 'success', title: 'App removed', detail: `${slug} was removed from the registry.` });
      } catch (e) {
        // The registry's one 409 on this route is "still backs N scope(s)" — a count with
        // nowhere to go. The vertical's page lists exactly those installs and lets you move
        // or retire them, so a refusal takes you there rather than leaving you with a number.
        if (isApiError(e) && e.status === 409) {
          go(`/verticals/${encodeURIComponent(slug)}`);
          // The plane counts every team's installs; the page lists only this team's. When
          // none of the counted ones are ours, say so instead of pointing at an empty list.
          const ours = await teamClient().listBoundScopes({ slug }).then((v) => v.scopes.length).catch(() => null);
          setToast({ status: 'danger', title: 'Removal refused', detail: removalRefusalDetail(e.message, ours) });
        } else {
          setToast({ status: 'danger', title: 'Removal failed', detail: e instanceof Error ? e.message : String(e) });
        }
      } finally {
        setPromoting(false);
      }
    },
    [promoting, teamClient],
  );

  // Switch team → the server records it as the last team used, and the tab navigates onto
  // the new team's URL, which is what every request then names. Dev-preview just flips the
  // local mock selection.
  const switchTeam = useCallback(
    async (teamId: string) => {
      if (!me || needsOnboarding(me) || teamId === me.currentTeamId) return;
      const slug = me.teams.find((t) => t.id === teamId)?.slug;
      if (DEV_MOCK) {
        setTeamSlug(slug ?? null);
        setMe((m) => (m ? { ...m, currentTeamId: teamId as Me['currentTeamId'], tenant: teamId as Me['tenant'] } : m));
        go('/overview');
        return;
      }
      try {
        await api.switchTeam(teamId);
        // A full navigation onto the new team's URL re-scopes the whole portal.
        window.location.href = slug ? `/${slug}/overview` : '/overview';
      } catch (e) {
        setToast({ status: 'danger', title: 'Could not switch team', detail: e instanceof Error ? e.message : String(e) });
      }
    },
    [me],
  );

  // Create a team → the server provisions it, links the owner, and switches to it,
  // so the client reloads onto the new team. Dev-preview mutates the local mock.
  const createTeam = useCallback(
    async (name: string) => {
      const teamName = name.trim();
      if (!teamName || creatingTeam) return;
      setCreatingTeam(true);
      try {
        if (DEV_MOCK) {
          const id = `01J2Q8Z3V9K4W7X2M5N6P7T${Date.now().toString().slice(-3)}`;
          setMe((m) => {
            const base: Me = m && !needsOnboarding(m) ? m : { ...MOCK_ME, teams: [] };
            const team = { id: id as Me['tenant'], name: teamName, slug: teamName.toLowerCase() };
            return { ...base, teams: [...base.teams, team], currentTeamId: id as Me['currentTeamId'], tenant: id as Me['tenant'] };
          });
          setNewTeamOpen(false);
          setNewTeamName('');
          setTeamSlug(teamName.toLowerCase());
          go('/overview');
          setToast({ status: 'success', title: `${teamName} created`, detail: 'You’re now in your new team.' });
          return;
        }
        await api.createTeam(teamName);
        // Land on the ROOT, not a reload of the old team's URL: the fresh load pins
        // the new team and the normalize effect prefixes its slug.
        window.location.href = '/';
      } catch (e) {
        setToast({ status: 'danger', title: 'Could not create team', detail: e instanceof Error ? e.message : String(e) });
      } finally {
        setCreatingTeam(false);
      }
    },
    [creatingTeam],
  );

  const reloadMembers = useCallback(async () => {
    if (DEV_MOCK || !currentTeamId) return;
    // Never rejects (its callers follow a write): a failed read keeps the roster shown, or
    // is the page's error when there was none — never an empty roster (#3244).
    await settleInto(setMembersReq, readMembers(teamApi(currentTeamId), setMembersCursor), () => true);
    refreshLive(); // see `reloadApps`: a live read asked before the write must not land over this one
  }, [currentTeamId]);

  const membersMoreRef = useRef(false);
  const loadMoreMembers = useCallback(async () => {
    if (DEV_MOCK || membersMoreRef.current || !membersCursor || !currentTeamId) return;
    membersMoreRef.current = true;
    setMembersLoadingMore(true);
    try {
      const page = await teamApi(currentTeamId).listMembers({ cursor: membersCursor });
      setMembersReq(mapOk((prev) => [...prev, ...page.entries.filter((e) => !prev.some((p) => p.id === e.id))]));
      setMembersCursor(page.nextCursor);
    } finally {
      membersMoreRef.current = false;
      setMembersLoadingMore(false);
    }
  }, [membersCursor, currentTeamId]);

  // Invite a member → returns a shareable accept link (Team shows it to copy). The
  // roster refreshes so the pending invite appears. Dev-preview fakes both.
  const inviteMember = useCallback(
    async (email: string, roleKey: InviteRole): Promise<{ acceptUrl: string; emailDelivered?: boolean } | void> => {
      if (DEV_MOCK) {
        const id = String(Date.now());
        setMembersReq(mapOk((ms) => [
          { id, principal: null, email, role_key: roleKey, status: 'invited', invitation_id: id, invited_by: 'you', invited_at: new Date().toISOString(), joined_at: null },
          ...ms,
        ]));
        return { acceptUrl: `${window.location.origin}/invite/demo-${id}` };
      }
      const res = await teamClient().inviteMember({ email, roleKey });
      await reloadMembers();
      return res;
    },
    [reloadMembers, teamClient],
  );

  // A pending invite's accept link and deadline for the roster's "Copy link": a pure read,
  // no email, nothing renewed. Dev-preview fakes it.
  const copyInviteLink = useCallback(async (invitationId: string) => {
    if (DEV_MOCK) {
      return { acceptUrl: `${window.location.origin}/invite/demo-${invitationId}`, expiresAt: new Date(Date.now() + 14 * 864e5).toISOString() };
    }
    const { acceptUrl, expiresAt } = await teamClient().inviteLink({ invitationId });
    return { acceptUrl, expiresAt };
  }, [teamClient]);

  const revokeInvite = useCallback(
    async (invitationId: string) => {
      try {
        if (DEV_MOCK) setMembersReq(mapOk((ms) => ms.filter((m) => m.invitation_id !== invitationId)));
        else {
          await teamClient().revokeInvite({ invitationId });
          await reloadMembers();
        }
        setToast({ status: 'success', title: 'Invite revoked' });
      } catch (e) {
        setToast({ status: 'danger', title: 'Could not revoke invite', detail: e instanceof Error ? e.message : String(e) });
      }
    },
    [reloadMembers, teamClient],
  );

  // Resend a pending invite's email. The link may be refreshed (a lapsed invitation is
  // renewed), so reload the roster to pick up the new id. Dev-preview just toasts.
  const resendInvite = useCallback(
    async (invitationId: string) => {
      try {
        if (!DEV_MOCK) {
          const res = await teamClient().resendInvite({ invitationId });
          await reloadMembers();
          setToast(
            res.emailDelivered
              ? { status: 'success', title: 'Invite re-sent' }
              : { status: 'danger', title: 'Invite re-sent, but email delivery failed', detail: 'Share the link manually — check the email sending setup.' },
          );
        } else {
          setToast({ status: 'success', title: 'Invite re-sent' });
        }
      } catch (e) {
        setToast({ status: 'danger', title: 'Could not resend invite', detail: e instanceof Error ? e.message : String(e) });
      }
    },
    [reloadMembers, teamClient],
  );

  const removeMember = useCallback(
    async (memberId: string) => {
      try {
        if (DEV_MOCK) setMembersReq(mapOk((ms) => ms.filter((m) => m.id !== memberId)));
        else {
          await teamClient().removeMember({ memberId });
          await reloadMembers();
        }
        setToast({ status: 'success', title: 'Member removed', detail: 'Their access is revoked.' });
      } catch (e) {
        setToast({ status: 'danger', title: 'Could not remove member', detail: e instanceof Error ? e.message : String(e) });
      }
    },
    [reloadMembers, teamClient],
  );

  const openApp = useMemo(() => (route.app ? apps.find((a) => a.app_scope_id === route.app) : undefined), [apps, route.app]);
  // The app a reader is looking at is the one the menu's Logs opens next.
  const viewedApp = (route.section === 'apps' || route.section === 'observability') && openApp ? openApp.app_scope_id : null;
  const viewingTeam = me && !needsOnboarding(me) ? me.currentTeamId : undefined;
  useEffect(() => {
    if (viewingTeam && viewedApp) rememberApp(viewingTeam, viewedApp);
  }, [viewingTeam, viewedApp]);
  // Retry after a failed first read (#3244): back to the skeleton, then the read again.
  const retryApps = useCallback(() => {
    setAppsError(null);
    setAppsLoading(true);
    void reloadApps()
      .catch((error: unknown) => setAppsError({ error }))
      .finally(() => setAppsLoading(false));
  }, [reloadApps]);
  const retryMembers = useCallback(() => {
    setMembersReq(requestLoading());
    void reloadMembers();
  }, [reloadMembers]);
  const retryCatalog = useCallback(() => {
    if (!currentTeamId) return;
    refreshLive();
  }, [currentTeamId]);
  // The apps list as a request, for the views that take one. It stays the array + flag
  // App.tsx has always walked (paged, polled), with its first-read error beside it.
  const appsReq = useMemo<RequestState<AppRow[]>>(
    () => (appsLoading ? requestLoading() : appsError ? requestFailed(appsError.error) : requestOk(apps)),
    [apps, appsLoading, appsError],
  );
  const appsFailed = appsError ? <RequestError what="this team's apps" error={appsError.error} onRetry={retryApps} style={{ margin: 24 }} /> : null;

  const openVertical = useMemo(() => (route.vertical ? deployments.find((d) => d.slug === route.vertical) : undefined), [deployments, route.vertical]);

  // The app's Audit and Observability tabs both became team-level pages (#1447). A
  // bookmark on either old tab is answered by REPLACING the history entry rather than
  // pushing one: a push would leave the dead tab URL behind Back, and pressing Back would
  // redirect forward again — a loop with no way out of the page.
  //
  // `apps/:id/observability/<type>` was the flow map's deep link into the event explorer,
  // so it lands on the Events sub-view already grouped on that type.
  const legacyTab = useMemo(() => {
    if (route.section !== 'apps' || !openApp) return null;
    const [main, ...rest] = (route.tab ?? '').split('/');
    const sub = rest.join('/');
    if (main === 'audit') return `/audit?app=${openApp.app_scope_id}`;
    if (main === 'observability') {
      return sub
        ? obsPath({ app: openApp.app_scope_id, view: 'events', type: decodeURIComponent(sub) })
        : obsPath({ app: openApp.app_scope_id });
    }
    return null;
  }, [route.section, route.tab, openApp]);
  useEffect(() => {
    if (!legacyTab) return;
    window.history.replaceState(null, '', teamPath(legacyTab));
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, [legacyTab]);

  // A deep-linked app can sit beyond the loaded page window — keep walking older
  // pages until it turns up (or the list is exhausted), instead of flashing a 404.
  useEffect(() => {
    if (DEV_MOCK || !route.app || appsLoading || !appsCursor) return;
    if (apps.some((a) => a.app_scope_id === route.app)) return;
    void loadMoreApps().catch(() => {});
  }, [route.app, apps, appsCursor, appsLoading, loadMoreApps]);

  // Audit and Observability are TEAM views over every app: their filters list them and
  // their rows name them, and the first page window (20) is neither. So while either is
  // open the same walk runs to exhaustion, rather than the page showing a shortened scope
  // id for any app past the window and offering no way to filter on it.
  useEffect(() => {
    if (DEV_MOCK || !['audit', 'observability'].includes(route.section) || appsLoading || !appsCursor) return;
    void loadMoreApps().catch(() => {});
  }, [route.section, apps, appsCursor, appsLoading, loadMoreApps]);

  // The team's issuer instances offered in Identity pickers (#427): any ACTIVE app of a
  // vertical that DECLARES `provides: ['oidc-issuer']` (capability-driven, from the
  // catalog), plus the legacy `auth-server` slug for rows pushed before the declaration.
  const oidcProviderSlugs = useMemo(() => {
    const slugs = new Set(['auth-server']);
    for (const entry of catalog) if (entry.provides?.includes('oidc-issuer')) slugs.add(entry.slug);
    return slugs;
  }, [catalog]);
  // Billing's meters key rows by registry id; the catalog holds the team's own and listed names.
  const verticalNames = useMemo(() => new Map(catalog.map((entry) => [entry.slug, entry.name])), [catalog]);

  // Session mode: checking → interstitial; signed out → redirect to the IdP (a failed
  // round-trip renders the retry card, a sign-out the signed-out page); signed in but teamless → onboarding
  // (name your first team).
  if (inviteBlock) {
    return (
      <InviteBlocked
        teamName={inviteBlock.teamName}
        invitedEmail={inviteBlock.invitedEmail}
        signedInAs={inviteBlock.signedInAs}
        refusal={inviteBlock.refusal}
        onVerifyEmail={() => signIn({ returnTo: `/invite/${inviteBlock.token}`, loginHint: inviteBlock.invitedEmail, prompt: 'login' })}
        onSignOut={() => signOut({ returnTo: `/invite/${inviteBlock.token}` })}
        onContinue={() => window.location.assign('/')}
      />
    );
  }
  if (me === undefined) return <Interstitial />;
  if (me === null) {
    const failed = new URLSearchParams(window.location.search).get('error') === 'auth';
    return failed ? <SignIn error /> : <SignedOut onSignIn={() => signIn({ ...signedOutSignIn(), prompt: 'select_account' })} />;
  }
  if (needsOnboarding(me)) {
    // The bubble rides along here too. Someone signed in with no team yet is stuck on
    // one screen with one action, which makes them the likeliest person in the product
    // to have a question — and `/api/support/identity` needs only the session, not a
    // team, precisely so this screen can carry it.
    return (
      <>
        <Onboarding name={me.name} email={me.email} busy={creatingTeam} onCreate={(n) => void createTeam(n)} onUseAnotherAccount={() => signOutToSwitchAccount()} />
        <SupportWidget />
      </>
    );
  }

  const currentTeam = me.teams?.find((t) => t.id === me.currentTeamId);
  const org = currentTeam?.name ?? orgFrom(me.email);
  // One object, the app (#3530): an install, an app across its installs and a preview request
  // are all under Apps.
  const activeNav: NavKey =
    route.section === 'new' || route.section === 'preview-request' || route.section === 'build' || route.section === 'verticals' ? 'apps' : route.section === 'support-trace' ? 'observability' : route.section;

  const authServers = apps.filter((a) => oidcProviderSlugs.has(a.vertical_slug) && a.status === 'active' && a.hostname);

  const crumbs: Crumb[] = [{ label: org, onClick: () => go('/overview') }];
  if (route.section === 'apps' || route.section === 'new') crumbs.push({ label: 'Apps', onClick: () => go('/apps') });
  if (route.section === 'new') crumbs.push({ label: 'New app' });
  if (route.section === 'apps' && openApp) crumbs.push({ label: openApp.name });
  if (route.section === 'preview-request') crumbs.push({ label: 'Apps', onClick: () => go('/apps') }, { label: 'Build preview' });
  if (route.section === 'build') crumbs.push({ label: 'Apps', onClick: () => go('/apps') }, { label: 'Build' });
  if (route.section === 'support-trace') crumbs.push({ label: 'Support trace' });
  if (route.section === 'verticals') {
    crumbs.push({ label: 'Apps', onClick: route.vertical ? () => go('/apps') : undefined });
    if (openVertical) crumbs.push({ label: openVertical.name });
  }
  const obsSection = sectionOf(route.view);
  if (route.section === 'observability') {
    crumbs.push({ label: 'Observability', onClick: () => go(obsPath(sectionQuery(window.location.search))) });
    crumbs.push({ label: sectionLabel(obsSection) });
  }
  if (['audit', 'domains', 'team', 'integrations', 'billing', 'settings'].includes(route.section)) {
    crumbs.push({ label: route.section.charAt(0).toUpperCase() + route.section.slice(1) });
  }
  // Hints for what to draw, never the gate: /api/me reads the caller's own role,
  // independent of the roster page shown on Team. The dashboard scope still refuses.
  const isTeamAdmin = ['owner', 'admin'].includes(me.roleKey ?? '');
  const canManageApp = ['owner', 'admin', 'member'].includes(me.roleKey ?? '');

  return (
    <DashShell
      active={activeNav}
      onNav={(k) => go(`/${k}`)}
      obsSection={obsSection}
      logsApp={viewedApp ?? rememberedApp(me.currentTeamId)}
      onObsNav={(s) => {
        const q = sectionQuery(window.location.search, s);
        const last = s === 'logs' && !q.app ? rememberedApp(me.currentTeamId) : null;
        go(obsPath(last ? { ...q, app: last } : q));
      }}
      org={org}
      teams={me.teams ?? []}
      currentTeamId={me.currentTeamId}
      onSwitchTeam={(id) => void switchTeam(id)}
      onNewTeam={() => { setNewTeamName(''); setNewTeamOpen(true); }}
      userEmail={me.email ?? 'you@substrat.run'}
      userName={me.name ?? me.email?.split('@')[0] ?? 'Account'}
      crumbs={crumbs}
      unread={unread}
      onOpenPalette={() => setPalette(true)}
      onOpenNotifications={() => { setNotifs(true); setUnread(false); }}
      onSignOut={signOut}
    >
      {/*
        The support desk, with this customer already vouched for — the worker signs the
        claim (`/api/support/identity`) so a question from the portal arrives attached
        to a person. Renders nothing here: `widget.js` appends its own host to
        document.body and draws into a shadow root, so the shell neither lays it out
        nor styles it.
      */}
      <SupportWidget />

      {route.section === 'new' ? (
        <CreateApp
          catalog={catalogReq}
          onRetryCatalog={retryCatalog}
          teamName={currentTeam?.name}
          authServers={authServers}
          onCancel={() => go('/apps')}
          onCreate={createApp}
          loadModelCatalog={loadModelCatalog}
          loadPeopleChoices={loadPeopleChoices}
          loadContractChoices={loadContractChoices}
          loadInstallReview={loadInstallReview}
          preselect={new URLSearchParams(window.location.search).get('app')}
        />
      ) : route.section === 'apps' && openApp ? (
        <AppDetail
          key={`${me.currentTeamId}/${openApp.app_scope_id}`}
          teamId={me.currentTeamId}
          app={openApp}
          tab={route.tab ?? 'overview'}
          onTab={(t) => go(appPagePath(openApp.app_scope_id, t, route.env))}
          environment={route.env ?? null}
          onEnvironment={(env) => go(appPagePath(openApp.app_scope_id, env === 'prod' && route.tab === 'data/logs' ? 'data' : (route.tab ?? 'overview'), env))}
          onDeleted={(opts) => deleteApp(openApp, opts)}
          authServers={authServers}
          teamApps={apps.map((a) => a.app_scope_id)}
          apps={apps}
          onDeletePlugin={(plugin, opts) => deleteApp(plugin, { exportOffered: opts?.exportOffered ?? false, stay: true })}
          canRestore={isTeamAdmin}
          canManageApp={canManageApp}
          ownedVertical={ownedVerticalOf(openApp, deployments)}
          promoting={promoting}
          onPromote={(versionId) => promoteDeployment(openApp.vertical_slug, versionId, 'prod')}
        />
      ) : appsFailed && (route.section === 'apps' || route.section === 'overview') ? (
        // A failed first read of the apps is said as one — never the "Create your first
        // app" onboarding, and never a 404 for a deep link it could not resolve (#3244).
        appsFailed
      ) : route.section === 'apps' && route.app ? (
        // While the first listApps() is in flight — or older pages are still being
        // walked for a deep link — the app is merely unresolved, not missing: the
        // skeleton, never a flashed 404.
        appsLoading || appsCursor !== null ? (
          <Apps teamId={me.currentTeamId} apps={apps} loading onCreate={() => go('/apps/new')} onOpen={() => {}} onRetry={() => {}} />
        ) : (
          <NotFound label="That app could not be found." onBack={() => go('/apps')} />
        )
      ) : route.section === 'overview' ? (
        <Overview teamId={me.currentTeamId} apps={apps} loading={appsLoading} teamName={org} onCreate={() => go('/apps/new')} onOpen={(s) => go(`/apps/${s}/overview`)} onRetry={(s) => void retryApp(s)} onResume={(s) => void resumeApp(s)} loadSteps={loadInstallSteps} hasMore={appsCursor !== null} loadingMore={appsLoadingMore} onLoadMore={loadMoreApps} personName={personName} versions={deploymentsReq} />
      ) : route.section === 'verticals' && openVertical ? (
        <VerticalDetail
          teamId={me.currentTeamId}
          d={openVertical}
          deployments={deployments}
          installs={installsOf(openVertical.slug, apps)}
          busy={promoting}
          onPromote={(vid, ch) => void promoteDeployment(openVertical.slug, vid, ch)}
          onRemove={() => void removeDeployment(openVertical.slug)}
          onBack={() => go('/apps')}
          onOpenInstall={(s) => go(`/apps/${s}/overview`)}
        />
      ) : route.section === 'verticals' && route.vertical ? (
        // While the deployments read is in flight the vertical is unresolved, not missing
        // (the same 404-flash guard as apps); a failed read is an error, not a 404.
        deploymentsReq.state === 'loading' ? (
          <VerticalDetailSkeleton />
        ) : deploymentsReq.state === 'error' ? (
          <RequestError what="this team's own apps" error={deploymentsReq.error} onRetry={refreshLive} style={{ margin: 24 }} />
        ) : (
          <NotFound label="That app could not be found." onBack={() => go('/apps')} />
        )
      ) : route.section === 'apps' || route.section === 'verticals' ? (
        // The one list (#3530): `/apps`, and `/verticals` and `/deployments` that every
        // older link names, land on it.
        appsFailed ?? (
          <Apps
            teamId={me.currentTeamId}
            apps={apps}
            loading={appsLoading}
            onCreate={() => go('/apps/new')}
            onOpen={(s) => go(`/apps/${s}/overview`)}
            onRetry={(s) => void retryApp(s)}
            onResume={(s) => void resumeApp(s)}
            loadSteps={loadInstallSteps}
            hasMore={appsCursor !== null}
            loadingMore={appsLoadingMore}
            onLoadMore={() => void loadMoreApps()}
            verticals={deploymentsReq}
            onRetryVerticals={refreshLive}
            onOpenVertical={(slug) => go(`/verticals/${encodeURIComponent(slug)}`)}
            approvals={me.roleKey === 'owner' && !DEV_MOCK ? <StudioApprovals teamId={me.currentTeamId} /> : undefined}
            fromCode={<AddFromCode teamId={me.currentTeamId} loadGitRepos={loadGitRepos} />}
          />
        )
      ) : route.section === 'team' ? (
        <Team
          members={membersReq}
          onRetry={retryMembers}
          meEmail={me.email ?? ''}
          canManage={isTeamAdmin}
          onInvite={inviteMember}
          onCopyLink={copyInviteLink}
          onResend={(id) => void resendInvite(id)}
          onRevoke={(id) => void revokeInvite(id)}
          onRemove={(id) => void removeMember(id)}
          hasMore={membersCursor !== null}
          loadingMore={membersLoadingMore}
          onLoadMore={() => void loadMoreMembers()}
        />
      ) : route.section === 'domains' ? (
        <Domains teamId={me.currentTeamId} canManage={canManageApp} />
      ) : route.section === 'integrations' ? (
        <Integrations teamId={me.currentTeamId} />
      ) : route.section === 'billing' ? (
        <Billing teamId={me.currentTeamId} canRead={isTeamAdmin} names={verticalNames} />
      ) : route.section === 'audit' ? (
        <AuditLog teamId={me.currentTeamId} apps={apps} appsComplete={!appsLoading && appsCursor === null} scopeId={route.app ?? null} entryId={route.entry ?? null} onScope={(s) => go(s ? `/audit?app=${s}` : '/audit')} personName={personName} />
      ) : route.section === 'observability' ? (
        <Observability
          query={window.location.search}
          apps={appsReq}
          onRetryApps={retryApps}
          scopeId={route.app ?? null}
          view={route.view ?? null}
          focusEventType={route.type ?? null}
          // Both or neither: half a window is not a window, and a lone `from` in a
          // hand-edited URL must read as no cursor rather than as one open at the top.
          cursor={route.from && route.to ? { from: route.from, to: route.to } : null}
          onNav={(q) => go(obsPath(q))}
          teamId={me.currentTeamId}
          canManageFindings={canManageFindings(members, me.principal)}
          appsComplete={DEV_MOCK || (appsReq.state === 'ok' && !appsLoading && appsCursor === null)}
          teamName={org}
        />
      ) : route.section === 'preview-request' && route.request ? (
        // Keyed by the request: another PR is another page, never this one's state and polls.
        <PreviewRequest
          key={`${route.request.team ?? me.currentTeamId}/${route.request.repo}${route.request.slug ? `:${route.request.slug}` : ''}#${route.request.pr}`}
          teamId={route.request.team ?? me.currentTeamId}
          repo={route.request.repo}
          pr={route.request.pr}
          slug={route.request.slug}
        />
      ) : route.section === 'build' && route.build ? (
        <BuildPage
          key={`${route.build.team ?? me.currentTeamId}/${route.build.id}`}
          teamId={route.build.team ?? me.currentTeamId}
          buildId={route.build.id}
        />
      ) : route.section === 'settings' ? (
        <Settings org={org} teamId={me.currentTeamId} slug={currentTeam?.slug ?? ''} name={me.name} email={me.email} isTeamAdmin={isTeamAdmin} apps={apps} />
      ) : route.section === 'support-trace' && route.support ? (
        <SupportTrace
          key={`${route.support.grantor}/${route.support.grant}`}
          teamId={me.currentTeamId}
          grantorTeamId={route.support.grantor}
          grantId={route.support.grant}
          traceId={route.support.trace}
          at={route.support.at}
          canRead={isTeamAdmin}
        />
      ) : null}

      {palette && (
        <CommandPalette
          ask={ask}
          ctx={{
            apps: apps.map((a) => ({ scopeId: a.app_scope_id, name: a.name, host: a.hostname, status: a.status })),
            // The app the page is about: an app's own page, or a team page narrowed to one.
            currentApp: route.section === 'apps' || route.section === 'observability' || route.section === 'audit' ? route.app ?? null : null,
            models: paletteModels,
          }}
          onClose={() => setPalette(false)}
          onGo={(g: PaletteGo) => {
            // An app's page and Observability host the request and record panels; anywhere
            // else, go to the app first, with the panel's address attached.
            const hosts = (route.section === 'apps' && !!route.app) || route.section === 'observability';
            if (g.kind === 'path') go(g.path);
            else if (g.kind === 'request') {
              if (hosts) openRequestInUrl(g.invocationId, g.atMs, g.scopeId);
              else go(`/apps/${g.scopeId}/overview?req=${encodeURIComponent(g.invocationId)}&reqAt=${Math.round(g.atMs)}`);
            } else if (g.kind === 'record') {
              if (hosts) openRecordInUrl(g.entityType, g.entityId, g.scopeId);
              else go(`/apps/${g.scopeId}/overview?rec=${encodeURIComponent(`${g.entityType}:${g.entityId}`)}`);
            } else if (g.label === 'Create app') go('/apps/new');
            else if (g.label === 'Invite member') go('/team');
            else if (g.label === 'Add domain') go('/domains');
          }}
        />
      )}
      {notifs && <NotificationsPopover onClose={() => setNotifs(false)} onMarkRead={() => { setUnread(false); setNotifs(false); }} />}

      <Dialog
        open={newTeamOpen}
        title="Create a team"
        description="A team has its own apps, domains, and entitlements. You’ll be its owner."
        confirmLabel={creatingTeam ? 'Creating…' : 'Create team'}
        confirmDisabled={!newTeamName.trim() || creatingTeam}
        onConfirm={() => void createTeam(newTeamName)}
        onCancel={() => { setNewTeamOpen(false); setNewTeamName(''); }}
      >
        <div onKeyDown={(e) => { if (e.key === 'Enter' && newTeamName.trim()) void createTeam(newTeamName); }}>
          <Input label="Team name" placeholder="Acme Inc" value={newTeamName} onChange={(e) => setNewTeamName(e.target.value)} />
        </div>
      </Dialog>

      <Dialog
        open={dataKept !== null}
        title={dataKept ? `${dataKept.app.name} is offline, but its data is kept` : ''}
        {...(dataKept ? { description: dataKept.why } : {})}
        confirmLabel="Copy app id"
        cancelLabel="Close"
        onConfirm={() => void navigator.clipboard?.writeText(dataKept?.app.app_scope_id ?? '')}
        onCancel={() => setDataKept(null)}
      />

      {choiceAsk && (
        <InstallChoiceDialog
          verb={choiceAsk.verb}
          appName={choiceAsk.appName}
          people={choiceAsk.people}
          contracts={choiceAsk.contracts}
          onAnswer={(answer) => {
            choiceAsk.resolve(answer);
            setChoiceAsk(null);
          }}
        />
      )}

      {promoteAsk && (
        <PromoteDialog
          key={promoteAsk.round}
          slug={promoteAsk.slug}
          servingLabel={promoteAsk.servingLabel}
          incomingLabel={promoteAsk.incomingLabel}
          checkpoint={promoteAsk.checkpoint}
          onAnswer={(answer) => {
            promoteAsk.resolve(answer);
            setPromoteAsk(null);
          }}
        />
      )}

      {(toast || warnings.length > 0) && (
        <div style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 60, display: 'grid', gap: 12 }}>
          {warnings.map((warning, i) => (
            <div key={i}>
              <Toast status={warning.status} title={warning.title} detail={warning.detail} />
              <Button size="sm" variant="secondary" onClick={() => setWarnings((open) => open.filter((w) => w !== warning))}>Close</Button>
            </div>
          ))}
          {toast && <Toast status={toast.status} title={toast.title} detail={toast.detail} />}
        </div>
      )}
    </DashShell>
  );
}

function NotFound({ label, onBack, backLabel = 'Back to apps' }: { label: string; onBack: () => void; backLabel?: string }) {
  return (
    <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-tertiary)' }}>
      {label} <a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>{backLabel}</a>
    </div>
  );
}
