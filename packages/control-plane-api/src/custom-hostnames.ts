/**
 * The Cloudflare-for-SaaS custom-hostname provisioner (#305, control-plane.md §4.7).
 *
 * Binding a custom domain to a surface is not a status flip — it is DNS validation and
 * certificate issuance, which take time and can fail (routing.ts `hostnameStatus`). This
 * module is the seam that actually asks Cloudflare: `create` registers a custom hostname
 * and returns the DNS records the tenant must publish; `check` polls its validation +
 * cert state. Both map Cloudflare's many internal states onto the four the platform
 * exposes (`pending`/`verifying`/`active`/`failed`).
 *
 * It is pure web-standard `fetch` + JSON — no Cloudflare SDK, no node built-ins — so it
 * runs unchanged in a Worker (the control plane holds the token as a secret) or in node
 * (tests, a dev server). It is INJECTED into `createControlPlaneApi` exactly like
 * `createWfpUploader`, so this package holds no Cloudflare credential and the builder
 * never holds one (D-34). Absent ⇒ the bind route records the row `pending` and issuance
 * simply does not run (a self-host / dev environment with no CF-for-SaaS zone).
 */
import type {
  DnsRecord,
  HostnameBinding,
  HostnameStatus,
  PlatformActorId,
  ScopeId,
  ScopeStatus,
  TenantId,
} from '@substrat-run/contracts';
import { UNREADABLE_SCOPE_ROWS_NAMED, type HostnameUnbindOutcome } from '@substrat-run/kernel';
import { getRegistrableDomain, isPublicSuffix, normalizeHost } from '@substrat-run/psl';

/**
 * The subset of `fetch` this module uses — DOM-typed, injectable for tests. Deliberately
 * NOT the kernel's `FetchLike`: a real `fetch` is not assignable to that under strict
 * TypeScript (see `globalFetch`), and a caller injecting a DOM-typed fetch here must not
 * need a cast. The bound global below IS this type, with no conversion.
 */
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** The normalized result of an issuance step — what the control plane persists. */
export interface CustomHostnameIssuance {
  /** Cloudflare's custom-hostname id (`ch_…` / a uuid). The handle a later poll needs. */
  customHostnameId: string;
  /** Mapped onto the platform's four states; never `pending` (create/poll has run). */
  status: Extract<HostnameStatus, 'verifying' | 'active' | 'failed'>;
  /** A human reason when `failed` (Cloudflare's verification errors), else null. */
  note: string | null;
  /** The DNS records the tenant must publish (routing CNAME + any DCV TXT). */
  records: DnsRecord[];
}

export interface CustomHostnameProvisioner {
  /**
   * Register a custom hostname for issuance. Idempotent per name: when the zone already
   * holds one, that object is adopted and its current state returned.
   */
  create(hostname: string): Promise<CustomHostnameIssuance>;
  /** Poll a registered custom hostname's validation + certificate state. */
  check(customHostnameId: string): Promise<CustomHostnameIssuance>;
  /** Delete the Cloudflare custom hostname — the inverse of `create`, for an unbind. */
  remove(customHostnameId: string): Promise<void>;
}

export interface CustomHostnameProvisionerOptions {
  /** The Cloudflare zone (the tenant-apps zone, e.g. the `substrat.run` zone) id. */
  zoneId: string;
  /** A Cloudflare API token with SSL/custom-hostname write on the zone. Platform-held. */
  apiToken: string;
  /**
   * The CNAME value a tenant points their custom domain at — the SaaS fallback ingress
   * (e.g. `edge.substrat.run`). Surfaced verbatim as the routing record so the tenant
   * knows where to point DNS.
   */
  routingTarget: string;
  /**
   * DCV method. `txt` (default) validates via a TXT record and works before the domain
   * resolves; `http` validates by serving a token over the routing CNAME, so it needs
   * the CNAME live first. TXT is the safer default for a self-serve flow.
   */
  sslMethod?: 'txt' | 'http';
  /** Injectable fetch (defaults to the runtime `fetch`) — tests pass a stub. */
  fetch?: FetchFn;
}

/** Cloudflare's custom-hostname result shape (only the fields we read). */
interface CfCustomHostname {
  id: string;
  hostname: string;
  status?: string; // pending | pending_validation | active | blocked | moved | deleted | …
  verification_errors?: string[];
  ownership_verification?: { type?: string; name?: string; value?: string };
  ssl?: {
    status?: string; // initializing | pending_validation | pending_issuance | active | …
    validation_errors?: { message?: string }[];
    validation_records?: {
      txt_name?: string;
      txt_value?: string;
      status?: string;
    }[];
  };
}

