import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FailingSyncReport, ScopeId, TenantId, Vertical } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import { AssistantModel } from '@substrat-run/elements/assistant-model';
import { RequestError, Skeleton, SkeletonRegion } from '@substrat-run/ui/wa';
import { Card, Input, SupportWidget, Toast, requestLoading, requestOk, settleFailure, useAutoRefresh, valueOr, type RequestState } from './components';
import { scopeHandle, sidebarCounts, type Fleet } from './lib/fleet';
import { navPath, parseNav, type Nav } from './lib/nav';
import { ConsoleShell } from './ConsoleShell';
import { CommandPalette } from './patterns/CommandPalette';
import { isPaletteShortcut, modalIsOpen } from './lib/palette';
import type { PaletteItem, PaletteTarget } from './lib/palette';
import { clearRecents, readRecents, recordRecent } from './lib/recent';
import type { Recent } from './lib/recent';
import type { ViewKey } from './ConsoleShell';
import type { BreadcrumbItem } from './components';
import { createApi, walkAll } from './lib/api';
import { askSource } from './lib/assistant';
import type { PlatformRuntime } from './lib/cf-links';
import { useScopeRun } from './lib/use-scope-run';
import { getSession, justSignedOut, returnHere, signIn, signOut, type StaffSession } from './lib/auth';
import { AdminLog } from './views/AdminLog';
import { Domains } from './views/Domains';
import { Meters } from './views/Meters';
import { Observability } from './views/Observability';
import { Login } from './views/Login';
import { Regions } from './views/Regions';
import { Members } from './views/Members';
import { OpsFailures } from './views/OpsFailures';
import { SweepRuns } from './views/SweepRuns';
import { FailingSyncs } from './views/FailingSyncs';
import { BuilderTurns } from './views/BuilderTurns';
import { Issues } from './views/Issues';
import { ConnectionsHealth } from './views/ConnectionsHealth';
import { Permissions } from './views/Permissions';
import { ScopeDetail } from './views/ScopeDetail';
import { Scopes } from './views/Scopes';
import { Services } from './views/Services';
import { Settings } from './views/Settings';
import { TenantDetail } from './views/TenantDetail';
import { Tenants } from './views/Tenants';
import { Verticals } from './views/Verticals';
import { ScopeRunPanel } from './patterns/ScopeRunPanel';
import { notBilledTenants } from './lib/not-billed';

/**
 * The dev actor. Read from a query param, localStorage, or a build-time default
 * (`VITE_DEV_ACTOR`, set by the root `pnpm dev` stack) so the console can be
 * pointed at whatever the local API printed on boot — or just work out of the
 * box against the shared-host dev stack with no copy-paste.
 *
 * This is the stub end of §6's identity seam. It is not authentication and is
 * not pretending to be: the API is what refuses an unknown actor, and real staff
 * auth (SSO/MFA, short sessions) gates EXPOSING any of this — nothing with
 * cross-tenant reach goes anywhere non-local on a stub.
 *
 * Dev builds only (#980): the `?actor=` / localStorage override exists for the
 * `vite` dev server, so it is gated on `import.meta.env.DEV` and tree-shaken out
 * of a production bundle. A deployed console neither reads nor persists an actor
 * override — it has nothing to do with one, since the header it would feed is
 * only trusted under `ALLOW_DEV_ACTOR`, which a real deploy never sets.
 */
function useDevActor(): [string, (v: string) => void] {
  const envDefault = import.meta.env.VITE_DEV_ACTOR as string | undefined;
  const [actor, setActor] = useState(() => {
    if (!import.meta.env.DEV) return envDefault ?? '';
    const fromUrl = new URLSearchParams(window.location.search).get('actor');
    if (fromUrl) localStorage.setItem('substrat.actor', fromUrl);
    return fromUrl ?? localStorage.getItem('substrat.actor') ?? envDefault ?? '';
  });
  return [
    actor,
    (v: string) => {
      if (import.meta.env.DEV) localStorage.setItem('substrat.actor', v);
      setActor(v);
    },
  ];
}

