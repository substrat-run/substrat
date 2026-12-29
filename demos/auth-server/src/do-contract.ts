/**
 * The issuer DO's callable contract, split from the class so the HTTP layer (`app.ts`)
 * and node tests can depend on the SHAPE without importing `cloudflare:workers`
 * (`auth-do.ts` is worker-build-only). The class implements this; the app only ever
 * holds a stub.
 */

/** Instance metadata the platform records at provision (K-31, hosted mode). */
export interface InstanceMeta {
  tenantId: string;
  scopeId: string;
  slug: string;
  name: string;
}

/** One delivered config entry — a declared env-spec key and its per-instance value. */
export interface ConfigEntry {
  key: string;
  value: string;
}

/** Public status used to select the initial screen. */
export interface IssuerState {
  needsSetup: boolean;
  signupEnabled: boolean;
  /**
   * The upstream providers the login screen may offer — id and label, nothing else. A
   * signed-out visitor learns only what pressing the button would tell them anyway, and a
   * disabled row is simply absent.
   */
  providers: { id: string; label: string }[];
}

/**
 * A preview-client verb's answer across the DO boundary (#1704). A refusal is a value, not a
 * throw: an error crossing a Durable Object RPC keeps its message and loses everything else,
 * and the route needs the status to answer with.
 */
export type PreviewClientOutcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 409; error: string };

/**
 * A rewind verb's answer (`rewind-door.ts`): a value for the reason `PreviewClientOutcome` gives. A 4xx
 * changed nothing, and the control plane writes its log row by that. Never a 501, which means a build from before these.
 */
export type IssuerRewindOutcome<T> = { ok: true; value: T } | { ok: false; status: 403 | 409 | 503; error: string };

/** What every door of a closed issuer throws. The routes answer 503 for it: an RPC error keeps only its message. */
export const ISSUER_CLOSED = 'this issuer is closed while it is taken back to an earlier point';