interface CfEnvelope<T> {
  success: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
}

/**
 * Is `hostname` a custom domain (one the platform issues a cert for), or a platform
 * mint that rides the wildcard? A platform mint is a hostname AT or UNDER one of the
 * platform's base domains (`substrat.run`, `global.substrat.run`, …). Everything else
 * is custom and walks the Cloudflare-for-SaaS issuance lifecycle.
 */
export function isCustomHostname(hostname: string, platformBaseDomains: string[]): boolean {
  const h = normalizeHost(hostname);
  return !platformBaseDomains.some((base) => {
    const b = normalizeHost(base);
    return h === b || h.endsWith(`.${b}`);
  });
}

/**
 * The registrable-suffix guard at bind time (#305, D-35): a custom hostname must be a
 * real registrable domain or a name under one — never a bare public suffix (`com`,
 * `co.uk`, `pages.dev`) that a tenant cannot own and whose cookie would span every
 * tenant beneath it. Returns an error message to reject with, or null when bindable.
 * Platform mints skip this (they are the platform's own registrable domain by
 * construction). Uses the vendored PSL, so `co.uk` is caught where a label-count check
 * would wave it through.
 */
export function validateBindableHostname(hostname: string): string | null {
  const h = normalizeHost(hostname);
  if (!h || !h.includes('.')) return `'${hostname}' is not a fully-qualified domain`;
  if (isPublicSuffix(h)) return `'${hostname}' is a public suffix — a cookie on it would span tenants`;
  if (getRegistrableDomain(h) === null) return `'${hostname}' has no registrable domain`;
  return null;
}

/** Bound a possibly-large upstream error body before it rides inside a thrown Error. */
function clip(body: string, max = 1000): string {
  return body.length <= max ? body : `${body.slice(0, max)} … [truncated, ${body.length - max} chars omitted]`;
}

/**
 * Map Cloudflare's hostname + SSL states onto the platform's four. The rule of thumb:
 * anything mid-flight (validation/issuance/deployment/initializing) is `verifying`; a
 * terminal bad state (blocked/moved/timed-out/expired, or explicit errors) is `failed`;
 * both hostname and cert `active` is `active`. Unknown strings default to `verifying`
 * rather than `failed` — a state we do not recognise is more likely new-than-broken, and
 * a stuck `verifying` is visible in the UI without falsely declaring a domain dead.
 */
export function mapCfStatus(ch: CfCustomHostname): {
  status: CustomHostnameIssuance['status'];
  note: string | null;
} {
  const host = (ch.status ?? '').toLowerCase();
  const ssl = (ch.ssl?.status ?? '').toLowerCase();
  const errors = [
    ...(ch.verification_errors ?? []),
    ...(ch.ssl?.validation_errors ?? []).map((e) => e?.message).filter((m): m is string => !!m),
  ];

  const FAILED_HOST = new Set(['blocked', 'moved', 'deleted']);
  const FAILED_SSL = new Set(['validation_timed_out', 'expired', 'deleted', 'deactivating']);
  if (FAILED_HOST.has(host) || FAILED_SSL.has(ssl)) {
    return { status: 'failed', note: errors.join('; ') || `cloudflare state: ${host || '?'}/${ssl || '?'}` };
  }
  if (host === 'active' && ssl === 'active') return { status: 'active', note: null };
  // Everything else is in flight. Surface any errors as a note without failing — a
  // transient validation error clears on the next poll.
  return { status: 'verifying', note: errors.join('; ') || null };
}

/** Extract the DNS records the tenant must publish from a CF custom-hostname result. */
export function extractRecords(ch: CfCustomHostname, routingTarget: string): DnsRecord[] {
  const records: DnsRecord[] = [
    // The routing CNAME — always needed, present from creation. Name is the full
    // hostname so a DNS UI can take it verbatim regardless of the tenant's zone apex.
    { type: 'hostname', name: ch.hostname, value: routingTarget, status: ch.status ?? null },
  ];
  // DCV TXT records (TXT method, or ownership verification). Deduped by name.
  const seen = new Set<string>();
  for (const r of ch.ssl?.validation_records ?? []) {
    if (r.txt_name && r.txt_value && !seen.has(r.txt_name)) {
      seen.add(r.txt_name);
      records.push({ type: 'txt', name: r.txt_name, value: r.txt_value, status: r.status ?? null });
    }
  }
  const ov = ch.ownership_verification;
  if (ov?.type === 'txt' && ov.name && ov.value && !seen.has(ov.name)) {
    records.push({ type: 'txt', name: ov.name, value: ov.value, status: null });
  }
  return records;
}

