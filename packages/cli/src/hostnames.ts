/**
 * `substrat hostnames` — the CLI half of surface hostname binding (K-26 multi-surface;
 * control-plane.md §4.7). One scope can front several apps; the hostname decides which
 * surface the vertical serves (`readRoutedNode(...).surface`). The dashboard's Domains
 * tab is the interactive path; this is CI-and-support parity over the same tenant-
 * narrowed control-plane routes (a builder session reaches only its own tenant's rows).
 *
 * A PLATFORM hostname is minted from the install's own default label —
 * `crm.global.substrat.run` + surface `eka` → `crm-eka.global.substrat.run` — and is
 * live immediately (it rides the wildcard cert). A CUSTOM domain lands `pending` and
 * walks the §4.2 DNS-validation lifecycle.
 */

export type { DnsRecordRow, HostnameRow };

import { parseHostname, withLabel } from '@substrat-run/contracts';
import { walkPages, type ControlPlaneBuilderClient, type ControlPlaneError, type DnsRecordRow, type HostnameRow } from '@substrat-run/control-plane-client';
import { SessionExpired } from './config.js';
import { planeFor, viaPlane, WorkspaceUnauthorized } from './plane.js';

/**
 * Every hostname call sent the JSON content type, reads included — said once here, so the
 * client sends it too.
 */
const plane = (controlPlaneUrl: string, header: Record<string, string>): ControlPlaneBuilderClient =>
  planeFor(controlPlaneUrl, header, { contentType: 'application/json' });

/** A refusal reads `<status>: <the problem's `detail`, else an older plane's `error`, else the body>`. */
function refused(e: ControlPlaneError): Error {
  const body = e.body ?? '';
  let message = body;
  try {
    const o = JSON.parse(body) as { detail?: string; error?: string };
    // `error` is for a control plane that answers it alone (an older one).
    message = o.detail ?? o.error ?? body;
  } catch {
    // Not JSON — the raw body is the message.
  }
  return new Error(`${e.status}: ${message}`);
}

/** The tenant's bindings for one vertical — matched bare or `<tenant>/<slug>`-prefixed. */
export async function listVerticalHostnames(
  controlPlaneUrl: string,
  header: Record<string, string>,
  tenantId: string,
  slug: string,
): Promise<HostnameRow[]> {
  const client = plane(controlPlaneUrl, header);
  const rows = await viaPlane(() => walkPages((page) => client.listHostnames(tenantId, page)), refused, { controlPlaneUrl, header });
  return rows.filter((h) => h.verticalSlug === slug || (h.verticalSlug ?? '').endsWith(`/${slug}`));
}

const slugifyLabel = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'surface';

/**
 * Bind a hostname to one surface of an install. The install is addressed by its
 * vertical slug; the scope is found through the bindings that already exist (every
 * install got a default hostname at provisioning) — several installs of the same
 * vertical need an explicit `--scope`.
 */
export async function bindSurfaceHostname(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  slug: string;
  surface: string;
  /** A custom domain to bind; omitted ⇒ mint a platform hostname for the surface. */
  domain?: string;
  /** Disambiguates when the tenant runs several installs of the vertical. */
  scope?: string;
  /** Make this the surface's canonical address, demoting the one it has (#4590). Default: an alias. */
  canonical?: boolean;
}): Promise<HostnameRow> {
  const client = plane(opts.controlPlaneUrl, opts.header);
  const rows = await listVerticalHostnames(opts.controlPlaneUrl, opts.header, opts.tenantId, opts.slug);
  const scopes = [...new Set(rows.map((h) => h.scopeId))];
  const scopeId = opts.scope ?? (scopes.length === 1 ? scopes[0] : undefined);
  if (!scopeId) {
    if (scopes.length === 0) {
      throw new Error(`no install of '${opts.slug}' has a hostname in this workspace — is it provisioned?`);
    }
    throw new Error(`'${opts.slug}' runs in several scopes — pass --scope <id>:\n  ${scopes.join('\n  ')}`);
  }
  const own = rows.filter((h) => h.scopeId === scopeId);
  // First binding for a (scope, surface) is canonical; later ones are aliases —
  // adding never silently demotes the URL a surface already serves on.
  const canonical = opts.canonical === true || !own.some((h) => h.surface === opts.surface);

  const bind = (hostname: string) =>
    viaPlane(
      () => client.bindHostname({ hostname, tenantId: opts.tenantId, scopeId, surface: opts.surface, canonical }),
      refused, opts,
    );

  if (opts.domain) {
    // A custom domain: the control plane records the row and drives Cloudflare-for-SaaS
    // issuance (§4.7). It comes back `verifying` with the DNS records to publish — surface
    // them so the operator knows what to set. No manual status flip: issuance decides.
    const bound = await bind(opts.domain.toLowerCase());
    return { ...bound, scopeId, surface: opts.surface, canonical, validationRecords: bound.validationRecords ?? [] };
  }

  // Platform mint: the install's default label + the surface, on the same base domain.
  // A custom domain (it carries a custom-hostname id) is not the platform's base: deriving from one
  // mints a name on the customer's zone, which no wildcard cert covers. Platform rows come first,
  // so making a custom domain canonical (`--canonical`) leaves later mints on the platform base.
  const platform = own.filter((h) => !h.customHostnameId);
  const source =
    platform.find((h) => h.canonical && h.surface === 'app') ?? platform.find((h) => h.canonical) ?? platform[0] ??
    own.find((h) => h.canonical && h.surface === 'app') ?? own.find((h) => h.canonical) ?? own[0];
  // The parse IS the guard: `includes('.')` passes for `.example.com` and for a bare `.`,
  // both of which `parseHostname` rejects — and the CLI's job here is to say so, not to
  // throw a TypeError off a non-null assertion on a row the control plane handed back.
  const parsed = source ? parseHostname(source.hostname) : undefined;
  if (!parsed) {
    throw new Error(`no platform hostname to derive from — bind a --domain instead`);
  }
  const candidates = [
    `${parsed.label}-${slugifyLabel(opts.surface)}`,
    `${parsed.label}-${slugifyLabel(opts.surface)}-${scopeId.toLowerCase().slice(-4)}`,
  ].map((l) => withLabel(parsed, l));
  let lastError: Error | undefined;
  for (const hostname of candidates) {
    try {
      // A platform hostname rides the wildcard cert — the control plane sets it `active`
      // on bind (§4.7), so no PATCH-to-active round-trip here. `bound.status` is the truth.
      const bound = await bind(hostname);
      return { ...bound, hostname, scopeId, surface: opts.surface, canonical };
    } catch (e) {
      if (e instanceof SessionExpired || e instanceof WorkspaceUnauthorized) throw e;
      lastError = e instanceof Error ? e : new Error(String(e)); // collision — try the tailed label
    }
  }
  throw lastError ?? new Error('could not bind a platform hostname');
}