/** The DO's callable surface (avoids leaking the full class type through the binding). */
export type AuthServerStub = {
  fetch(request: Request): Promise<Response>;
  issuerState(): Promise<IssuerState>;
  provisionInstance(meta: InstanceMeta, config?: ConfigEntry[], installer?: string): Promise<void>;
  /**
   * Wake this issuer and report what `provisionInstance` recorded for it — `null` when it
   * never was (#1660). Writes nothing: a reconcile carries no slug or name to record.
   */
  reconcileInstance(): Promise<InstanceMeta | null>;
  /**
   * `socialRelayRefused`: why a `substrat:social-relay` entry was not applied (`social-relay.ts`) —
   * no secret held, a held secret rotated out, or a delivered one older than the held one. Null
   * when it was applied, or there was none.
   */
  setInstanceConfig(entries: ConfigEntry[], installer?: string): Promise<{ socialRelayRefused: import('./social-relay.js').SocialRelayRefusal | null }>;
  /** §5.4 admin-query reads (the dashboard Data tab); secrets are redacted inside the DO. */
  introspectTables(): Promise<import('@substrat-run/contracts').ScopeTable[]>;
  introspectTable(
    table: string,
    limit: number,
    offset: number,
  ): Promise<import('@substrat-run/contracts').ScopeTablePage>;
  /** The full-fidelity dump (#590) — deliberately UNredacted; the control plane is the gate. */
  exportDump(): Promise<import('@substrat-run/contracts').ScopeDumpTable[]>;
  /** Wipe this issuer's storage irreversibly (#590) — the reap/rebind half. */
  destroyStorage(): Promise<void>;
  /** A preview's own client (#1704) — check, mint, retire; each refuses another tenant's call. */
  checkPreviewClient(
    input: import('@substrat-run/contracts').PreviewClientCheck,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').PreviewClientClaim>>;
  mintPreviewClient(
    input: import('@substrat-run/contracts').PreviewClientMint,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').MintedPreviewClient>>;
  retirePreviewClients(
    input: import('@substrat-run/contracts').PreviewClientRetire,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').RetiredPreviewClients>>;
  /** An app's machine client (#3134) — ensure, remove; each refuses another tenant's call. */
  ensureMachineClient(
    input: import('@substrat-run/contracts').MachineClientEnsure,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').EnsuredMachineClient>>;
  pauseMachineClient(
    input: import('@substrat-run/contracts').MachineClientPause,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').PausedMachineClient>>;
  removeMachineClient(
    input: import('@substrat-run/contracts').MachineClientRemove,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').RemovedMachineClient>>;
  /** A managed tenant's sign-in client (#3261) — ensure, remove; each refuses another tenant's call. */
  ensureManagedClient(
    input: import('@substrat-run/contracts').ManagedClientEnsure,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').EnsuredManagedClient>>;
  pauseManagedClient(
    input: import('@substrat-run/contracts').ManagedClientPause,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').PausedManagedClient>>;
  removeManagedClient(
    input: import('@substrat-run/contracts').ManagedClientRemove,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').RemovedManagedClient>>;
  /** The studio's sign-in client for one tenant (D-94) — ensure, remove; each refuses another tenant's call. */
  ensureStudioClient(
    input: import('@substrat-run/contracts').StudioClientEnsure,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').EnsuredManagedClient>>;
  removeStudioClient(
    input: import('@substrat-run/contracts').StudioClientRemove,
  ): Promise<PreviewClientOutcome<import('@substrat-run/contracts').RemovedStudioClient>>;
  /** Going back to an earlier point (`rewind-door.ts`), for the platform's staff alone. */
  rewindState(at: import('@substrat-run/contracts').IssuerRewindAddress): Promise<IssuerRewindOutcome<import('@substrat-run/contracts').IssuerRewindState>>;
  rewindCheck(input: import('@substrat-run/contracts').IssuerRewindCheck): Promise<IssuerRewindOutcome<import('@substrat-run/contracts').IssuerPoint>>;
  rewindPoint(input: import('@substrat-run/contracts').IssuerPointTake): Promise<IssuerRewindOutcome<import('@substrat-run/contracts').IssuerPoint>>;
  rewindStart(input: import('@substrat-run/contracts').IssuerRewindStart): Promise<IssuerRewindOutcome<import('@substrat-run/contracts').IssuerRewindStarted>>;
  rewindSettle(input: import('@substrat-run/contracts').IssuerRewindSettle): Promise<IssuerRewindOutcome<import('@substrat-run/contracts').IssuerRewindSettled>>;
  rewindEnd(at: import('@substrat-run/contracts').IssuerRewindAddress): Promise<IssuerRewindOutcome<import('@substrat-run/contracts').IssuerRewindEnded>>;
  /**
   * Platform sign-in's self-heal (#1544, `social-relay-heal.ts`): claim an automatic attempt —
   * null when this install cannot ask, or asked inside the interval — and record what it came to,
   * under the claim's `attempt` (dropped once a newer attempt has been claimed).
   * Called by the worker only after the admin API answered the Connections read.
   */
  claimSocialRelayHeal(): Promise<import('./social-relay-heal.js').HealClaim | null>;
  recordSocialRelayHeal(attempt: string, result: import('./social-relay-heal.js').HealResult): Promise<void>;
  /**
   * The platform's drain over the issuer's intent journal (#3374, `platform-requests.ts`). Each
   * answers `null` for a `(tenant, scope)` that is not the instance provisioned here.
   */
  /** #3695: `broker` is the delivery mode the drain told on the read; the issuer keeps it. */
  listPlatformRequests(
    tenantId: string,
    scopeId: string,
    broker?: { mode: import('./broker-handoff.js').ToldDeliveryMode; environment?: string; issuerMail?: true },
  ): Promise<unknown[] | { rows: unknown[]; liveAfter: string } | null>;
  listPlatformRequestHistory(
    tenantId: string,
    scopeId: string,
    filter: { kind?: string; status?: 'pending' | 'done' | 'failed'; limit?: number },
  ): Promise<unknown[] | null>;
  /** K-74: the delivery mode this issuer holds, read without telling it anything. */
  deliveryModeState(tenantId: string, scopeId: string): Promise<import('@substrat-run/contracts').IssuerDeliveryModeState | null>;
  settlePlatformRequest(
    tenantId: string,
    scopeId: string,
    id: string,
    outcome: import('./platform-requests.js').IssuerSettle,
  ): Promise<boolean | null>;
};

/** The verified subject behind a session, as the `/__session` probe returns it. */
export interface SessionSubject {
  sub: string;
  email: string | null;
  name: string | null;
  role: string | null;
}