export function createCustomHostnameProvisioner(
  opts: CustomHostnameProvisionerOptions,
): CustomHostnameProvisioner {
  const fetchFn: FetchFn = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const base = `https://api.cloudflare.com/client/v4/zones/${opts.zoneId}/custom_hostnames`;
  const auth = { authorization: `Bearer ${opts.apiToken}` };

  const toIssuance = (ch: CfCustomHostname): CustomHostnameIssuance => {
    const { status, note } = mapCfStatus(ch);
    return { customHostnameId: ch.id, status, note, records: extractRecords(ch, opts.routingTarget) };
  };

  const readEnvelope = async (res: Response, what: string): Promise<CfCustomHostname> => {
    const text = await res.text().catch(() => '');
    let env: CfEnvelope<CfCustomHostname> | undefined;
    try {
      env = text ? (JSON.parse(text) as CfEnvelope<CfCustomHostname>) : undefined;
    } catch {
      // Non-JSON upstream body — fall through to the status-based error below.
    }
    if (!res.ok || !env?.success || !env.result) {
      const msg = env?.errors?.map((e) => e.message).filter(Boolean).join('; ') || clip(text);
      // An auth failure here is a PLATFORM misconfiguration, not the tenant's DNS: the
      // token works for other CF APIs but lacks the custom-hostname permission. Say so —
      // "Authentication error" alone reads as the tenant's problem and sends them to
      // their DNS provider instead of the operator to the token settings.
      const hint =
        res.status === 401 || res.status === 403
          ? " — the platform's Cloudflare API token lacks 'SSL and Certificates: Edit' on the SaaS zone (secrets/platform.<env>.env CF_API_TOKEN; a just-edited token can take a few minutes to propagate); not a DNS problem on the domain"
          : '';
      throw new Error(`Cloudflare ${what} failed (${res.status}): ${msg || 'unknown error'}${hint}`);
    }
    return env.result;
  };

  /**
   * The zone's custom hostname for exactly `name`, or null. Cloudflare's `hostname` filter
   * is an exact match, but the result is compared again so a looser upstream filter can
   * never hand back a neighbour's object.
   */
  const findByName = async (name: string): Promise<CfCustomHostname | null> => {
    const res = await fetchFn(`${base}?hostname=${encodeURIComponent(name)}`, { headers: auth });
    if (!res.ok) return null;
    const env = (await res.json().catch(() => undefined)) as CfEnvelope<CfCustomHostname[]> | undefined;
    return env?.result?.find((ch) => ch.hostname.toLowerCase() === name) ?? null;
  };

  return {
    async create(hostname) {
      const name = hostname.toLowerCase();
      const res = await fetchFn(base, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          hostname: name,
          ssl: { method: opts.sslMethod ?? 'txt', type: 'dv', settings: { min_tls_version: '1.2' } },
        }),
      });
      // 409: the zone already holds this name. The object is ours — the SaaS zone is the
      // control plane's own, and a binding row is unique per hostname, so nothing else
      // can be counting on it — most often left behind by an unbind whose best-effort
      // delete failed. Adopt it rather than fail: refusing would strand the row `failed`
      // with no id, and every "Check again" and every sweep would POST into the same 409.
      if (res.status === 409) {
        const existing = await findByName(name);
        if (existing) return toIssuance(existing);
      }
      return toIssuance(await readEnvelope(res, 'custom-hostname create'));
    },

    async check(customHostnameId) {
      const res = await fetchFn(`${base}/${encodeURIComponent(customHostnameId)}`, { headers: auth });
      return toIssuance(await readEnvelope(res, 'custom-hostname check'));
    },

    async remove(customHostnameId) {
      const res = await fetchFn(`${base}/${encodeURIComponent(customHostnameId)}`, {
        method: 'DELETE',
        headers: auth,
      });
      // A 404 means it is already gone — the DELETE is idempotent, like unbindHostname.
      if (!res.ok && res.status !== 404) {
        const text = await res.text().catch(() => '');
        throw new Error(`Cloudflare custom-hostname delete failed (${res.status}): ${clip(text)}`);
      }
    },
  };
}

