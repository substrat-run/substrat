/**
 * `substrat installs <slug>` — the workspace's installs of one vertical, from the
 * DIRECTORY (#424 CLI parity). Before this, the only install signals a builder had
 * were `hostnames` (indirect) and the dashboard's toast; a scope stuck at
 * 'provisioning' was invisible from the CLI. One row per installed scope: name,
 * directory status, the hostname the router serves it on, and when it was created.
 * Forks (snapshots/previews) are not installs and are excluded.
 */
import type { ScopeRow } from '@substrat-run/control-plane-client';
import { listVerticalHostnames } from './hostnames.js';
import { planeFor, walkAll } from './plane.js';

/**
 * List the tenant's installs of `slug`. The vertical match is tail-tolerant exactly
 * like `hostnames` (a staff push pinned to a tenant registers `<tenantSlug>/<slug>`
 * while everyone keeps SAYING the bare name), so the two commands always agree on
 * what an install of '<slug>' is.
 */
export async function printInstalls(
  controlPlaneUrl: string,
  header: Record<string, string>,
  tenantId: string,
  slug: string,
  json = false,
  /** Only the installs serving now: not provisioning, archived or reaped (#4590). */
  activeOnly = false,
): Promise<void> {
  const client = planeFor(controlPlaneUrl, header);
  const scopes = await walkAll((page) => client.listScopes(tenantId, page), {controlPlaneUrl, header});
  const installs = scopes
    .filter((s) => !s.forkedFrom && (!activeOnly || s.status === 'active') && (s.vertical === slug || (s.vertical ?? '').endsWith(`/${slug}`)))
    .sort((a, b) => (a.id < b.id ? 1 : -1)); // ULIDs — newest first
  if (installs.length === 0) {
    if (json) return console.log('[]');
    console.log(`no installs of '${slug}' in this workspace — check the slug with \`substrat hostnames ${slug}\``);
    return;
  }
  // Join each install's served URL. Canonical-active first, any active as fallback.
  const bindings = await listVerticalHostnames(controlPlaneUrl, header, tenantId, slug).catch(() => []);
  const urlFor = (scopeId: string): string | null => {
    const own = bindings.filter((h) => h.scopeId === scopeId && h.status === 'active');
    return (own.find((h) => h.canonical) ?? own[0])?.hostname ?? null;
  };

  if (json) {
    return console.log(JSON.stringify(installs.map(({ id, name, status, createdAt }) => ({
      scopeId: id, name, status, hostname: urlFor(id), createdAt,
    }))));
  }
  const rows = installs.map((s) => [s.name, s.status, urlFor(s.id) ?? '—', s.id, s.createdAt.slice(0, 10)]);
  const headers = ['NAME', 'STATUS', 'HOSTNAME', 'SCOPE', 'CREATED'];
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const fmt = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ');
  console.log(fmt(headers));
  for (const r of rows) console.log(fmt(r));

  const stuck = installs.filter((s) => s.status === 'provisioning');
  if (stuck.length > 0) {
    console.log(
      `\n⚠ ${stuck.length} install(s) at 'provisioning' — inspect with \`substrat scope status <scopeId>\`;` +
        ` a stuck install resumes from the dashboard's Apps view.`,
    );
  }
}