interface Toast {
  title: string;
  detail?: string;
  status: 'success' | 'danger';
}

function readNav(): Nav {
  return parseNav(window.location.pathname, window.location.search);
}

function writeNav(view: ViewKey, detail?: string): void {
  const { path, url } = navPath(view, detail, window.location.search);
  // Push when the path actually changes so Back returns to the previous view
  // instead of leaving the console. Replace when it doesn't: the initial mount
  // (normalizing a legacy `?view=` link) and the reflect that runs after a
  // popstate — pushing there would re-stack the entry Back just popped.
  if (window.location.pathname === path) {
    window.history.replaceState(null, '', url);
  } else {
    window.history.pushState(null, '', url);
  }
}

// Quick path: a build-time dev actor (VITE_DEV_ACTOR, against a control plane run
// with CP_UNSAFE_AUTH=1) means the UNSAFE header stub is in play and no login is
// needed. Absent it (`pnpm dev`, and deploys), the console runs in session mode and
// requires real staff sign-in.
const DEV_ACTOR = import.meta.env.VITE_DEV_ACTOR as string | undefined;
const devMode = !!DEV_ACTOR;

/** How long the apps the palette read stay good before the next open reads them again. */
const APPS_FRESH_MS = 5 * 60_000;

const NO_APPS: Vertical[] = [];
const NO_FLEET: Fleet = { tenants: [], scopes: [], hostnames: [], entitlements: new Map() };

/** The fleet views' placeholder while the directory walk is out: a list-shaped skeleton. */
function FleetSkeleton() {
  return (
    <SkeletonRegion label="Loading the fleet directory…">
      <Card padding={0}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} style={{ display: 'flex', gap: 16, padding: '14px 16px', borderTop: i ? '1px solid var(--border-subtle)' : undefined }}>
            <Skeleton w={160} />
            <Skeleton w={120} />
            <Skeleton w={80} style={{ marginLeft: 'auto' }} />
          </div>
        ))}
      </Card>
    </SkeletonRegion>
  );
}