/** The narrow admin surface the reconcile pass needs — a slice of `HostAdmin`. */
export interface HostnameReconcileAdmin {
  /** Unfiltered = the whole map. Called adapter-side, where an omitted limit means everything. */
  listHostnames(
    actor: PlatformActorId,
    filter?: { status?: HostnameStatus; tenantId?: TenantId },
  ): Promise<HostnameBinding[]>;
  setHostnameIssuance(
    actor: PlatformActorId,
    hostname: string,
    fields: {
      status: HostnameStatus;
      note?: string | null;
      customHostnameId?: string | null;
      validationRecords: DnsRecord[];
    },
  ): Promise<void>;
  /** The dead-scope set for the orphan pass — only `id` is read off each row. */
  listScopes(
    actor: PlatformActorId,
    filter?: { status?: ScopeStatus | ScopeStatus[] },
  ): Promise<Array<{ id: ScopeId }>>;
  /**
   * The same read, naming a row that does not read as a scope instead of failing the list
   * (`HostAdmin.listScopesReadable`). Used when the host has it, so one such row cannot stop the
   * pass; a host without it is read through `listScopes`.
   */
  listScopesReadable?(
    actor: PlatformActorId,
    filter?: { tenantId?: TenantId; status?: ScopeStatus | ScopeStatus[] },
  ): Promise<{ scopes: Array<{ id: ScopeId }>; unreadable: Array<{ scopeId: string; tenantId: string; fields: string[] }> }>;
  /** A held name answers `'kept'` and stays (`hostnameIsHeld`). */
  unbindHostname(actor: PlatformActorId, hostname: string): Promise<HostnameUnbindOutcome | void>;
}

export interface ReconcileHostnamesResult {
  /** Rows polled this pass (status `verifying` with a CF id). */
  polled: number;
  /** Rows that reached `active` this pass. */
  activated: number;
  /** Rows that moved to `failed` this pass. */
  failed: number;
  /** Custom rows (`pending`, or `failed` with no CF id) for which a CF create was (re)attempted. */
  created: number;
  /**
   * K-69 (#3540): custom rows with an issuance step owed, handed to their tenant's alarm instead of
   * stepped here (`handOver`). Always 0 without it.
   */
  handedOver: number;
  /** Platform mints found off-`active` (issuance relics, #423) and flipped back. */
  healed: number;
  /**
   * K-69 (#3540): platform mints owed the heal, handed to their tenant's alarm instead of healed
   * here (`handOverHeals`). Always 0 without it.
   */
  healsHandedOver: number;
  /** Rows unbound because their scope is archived/reaped — a hostname must not outlive its app. */
  orphaned: number;
  /** Per-hostname errors — one bad row never sinks the pass. */
  errors: { hostname: string; error: string }[];
  /**
   * Archived/reaped directory rows that do not read as a scope, by their ids and the names of the
   * fields that failed, once per pass, at most `UNREADABLE_SCOPE_ROWS_NAMED` (the sweep's cap).
   * Each still counts as dead (the read matched it on its status), so its hostnames are orphaned
   * like any other's.
   */
  unreadableScopes: { scopeId: string; tenantId: string; fields: string[] }[];
  /** How many more such rows there were beyond the ones named; 0 when every one is named. */
  unreadableScopesUnnamed: number;
}

/** The scope statuses past which a hostname serves nothing — its rows are orphans. */
const DEAD_SCOPE_STATUSES: ScopeStatus[] = ['archiving', 'archived', 'reaped'];

/**
 * The issuance step a row is owed (#305, §4.7), or null when it is owed none:
 * - `poll`: a custom domain `verifying` with a CF id: ask Cloudflare where validation stands;
 * - `create`: a custom domain `pending`, or `failed` with no CF id: a create that never landed,
 *   asked again. `failed` WITH an id is a real validation verdict, re-checked only by an explicit verify.
 *
 * A platform mint is owed none: it rides the wildcard, and an off-`active` one is the heal's (#423).
 * The one rule the pass and the tenant's alarm (K-69, #3540) both apply.
 */
export function hostnameIssuanceStep(
  h: Pick<HostnameBinding, 'hostname' | 'status' | 'customHostnameId'>,
  isCustom: (hostname: string) => boolean,
): 'poll' | 'create' | null {
  if (!isCustom(h.hostname)) return null;
  if (h.status === 'verifying') return h.customHostnameId ? 'poll' : null;
  if ((h.status === 'pending' || h.status === 'failed') && !h.customHostnameId) return 'create';
  return null;
}