/**
 * Bind a custom domain to a scope **by id** — the scope-addressed complement to
 * `bindSurfaceHostname` (which resolves a scope through a vertical slug's existing
 * bindings). Addressing the scope directly is what lets a bare **preview** or long-lived
 * **test** scope carry a custom domain: it has no install lineage to resolve through, and
 * the whole point is a stable address like `crm-test.ahero.se` on a scope whose binding
 * moves. The bind path is scope-generic (nothing checks prod/channel); the router resolves
 * `hostname → scope` and serves whatever version the scope is bound to.
 *
 * `canonical` defaults false — additive, never silently demoting the URL the surface
 * already serves on (the `--<tag>` hostname a preview minted). Pass it to make the custom
 * domain the surface's primary (the generated-URL / email address).
 */
export async function bindScopeHostname(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  surface: string;
  domain: string;
  canonical?: boolean;
}): Promise<HostnameRow> {
  return viaPlane(
    () =>
      plane(opts.controlPlaneUrl, opts.header).bindHostname({
        hostname: opts.domain.toLowerCase(),
        tenantId: opts.tenantId,
        scopeId: opts.scopeId,
        surface: opts.surface,
        canonical: !!opts.canonical,
      }),
    refused,
  );
}

export function hostnameJson(row: HostnameRow) {
  const { hostname, scopeId, surface, canonical, status, statusNote, validationRecords } = row;
  return {
    hostname, scopeId, surface, canonical, status, statusNote: statusNote ?? null,
    validationRecords: (validationRecords ?? []).map(({ type, name, value, status }) => ({
      type: type === 'hostname' ? 'CNAME' : 'TXT', name, value, status: status ?? null,
    })),
  };
}

/**
 * Re-poll a custom hostname's Cloudflare-for-SaaS issuance ("check again") — CI/support
 * parity with the dashboard's button. Returns the row with its refreshed status +
 * records. Tenant-narrowed server-side: a foreign hostname is a 404.
 */
export async function verifyHostname(
  controlPlaneUrl: string,
  header: Record<string, string>,
  hostname: string,
): Promise<HostnameRow> {
  return viaPlane(() => plane(controlPlaneUrl, header).verifyHostname(hostname), refused, { controlPlaneUrl, header });
}

/** Unbind one hostname. Tenant-narrowed server-side: a foreign hostname is a 404. */
export async function unbindHostname(
  controlPlaneUrl: string,
  header: Record<string, string>,
  hostname: string,
): Promise<void> {
  await viaPlane(() => plane(controlPlaneUrl, header).unbindHostname(hostname), refused);
}

/**
 * Render the DNS records a tenant must publish for a custom domain to validate —
 * printed after a custom `bind` so the operator can copy them into their DNS provider.
 * Empty (a platform mint, or issuance not yet run) prints nothing.
 */
export function formatDnsRecords(records: DnsRecordRow[]): string {
  if (records.length === 0) return '';
  const lines = records.map((r) => {
    const kind = r.type === 'hostname' ? 'CNAME' : 'TXT';
    return `  ${kind.padEnd(6)} ${r.name}  →  ${r.value}${r.status ? `  (${r.status})` : ''}`;
  });
  return ['Publish these DNS records, then re-check with `substrat hostnames verify`:', ...lines].join('\n');
}

/** Render bindings as the aligned table `substrat hostnames <slug>` prints. */
export function formatHostnames(rows: HostnameRow[]): string {
  if (rows.length === 0) return '(no hostnames bound)';
  const width = Math.max(...rows.map((h) => h.hostname.length));
  return rows
    .map((h) =>
      [
        h.hostname.padEnd(width),
        h.surface.padEnd(12),
        (h.canonical ? `${h.status} *` : h.status).padEnd(11),
        h.scopeId,
      ].join('  '),
    )
    .join('\n');
}