export function App() {
  const [actor, setActor] = useDevActor();
  // undefined = checking session; null = signed out; StaffSession = signed in.
  // Dev mode short-circuits to "always in".
  const [session, setSession] = useState<StaffSession | null | undefined>(
    devMode ? { email: 'dev-actor' } : undefined,
  );
  const [view, setView] = useState<ViewKey>(() => readNav().view);
  const [openTenant, setOpenTenant] = useState<TenantId | undefined>(() => readNav().tenant);
  const [openScope, setOpenScope] = useState<ScopeId | undefined>(() => readNav().scope);
  const [openVertical, setOpenVertical] = useState<string | undefined>(() => readNav().vertical);
  const [openFailure, setOpenFailure] = useState<string | undefined>(() => readNav().failure);
  // A vertical's "view failures" jump pre-narrows the Failures view; sidebar nav clears it.
  const [failuresVertical, setFailuresVertical] = useState<string | undefined>();
  // The Issues → Failures exemplar jump (#1233): the fingerprint travels by
  // navigation state, never a URL or input — it embeds U+001F.
  const [failuresFingerprint, setFailuresFingerprint] = useState<string | undefined>();
  // The Services → Failures jump (#1690 §2): pre-fills the client-side free-text filter.
  const [failuresQuery, setFailuresQuery] = useState<string | undefined>();
  const [toast, setToast] = useState<Toast>();
  const [error, setError] = useState<string>();

  // The directory walk, as a request (#3244): no answer yet is `loading`, not four empty
  // lists — the sidebar counts and the fleet views would otherwise read "0 tenants" before
  // the read lands, and keep reading it if it fails. A failed re-read keeps the answer shown
  // (`settleFailure`); `error` is that read's message, for the stale-answer notice.
  const [fleet, setFleet] = useState<RequestState<Fleet>>(requestLoading);
  // Where this platform's scripts and stores live, so the detail views can link into the
  // Cloudflare dashboard. Deployment-wide and immutable, so it is fetched once here rather
  // than per view; null (unconfigured, or the read failed) simply means no links.
  const [runtime, setRuntime] = useState<PlatformRuntime | null>(null);
  // How long a deleted scope and a backup are kept, for the scope dialogs. Null: not known here.
  const [retention, setRetention] = useState<PlatformRetention | null>(null);

  // Dev mode authenticates with the actor header; session mode with the cookie.
  const api = useMemo(() => createApi(devMode ? actor : null), [actor]);
  const authed = devMode ? !!actor : !!session;

  // Check for an existing staff session on load (session mode only). Signed out →
  // hand straight off to the IdP (there is no local sign-in page). Two exceptions render
  // a card and wait for a click: a failed login round-trip (`?error=auth`), where
  // redirecting again would loop, and a visit right after signing out, which it would undo.
  useEffect(() => {
    if (devMode) return;
    void getSession().then((s) => {
      if (s === null && new URLSearchParams(window.location.search).get('error') !== 'auth' && !justSignedOut()) {
        signIn(returnHere());
        return; // session stays undefined → blank page while the browser navigates
      }
      setSession(s);
    });
  }, []);

  // On a timer, not per page change: each read is recorded in the access log.
  const [failingSyncs, setFailingSyncs] = useState<{ report?: FailingSyncReport; error?: string }>({});
  const loadFailingSyncs = useCallback(
    () =>
      api.listFailingSyncs().then(
        (report) => setFailingSyncs({ report }),
        (e: unknown) => setFailingSyncs({ error: (e as Error).message }),
      ),
    [api],
  );
  useEffect(() => {
    if (authed) void loadFailingSyncs();
  }, [authed, loadFailingSyncs]);
  useAutoRefresh(loadFailingSyncs, { enabled: authed, intervalMs: 5 * 60_000 });

  // The drilled-in segment for the current view (each view carries at most one).
  const openDetail = view === 'tenants' ? openTenant : view === 'scopes' ? openScope : view === 'verticals' ? openVertical : view === 'failures' ? openFailure : undefined;

  // Reflect nav into the URL so a refresh restores it.
  useEffect(() => {
    writeNav(view, openDetail);
  }, [view, openDetail]);

  // Honour browser back/forward.
  useEffect(() => {
    const onPop = () => {
      const n = readNav();
      setFailuresQuery(undefined);
      setView(n.view);
      setOpenTenant(n.tenant);
      setOpenScope(n.scope);
      setOpenVertical(n.vertical);
      setOpenFailure(n.failure);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(undefined), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const load = useCallback(async () => {
    if (!authed) return;
    try {
      // Walked to exhaustion, not one page: everything the console COMPUTES —
      // cascade status, fleet counts, portal links, the bindable-scope dropdown,
      // a deep-linked tenant detail — needs the whole directory, and a silent
      // first page would make those aggregates lie. The list VIEWS page their
      // own tables (use-paged-list.ts); these arrays feed the computations.
      const [ts, ss, hs] = await Promise.all([
        walkAll((p) => api.listTenants(p)),
        walkAll((p) => api.listScopes(p)),
        walkAll((p) => api.listHostnames(p)),
      ]);
      // No batch read for entitlements — one call per tenant. Fine at fleet
      // sizes the console handles today; a real N+1 to revisit if it isn't.
      const keys = await Promise.all(ts.map((t) => api.listEntitlements(t.id)));
      setFleet(
        requestOk({ tenants: ts, scopes: ss, hostnames: hs, entitlements: new Map(ts.map((t, i) => [t.id, keys[i] ?? []])) }),
      );
      setError(undefined);
    } catch (e) {
      setFleet(settleFailure<Fleet>(e));
      setError((e as Error).message);
    }
  }, [api, authed]);

  // A new actor or session is a different question: start over from loading rather than
  // captioning it with the previous answer.
  useEffect(() => {
    setFleet(requestLoading());
    setError(undefined);
    void load();
  }, [load]);

  // Retry from a failed first read goes back to loading, so the button visibly does something.
  const retryFleet = () => {
    setFleet((prev) => (prev.state === 'error' ? requestLoading() : prev));
    void load();
  };

  // Lookups and computations read the answer, or nothing while there is none (slugs fall back
  // to ids). What CLAIMS something about the fleet — the sidebar counts and the Tenants,
  // Scopes and Domains views — waits for `fleet.state === 'ok'` instead.
  const { tenants, scopes, hostnames, entitlements } = valueOr(fleet, NO_FLEET);

  // Keep the directory live without a manual browser reload: refetch when the tab
  // regains focus, plus a slow poll while it stays visible. 60s (not the hook's 30s
  // default) because each load() is a full directory walk plus the per-tenant
  // entitlements N+1 — cheap at today's fleet size, but not something to double.
  useAutoRefresh(load, { enabled: authed, intervalMs: 60_000 });

  // Fetched alongside the directory, but never with it: a control plane with no runtime
  // configured is a normal deployment, so a failure here must not surface as a console-wide
  // error — it costs links, nothing else.
  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    api
      .platformRuntime()
      .then((r) => {
        if (!cancelled) setRuntime(r);
      })
      .catch(() => {
        if (!cancelled) setRuntime(null);
      });
    api
      .platformRetention()
      .then((r) => {
        if (!cancelled) setRetention(r);
      })
      .catch(() => {
        if (!cancelled) setRetention(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, authed]);

  const tenantMap = useMemo(() => new Map(tenants.map((t) => [t.id, t])), [tenants]);
  // D-88 amendment (2026-12-24): the tenants whose payer staff marked not billable, by the plane's one rule.
  const notBilled = useMemo(() => notBilledTenants(tenants, entitlements, new Date().toISOString()), [tenants, entitlements]);
  const notify = useCallback(
    (title: string, detail?: string, status: 'success' | 'danger' = 'success') =>
      setToast({ title, detail, status }),
    [],
  );

  // Held here and not in the Scopes view: a backup can take many minutes, and the operator moves on.
  const scopeRuns = useScopeRun(() => void load());

  const tenantDetail = openTenant ? tenantMap.get(openTenant) : undefined;
  const scopeDetail = view === 'scopes' && openScope ? scopes.find((s) => s.id === openScope) : undefined;

  // Clear whichever drill-in the current view owns — the view-name crumb returns to its list.
  const clearDetail = () => {
    setOpenTenant(undefined);
    setOpenScope(undefined);
    setOpenVertical(undefined);
    setOpenFailure(undefined);
  };

  // -- the search palette ---------------------------------------------------
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [recents, setRecents] = useState<Recent[]>([]);
  // A tab asked for by the palette. Tabs are view state, so the view is remounted on `n` to take it.
  const [tabRequest, setTabRequest] = useState<{ view: ViewKey; tab: string; n: number }>();
  // The apps (verticals): the one list the palette needs that the fleet walk does not carry. Read
  // through the same `listVerticals` the Apps view walks, on the first open and again only once
  // it is old, never per keystroke. Held as a request, so a failed read is shown, not empty.
  const [paletteApps, setPaletteApps] = useState<RequestState<Vertical[]>>(requestLoading);
  // Set when a refresh of apps already shown failed: the answer stays, and this says it may be old.
  const [appsStale, setAppsStale] = useState<string>();
  const [appsTry, setAppsTry] = useState(0);
  const appsReadAt = useRef(0);
  // The walk in flight, so closing and reopening the palette meets it instead of starting a second.
  const appsWalk = useRef<Promise<Vertical[]> | null>(null);
  const paletteAppsNow = useRef(paletteApps);
  paletteAppsNow.current = paletteApps;

  useEffect(() => {
    setPaletteApps(requestLoading());
    setAppsStale(undefined);
    appsReadAt.current = 0;
    appsWalk.current = null;
  }, [api]);

  useEffect(() => {
    if (!paletteOpen || !authed) return;
    if (appsReadAt.current !== 0 && Date.now() - appsReadAt.current < APPS_FRESH_MS) return;
    let cancelled = false;
    const walk = (appsWalk.current ??= walkAll((p) => api.listVerticals(p)).finally(() => {
      appsWalk.current = null;
    }));
    walk.then(
      (list) => {
        if (cancelled) return;
        appsReadAt.current = Date.now();
        setPaletteApps(requestOk(list));
        setAppsStale(undefined);
      },
      (e) => {
        if (cancelled) return;
        setPaletteApps(settleFailure<Vertical[]>(e));
        // An answer already shown is kept (`settleFailure`), so the failure is said beside it.
        if (paletteAppsNow.current.state === 'ok') setAppsStale((e as Error).message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [paletteOpen, authed, api, appsTry]);

  // The assistant: offered only where the plane says it has one, asked when the palette first opens. A
  // plane without one, or a read that failed, offers no row; the next opening asks again.
  const [assistant, setAssistant] = useState(false);
  useEffect(() => setAssistant(false), [api]);
  useEffect(() => {
    if (!paletteOpen || !authed || assistant) return;
    let cancelled = false;
    api.assistantStatus().then(
      (s) => {
        if (!cancelled) setAssistant(s.available);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [paletteOpen, authed, api, assistant]);
  // Read when an answer lands, so the conversation is not started over each time the directory is.
  const placesNow = useRef({ tenants, scopes, apps: valueOr(paletteApps, NO_APPS) });
  placesNow.current = { tenants, scopes, apps: valueOr(paletteApps, NO_APPS) };
  const conversation = useMemo(
    () =>
      new AssistantModel({
        source: askSource(
          (messages, signal) => api.askAssistant(messages, { signal }),
          () => ({ ...placesNow.current, origin: window.location.origin, search: window.location.search }),
        ),
      }),
    [api],
  );

  const openPalette = useCallback(() => {
    setRecents(readRecents());
    setPaletteOpen(true);
  }, []);
  // ⌘K and Ctrl+K, wherever focus is, and the browser's own binding for them is taken over.
  useEffect(() => {
    if (!authed) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteShortcut(e)) return;
      // A modal dialog makes everything outside it inert: a palette opened over one could not be
      // typed into or clicked, and would be waiting, unfocused, when the dialog closed.
      if (modalIsOpen(document)) return;
      e.preventDefault();
      if (!e.repeat) openPalette();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authed, openPalette]);

  // Where a place was opened from, any way it was reached, is what the palette offers as recent.
  useEffect(() => {
    if (tenantDetail) recordRecent({ kind: 'tenant', id: tenantDetail.id, name: tenantDetail.name });
  }, [tenantDetail?.id, tenantDetail?.name]);
  useEffect(() => {
    if (scopeDetail) recordRecent({ kind: 'scope', id: scopeDetail.id, name: scopeHandle(scopeDetail, tenantMap) });
  }, [scopeDetail?.id, scopeDetail && scopeHandle(scopeDetail, tenantMap)]);
  // On opening an app only, not on every later read of the list: the name is the app's own when
  // the list is known, else what an earlier visit stored, and the slug only as a last resort.
  useEffect(() => {
    if (view !== 'verticals' || !openVertical) return;
    const now = paletteAppsNow.current;
    const known = now.state === 'ok' ? now.value.find((v) => v.slug === openVertical)?.name : undefined;
    const earlier = readRecents().find((r) => r.kind === 'app' && r.id === openVertical)?.name;
    recordRecent({ kind: 'app', id: openVertical, name: known ?? earlier ?? openVertical });
  }, [view, openVertical]);

  // A tab the palette asked for belongs to that one visit: leaving the view by any route ends it.
  useEffect(() => {
    setTabRequest((t) => (t && t.view !== view ? undefined : t));
  }, [view]);

  const goTo = (target: PaletteTarget) => {
    setView(target.view);
    setFailuresVertical(undefined);
    setFailuresFingerprint(undefined);
    setFailuresQuery(undefined);
    clearDetail();
    setTabRequest(target.tab ? { view: target.view, tab: target.tab, n: (tabRequest?.n ?? 0) + 1 } : undefined);
    if (target.view === 'tenants') setOpenTenant(target.detail as TenantId | undefined);
    else if (target.view === 'scopes') setOpenScope(target.detail as ScopeId | undefined);
    else if (target.view === 'verticals') setOpenVertical(target.detail);
  };
  const goFromPalette = (item: PaletteItem, { newTab }: { newTab: boolean }) => {
    if (newTab && item.href) window.open(item.href, '_blank', 'noopener,noreferrer');
    else goTo(item.target);
  };
  const tabFor = (v: ViewKey) => (tabRequest?.view === v ? { initialTab: tabRequest.tab, key: tabRequest.n } : { key: 0 });
  const detailCrumb: BreadcrumbItem | undefined = tenantDetail
    ? { label: tenantDetail.slug, mono: true }
    : scopeDetail
      ? { label: scopeHandle(scopeDetail, tenantMap), mono: true }
      : view === 'verticals' && openVertical
        ? { label: openVertical, mono: true }
        : undefined;

  const crumbs: BreadcrumbItem[] = [
    { label: view === 'settings' || view === 'members' ? 'Console' : view === 'failures' || view === 'issues' || view === 'sweeps' || view === 'builder-turns' ? 'Operations' : view === 'connections' || view === 'services' ? 'Health' : 'Fleet' },
    { label: view === 'admin-log' ? 'Admin log' : view === 'builder-turns' ? 'Builder turns' : view[0]!.toUpperCase() + view.slice(1), onClick: clearDetail },
    ...(detailCrumb ? [detailCrumb] : []),
  ];

  // Session mode: checking → blank (also covers the redirect to the IdP); signed out
  // → the login card: the signed-out page after a sign-out, or the retry card on
  // `?error=auth`. (Dev mode keeps session pinned to a placeholder, so it never reaches
  // here without an actor.)
  if (!devMode && session === undefined) {
    return <div style={{ height: '100vh', background: 'var(--surface-page)' }} />;
  }
  if (!devMode && session === null) {
    return <Login />;
  }

  // Dev mode with no actor yet: paste one (the quick co-located path).
  if (devMode && !actor) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', background: 'var(--surface-page)' }}>
        <Card title="Dev actor required" description="The control-plane API refuses any request without one (§4.4).">
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-secondary)', maxWidth: 460, lineHeight: '19px' }}>
            Start the API with <code style={{ fontFamily: 'var(--font-mono)' }}>pnpm --filter @substrat-run/control-plane-api dev</code>{' '}
            and open this console with the actor it prints:
          </p>
          <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            ?actor=&lt;PlatformActorId&gt;
          </code>
          <div style={{ marginTop: 12 }}>
            <Input
              ariaLabel="PlatformActorId"
              mono
              placeholder="Paste the PlatformActorId"
              onEnter={(actor) => setActor(actor.trim())}
              style={{ width: 380 }}
            />
          </div>
        </Card>
      </div>
    );
  }

  return (
    <ConsoleShell
      active={view}
      onSearch={openPalette}
      onNav={(v) => {
        setTabRequest(undefined);
        setView(v);
        setFailuresVertical(undefined);
        setFailuresFingerprint(undefined);
        setFailuresQuery(undefined);
        clearDetail();
      }}
      crumbs={crumbs}
      {...sidebarCounts(fleet)}
      identityLabel={devMode ? undefined : session?.email}
      onSignOut={
        devMode
          ? undefined
          : () => {
              // The recent places are tenant and scope names: not left in this browser for the next person.
              clearRecents();
              signOut();
            }
      }
    >
      {/*
        The support desk, with this staff member already vouched for — the control
        plane signs the claim (`/api/support/identity`) so a question from the console
        arrives attached to a person. Renders nothing here: `widget.js` appends its own
        host to document.body and draws into a shadow root, so it is not laid out by
        the shell and cannot be styled by it. Inside the shell rather than above it
        because that is the signed-in tree — the login and dev-actor cards return
        earlier, and neither has an identity to vouch for.
      */}
      <SupportWidget />

      {paletteOpen && (
        <CommandPalette
          fleet={fleet}
          fleetStale={fleet.state === 'ok' ? error : undefined}
          apps={paletteApps}
          appsStale={appsStale}
          recents={recents}
          search={window.location.search}
          onRetryFleet={retryFleet}
          onRetryApps={() => {
            setPaletteApps((prev) => (prev.state === 'error' ? requestLoading() : prev));
            setAppsTry((n) => n + 1);
          }}
          onGo={goFromPalette}
          onClose={() => setPaletteOpen(false)}
          ask={assistant ? { model: conversation, onOpen: goTo } : null}
        />
      )}

      <FailingSyncs
        report={failingSyncs.report}
        error={failingSyncs.error}
        tenants={tenantMap}
        full={view === 'sweeps'}
        onOpen={() => {
          setView('sweeps');
          clearDetail();
        }}
      />

      {fleet.state === 'error' ? (
        <Card padding={0} style={{ marginBottom: 16 }}>
          <RequestError what="the fleet directory" error={fleet.error} onRetry={retryFleet} />
        </Card>
      ) : (
        error && (
          <Card style={{ marginBottom: 16 }}>
            <span style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>
              Could not refresh the fleet directory; showing the last answer. {error}
            </span>
          </Card>
        )
      )}

      {/* Tenants, Scopes and Domains speak for the whole directory (counts, "No tenants
          yet.", the bindable-scope list), so they draw only an answer. A failed first read
          is the error above, never an empty fleet. */}
      {fleet.state === 'loading' && (view === 'tenants' || view === 'scopes' || view === 'domains' || view === 'regions') && <FleetSkeleton />}

      {fleet.state === 'ok' &&
        view === 'tenants' &&
        (tenantDetail ? (
          <TenantDetail
            // Keyed by id: the palette can go from one tenant straight to another, and what one
            // had typed (a grant, a principal id) must not be carried onto the next.
            key={tenantDetail.id}
            api={api}
            tenant={tenantDetail}
            scopes={scopes.filter((s) => s.tenantId === tenantDetail.id)}
            entitlements={entitlements.get(tenantDetail.id) ?? []}
            retention={retention}
            hostnames={hostnames}
            runtime={runtime}
            provisionedByName={
              tenantDetail.provisionedByTenant ? tenantMap.get(tenantDetail.provisionedByTenant)?.name : undefined
            }
            notBilled={notBilled.get(tenantDetail.id)}
            payerName={(() => {
              const payer = notBilled.get(tenantDetail.id)?.payer;
              return payer && payer !== tenantDetail.id ? tenantMap.get(payer)?.name : undefined;
            })()}
            onOpen={setOpenTenant}
            onBack={() => setOpenTenant(undefined)}
            onChanged={() => void load()}
            onToast={notify}
          />
        ) : (
          <Tenants
            api={api}
            tenants={tenants}
            scopes={scopes}
            entitlements={entitlements}
            notBilled={notBilled}
            retention={retention}
            onOpen={setOpenTenant}
            onChanged={() => void load()}
            onToast={notify}
          />
        ))}

      {fleet.state === 'ok' &&
        view === 'scopes' &&
        (scopeDetail ? (
          <ScopeDetail
            key={scopeDetail.id}
            api={api}
            scope={scopeDetail}
            scopes={scopes}
            tenants={tenantMap}
            hostnames={hostnames}
            runtime={runtime}
            retention={retention}
            runs={scopeRuns}
            onBack={() => setOpenScope(undefined)}
            onChanged={() => void load()}
            onToast={notify}
          />
        ) : (
          <Scopes
            api={api}
            scopes={scopes}
            tenants={tenantMap}
            hostnames={hostnames}
            retention={retention}
            runs={scopeRuns}
            onOpen={setOpenScope}
          />
        ))}
      {fleet.state === 'ok' && view === 'domains' && (
        <Domains
          api={api}
          scopes={scopes}
          tenants={tenantMap}
          hostnames={hostnames}
          onChanged={() => void load()}
          onToast={notify}
        />
      )}
      {view === 'verticals' && (
        <Verticals
          api={api}
          openSlug={openVertical}
          onOpen={setOpenVertical}
          onBack={() => setOpenVertical(undefined)}
          onOpenFailures={(slug) => {
            setFailuresQuery(undefined);
            setFailuresVertical(slug);
            setFailuresFingerprint(undefined);
            setView('failures');
            clearDetail();
          }}
          onToast={notify}
        />
      )}
      {view === 'observability' && <Observability api={api} />}
      {view === 'meters' && (
        <Meters
          api={api}
          tenants={tenantMap}
          notBilled={fleet.state === 'ok' ? notBilled : undefined}
          onOpenTenant={(id) => {
            setView('tenants');
            setOpenTenant(id);
          }}
          onToast={notify}
        />
      )}
      {view === 'admin-log' && <AdminLog api={api} tenants={tenantMap} />}
      {view === 'failures' && (
        <OpsFailures
          key={openFailure}
          api={api}
          tenants={tenantMap}
          initialVertical={failuresVertical}
          initialFingerprint={failuresFingerprint}
          initialQuery={failuresQuery}
          link={openFailure}
          // The address only: clearing the state would remount the view and lose its other filters.
          onLeaveLink={() => window.history.replaceState(null, '', navPath('failures', undefined, window.location.search).url)}
        />
      )}
      {view === 'issues' && (
        <Issues
          api={api}
          onToast={notify}
          onExemplars={(fp) => {
            setFailuresQuery(undefined);
            setFailuresFingerprint(fp);
            setFailuresVertical(undefined);
            setView('failures');
            clearDetail();
          }}
        />
      )}
      {view === 'sweeps' && <SweepRuns api={api} tenants={tenantMap} />}
      {view === 'builder-turns' && <BuilderTurns api={api} tenants={tenantMap} />}
      {view === 'connections' && <ConnectionsHealth api={api} tenants={tenantMap} />}
      {view === 'permissions' && <Permissions {...tabFor('permissions')} api={api} tenants={tenantMap} />}
      {view === 'regions' && fleet.state === 'ok' && (
        <Regions api={api} scopes={scopes} tenants={tenantMap} onToast={notify} />
      )}
      {view === 'members' && <Members api={api} onToast={notify} />}
      {view === 'settings' && <Settings {...tabFor('settings')} api={api} onToast={notify} />}
      {view === 'services' && (
        <Services
          api={api}
          onOpenConnections={() => {
            setView('connections');
            clearDetail();
          }}
          onOpenSweeps={() => {
            setView('sweeps');
            clearDetail();
          }}
          onOpenObservability={() => {
            setView('observability');
            clearDetail();
          }}
          onOpenVerticals={() => {
            setView('verticals');
            clearDetail();
          }}
          onOpenFailures={(q) => {
            setFailuresQuery(q);
            setFailuresVertical(undefined);
            setFailuresFingerprint(undefined);
            setView('failures');
            clearDetail();
          }}
          onOpenScope={(id) => {
            setView('scopes');
            setOpenScope(id);
          }}
        />
      )}

      <ScopeRunPanel runs={scopeRuns} tenants={tenantMap} />

      {toast && (
        <div className={scopeRuns.run ? 'action-toast beside-run' : 'action-toast'}>
          <Toast status={toast.status} title={toast.title} detail={toast.detail} style={{ maxWidth: '100%', overflowWrap: 'anywhere' }} />
        </div>
      )}
    </ConsoleShell>
  );
}