/** How soon a tenant's alarm first looks at a custom domain whose issuance a write left in flight (K-69, #3540). */
export const HOSTNAME_ISSUANCE_FIRST_LOOK_MS = 60_000;

/**
 * How long a tenant's alarm waits between two looks at one domain still in flight: the quarter hour
 * the pass polled every `verifying` row at, so moving the poll to the alarm changes no tenant's wait.
 */
export const HOSTNAME_ISSUANCE_POLL_MS = 15 * 60_000;

export interface HostnameIssuanceDeps {
  admin: Pick<HostnameReconcileAdmin, 'setHostnameIssuance'>;
  actor: PlatformActorId;
  provisioner: CustomHostnameProvisioner;
  /** As `reconcilePendingHostnames`' `onActivated`: told after the row is written; its failure is swallowed. */
  onActivated?: (row: { hostname: string; tenantId: string; scopeId: string; verticalSlug: string | null }) => Promise<void>;
}

/**
 * Take one issuance step for one row and record what Cloudflare answered: the status the row now
 * holds. A throw (Cloudflare, or the write) leaves the row as it was, for the caller to retry.
 */
export async function stepHostnameIssuance(
  deps: HostnameIssuanceDeps,
  h: HostnameBinding,
  step: 'poll' | 'create',
): Promise<HostnameStatus> {
  let status: HostnameStatus;
  if (step === 'poll') {
    const r = await deps.provisioner.check(h.customHostnameId!);
    await deps.admin.setHostnameIssuance(deps.actor, h.hostname, { status: r.status, note: r.note, validationRecords: r.records });
    status = r.status;
  } else {
    const r = await deps.provisioner.create(h.hostname);
    await deps.admin.setHostnameIssuance(deps.actor, h.hostname, {
      status: r.status,
      note: r.note,
      customHostnameId: r.customHostnameId,
      validationRecords: r.records,
    });
    status = r.status;
  }
  if (status === 'active' && deps.onActivated) await deps.onActivated(h).catch(() => {});
  return status;
}

/** Unbind a hostname whose scope is dead: its Cloudflare object first (best-effort), then the row. */
async function unbindOrphanHostname(
  deps: { admin: Pick<HostnameReconcileAdmin, 'unbindHostname'>; actor: PlatformActorId; provisioner: Pick<CustomHostnameProvisioner, 'remove'> },
  h: Pick<HostnameBinding, 'hostname' | 'customHostnameId'>,
): Promise<HostnameUnbindOutcome | void> {
  if (h.customHostnameId) await deps.provisioner.remove(h.customHostnameId).catch(() => {});
  return deps.admin.unbindHostname(deps.actor, h.hostname);
}

