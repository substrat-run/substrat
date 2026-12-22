/**
 * D-84 (plugin-listing.md §3 and Q8): a team's install catalog shows a plugin only where its host is
 * installed, behind `PLUGIN_CATALOG_HOST_FILTER=on`. The host is judged by the control plane's install
 * preflight (#3611), the plan the install route refuses on: a plugin is offered when an active install
 * in the team, not itself a plugin, fits every contract it uses (`ContractBindingPlan.hosts`).
 *
 * Only a row whose registry entry says the newest push is a plugin is asked, so the rest of the
 * catalog costs nothing more. The preflight reads the version an install would bind and decides: a row
 * it cannot answer for (an older plane, no version to bind yet), or whose bound version is not a
 * plugin, stays as it was.
 */
export interface PluginPlan {
  readonly contracts: { readonly plugin: boolean; readonly hosts: readonly string[] } | null;
}

export async function withPluginHosts<R extends { readonly slug: string; readonly plugin?: boolean }>(
  rows: readonly R[],
  preflight: (slug: string) => Promise<PluginPlan>,
): Promise<R[]> {
  const keep = await Promise.all(
    rows.map(async (row) => {
      if (!row.plugin) return true;
      const plan = await preflight(row.slug).then((p) => p.contracts, () => null);
      return !plan?.plugin || plan.hosts.length > 0;
    }),
  );
  return rows.filter((_, i) => keep[i]);
}