type HostnameScopeRead = Pick<HostnameReconcileAdmin, 'listScopesReadable'> & {
  getScopeRecord(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<{ status: ScopeStatus } | undefined>;
};

/**
 * Whether a hostname's scope is dead, for one run of a tenant's alarm, or null when there is no such
 * scope. A row that does not read as a scope is judged by its status alone, as the pass judges it
 * (`listScopesReadable`): thrown on, its hostnames would be retried for good and never unbound.
 */
async function hostnameScopeDead(
  admin: HostnameScopeRead,
  actor: PlatformActorId,
  h: Pick<HostnameBinding, 'tenantId' | 'scopeId'>,
): Promise<boolean | null> {
  try {
    const scope = await admin.getScopeRecord(actor, h.tenantId, h.scopeId);
    return scope ? DEAD_SCOPE_STATUSES.includes(scope.status) : null;
  } catch (err) {
    if (!admin.listScopesReadable) throw err;
    const dead = await admin.listScopesReadable(actor, { tenantId: h.tenantId, status: DEAD_SCOPE_STATUSES });
    return dead.unreadable.some((u) => u.scopeId === h.scopeId) || dead.scopes.some((x) => x.id === h.scopeId);
  }
}

/**
 * K-69 (#3540): one run of a tenant's alarm for one hostname. Re-reads the row and its scope and
 * judges them as the pass would, so a row armed for work that is no longer owed (activated, unbound,
 * rebound to a platform name, its app deleted) does nothing. Answers `done`, or when to look again:
 * a domain still in flight is looked at every {@link HOSTNAME_ISSUANCE_POLL_MS}. A throw is the
 * caller's retry. A row whose scope is dead is an orphan, custom or platform alike, and is unbound. An
 * archived app's kept platform address (`hostnameIsHeld`) is not listed, so never judged here.
 */
export async function runHostnameIssuance(
  deps: HostnameIssuanceDeps & {
    admin: Pick<HostnameReconcileAdmin, 'setHostnameIssuance' | 'listHostnames' | 'unbindHostname'> & HostnameScopeRead;
    isCustom: (hostname: string) => boolean;
    now?: () => number;
  },
  tenantId: TenantId,
  hostname: string,
): Promise<'done' | { at: number }> {
  const rows = await deps.admin.listHostnames(deps.actor, { tenantId });
  const h = rows.find((r) => r.hostname === hostname);
  if (!h) return 'done';
  const dead = await hostnameScopeDead(deps.admin, deps.actor, h);
  if (dead === null) return 'done';
  if (dead) {
    await unbindOrphanHostname(deps, h);
    return 'done';
  }
  const step = hostnameIssuanceStep(h, deps.isCustom);
  if (step === null) return 'done';
  const status = await stepHostnameIssuance(deps, h, step);
  const now = (deps.now ?? Date.now)();
  // The row as it stands now decides whether more is owed: a create that landed is `verifying`
  // with an id, and is first polled a minute later rather than a quarter hour.
  // A poll that found `failed` is Cloudflare's verdict: nothing more is owed until an explicit verify.
  if (status === 'active' || (step === 'poll' && status === 'failed')) return 'done';
  if (step === 'create' && status === 'verifying') return { at: now + HOSTNAME_ISSUANCE_FIRST_LOOK_MS };
  return { at: now + HOSTNAME_ISSUANCE_POLL_MS };
}

/**
 * Whether a row is owed the platform-mint heal (#423): a platform hostname rides the wildcard cert
 * and is `active` from bind, so one found in any other status is a relic (a deployment whose
 * PLATFORM_BASE_DOMAINS was unset gave it custom issuance) or a status written by hand. The one rule
 * the pass and the tenant's alarm (K-69, #3540) both apply.
 */
export function platformHostnameHealOwed(
  h: Pick<HostnameBinding, 'hostname' | 'status'>,
  isCustom: (hostname: string) => boolean,
): boolean {
  return !isCustom(h.hostname) && h.status !== 'active';
}

export interface PlatformHostnameHealDeps {
  admin: Pick<HostnameReconcileAdmin, 'setHostnameIssuance'>;
  actor: PlatformActorId;
  /** Releases a relic's Cloudflare object, best-effort. Absent, the object is left (a nuisance, not a hazard). */
  provisioner?: Pick<CustomHostnameProvisioner, 'remove'>;
}

/**
 * Heal one platform mint in place: release its Cloudflare object (best-effort: a leak is a nuisance,
 * not a routing hazard), clear the issuance relics and flip it `active`. A throw from the write
 * leaves the row as it was, for the caller to retry.
 */
export async function healPlatformHostname(
  deps: PlatformHostnameHealDeps,
  h: Pick<HostnameBinding, 'hostname' | 'customHostnameId'>,
): Promise<void> {
  if (h.customHostnameId && deps.provisioner) await deps.provisioner.remove(h.customHostnameId).catch(() => {});
  await deps.admin.setHostnameIssuance(deps.actor, h.hostname, {
    status: 'active',
    note: null,
    customHostnameId: null,
    validationRecords: [],
  });
}

/**
 * K-69 (#3540): one run of a tenant's alarm for one platform mint's heal. Re-reads the row and its
 * scope and judges them as the pass would, so a row armed for a heal that is no longer owed (already
 * `active`, unbound, a custom domain after a base-domain change) does nothing. A row whose scope is
 * dead is left to the orphan unbind, as the pass leaves it. Always `done`: a heal is one
 * write, and a throw is the caller's retry.
 */
export async function runPlatformHostnameHeal(
  deps: PlatformHostnameHealDeps & {
    admin: Pick<HostnameReconcileAdmin, 'setHostnameIssuance' | 'listHostnames'> & HostnameScopeRead;
    isCustom: (hostname: string) => boolean;
  },
  tenantId: TenantId,
  hostname: string,
): Promise<'done'> {
  const rows = await deps.admin.listHostnames(deps.actor, { tenantId });
  const h = rows.find((r) => r.hostname === hostname);
  if (!h || !platformHostnameHealOwed(h, deps.isCustom)) return 'done';
  if ((await hostnameScopeDead(deps.admin, deps.actor, h)) !== false) return 'done';
  await healPlatformHostname(deps, h);
  return 'done';
}

/**
 * One reconcile pass over the hostname map (#305, §4.7). It opens with an ORPHAN pass:
 * any row — whatever its status — whose scope is archived/reaped is unbound (CF object
 * released first, same sequence as the manual DELETE /hostnames route). Deleting an app
 * archives its scope, and without this pass its hostnames lingered on the Domains page
 * forever — worse, the heal below would flip them back to `active`.
 *
 * The live rows then split two ways:
 *
 *   - `verifying` with a CF id — poll Cloudflare and persist the new status/records; a
 *     `verifying → active` here is the automated flip that replaces the old manual one.
 *   - `pending` OR `failed` with NO CF id but a custom hostname — a create that never
 *     landed (the bind route failed transiently, ran before a provisioner was configured,
 *     or hit a misconfigured credential and was recorded `failed`). Retry the create so
 *     the row self-heals once the cause is fixed, instead of waiting on a human click.
 *
 * With `handOver` (K-69, #3540) the two steps and the orphan unbind are the tenant's alarm's, and
 * this pass only hands the rows owed one over. With `handOverHeals` the platform-mint heal is too, on its own switch.
 *
 * `isCustom` splits the rows: custom domains walk the issuance machinery above, while a
 * platform hostname (rides the wildcard, no CF object) found in ANY in-flight state is
 * healed straight to `active` (#423 — see the heal pass). Per-row failures are caught
 * and reported, never thrown, so the sweep that calls this stays alive (scheduler.md).
 */
export async function reconcilePendingHostnames(deps: {
  admin: HostnameReconcileAdmin;
  actor: PlatformActorId;
  provisioner: CustomHostnameProvisioner;
  /** True for a hostname the platform issues certs for (a custom domain), false for a platform mint. */
  isCustom: (hostname: string) => boolean;
  /**
   * Told about each custom domain this pass moved to `active`, after the row is written — the
   * social relay's trigger for a domain an Auth Server install bound (#1544). Its failure is
   * the callback's own business: it is caught here and never sinks the sweep.
   */
  onActivated?: (row: { hostname: string; tenantId: string; scopeId: string; verticalSlug: string | null }) => Promise<void>;
  /**
   * K-69 (#3540): the tenant's alarm owns the issuance steps and the orphan unbind. With it, this pass
   * polls, creates and unbinds nothing: it hands every row owed one to `handOver` (grouped by tenant
   * there), and only the platform-mint heal still runs here. A throw is one error of the pass.
   */
  handOver?: (rows: HostnameBinding[]) => Promise<void>;
  /**
   * K-69 (#3540): the tenant's alarm owns the platform-mint heal (#423), a switch of its own beside
   * `handOver`. With it, this pass heals nothing: it hands every platform row owed a heal to
   * `handOverHeals` (grouped by tenant there). A throw is one error of the pass.
   */
  handOverHeals?: (rows: HostnameBinding[]) => Promise<void>;
}): Promise<ReconcileHostnamesResult> {
  const out: ReconcileHostnamesResult = { polled: 0, activated: 0, failed: 0, created: 0, handedOver: 0, healed: 0, healsHandedOver: 0, orphaned: 0, errors: [], unreadableScopes: [], unreadableScopesUnnamed: 0 };

  // A live fork is `active`; a preview's reap archives it only after unrouting it (#1704),
  // and its delete removes its rows, so this set never holds a live preview's hostname.
  // `archived` is restorable (unarchiveScope), and unbinding here is still deliberate: a custom
  // domain left bound there would parade a dead name on the Domains page all retention. The
  // platform address an archived app keeps is not listed, and comes back with an unarchive.
  //
  // Read through `listScopesReadable` when the host has it: a row that does not read as a scope
  // is named instead of failing the whole pass. It matched the status filter, so it is dead, and
  // its hostnames are orphaned with the rest rather than read as live.
  const deadScopes = new Set<string>();
  if (deps.admin.listScopesReadable) {
    const { scopes, unreadable } = await deps.admin.listScopesReadable(deps.actor, { status: DEAD_SCOPE_STATUSES });
    for (const s of scopes) deadScopes.add(s.id);
    for (const u of unreadable) {
      deadScopes.add(u.scopeId);
      if (out.unreadableScopes.length < UNREADABLE_SCOPE_ROWS_NAMED) {
        out.unreadableScopes.push({ scopeId: u.scopeId, tenantId: u.tenantId, fields: u.fields });
      } else {
        out.unreadableScopesUnnamed += 1;
      }
    }
  } else {
    for (const s of await deps.admin.listScopes(deps.actor, { status: DEAD_SCOPE_STATUSES })) deadScopes.add(s.id);
  }
  const rows = await deps.admin.listHostnames(deps.actor);

  const orphans = rows.filter((h) => deadScopes.has(h.scopeId));
  for (const h of deps.handOver ? [] : orphans) {
    try {
      // A list read before the scope was archived here can still name a row the delete keeps.
      if ((await unbindOrphanHostname(deps, h)) !== 'kept') out.orphaned++;
    } catch (err) {
      out.errors.push({ hostname: h.hostname, error: err instanceof Error ? err.message : String(err) });
    }
  }

  const live = rows.filter((h) => !deadScopes.has(h.scopeId));
  const verifying = live.filter((h) => h.status === 'verifying');
  const pending = live.filter((h) => h.status === 'pending');
  const failedRows = live.filter((h) => h.status === 'failed');

  // A platform mint never walks issuance — it rides the wildcard cert and should be
  // `active` from bind. Any platform row found here is a relic of a deployment whose
  // PLATFORM_BASE_DOMAINS was unset (#423): it was classified custom, given a CF object
  // and publish-these-DNS records for the platform's own zone, and stranded `verifying`
  // while the router refused it. Heal in place: release the CF object (best-effort —
  // a leak is a nuisance, not a routing hazard), clear the relics, flip `active`.
  // One rule, `platformHostnameHealOwed`, shared with the tenant's alarm (K-69, #3540).
  const healOwed = [...verifying, ...pending, ...failedRows].filter((h) => platformHostnameHealOwed(h, deps.isCustom));
  if (deps.handOverHeals) {
    // K-69 (#3540): the tenant's alarm heals each. This pass only checks that every row owed a heal
    // is held there, which also picks up relics from before the switch and a handoff a write lost.
    if (healOwed.length) {
      try {
        await deps.handOverHeals(healOwed);
        out.healsHandedOver = healOwed.length;
      } catch (err) {
        out.errors.push({ hostname: '*', error: `could not hand ${healOwed.length} platform hostname heal(s) to their tenant's alarm: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  } else {
    for (const h of healOwed) {
      try {
        await healPlatformHostname(deps, h);
        out.healed++;
      } catch (err) {
        out.errors.push({ hostname: h.hostname, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  // The issuance steps owed: a `verifying` custom domain polled, a create that never landed asked
  // again. `failed` WITH an id stays terminal here: a real validation verdict, re-checked only by an
  // explicit verify. One rule, `hostnameIssuanceStep`, shared with the tenant's alarm (K-69, #3540).
  const owed: { h: HostnameBinding; step: 'poll' | 'create' }[] = [];
  for (const h of [...verifying, ...pending, ...failedRows]) {
    const step = hostnameIssuanceStep(h, deps.isCustom);
    if (step) owed.push({ h, step });
  }
  if (deps.handOver) {
    // K-69 (#3540): the tenant's alarm takes each step, and each orphan's unbind. This pass only checks
    // that every row owed one is held there, which also picks up rows from before the switch and a
    // handoff the write lost.
    const handed = [...orphans, ...owed.map((o) => o.h)];
    try {
      await deps.handOver(handed);
      out.handedOver = handed.length;
    } catch (err) {
      out.errors.push({ hostname: '*', error: `could not hand ${handed.length} hostname(s) to their tenant's alarm: ${err instanceof Error ? err.message : String(err)}` });
    }
    return out;
  }
  const issuance: HostnameIssuanceDeps = {
    admin: deps.admin,
    actor: deps.actor,
    provisioner: deps.provisioner,
    ...(deps.onActivated ? { onActivated: deps.onActivated } : {}),
  };
  for (const { h, step } of owed) {
    try {
      if (step === 'poll') out.polled++;
      const status = await stepHostnameIssuance(issuance, h, step);
      if (step === 'create') out.created++;
      if (status === 'active' && step === 'poll') out.activated++;
      else if (status === 'failed' && step === 'poll') out.failed++;
    } catch (err) {
      out.errors.push({ hostname: h.hostname, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
