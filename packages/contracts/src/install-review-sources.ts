/**
 * Where each fact of an install review (`installReviewFactsOf`, control-plane-api) comes from in a
 * version's stored deploy manifest, by top-level field, with `model.<field>` for the model's
 * contract declarations (D-84, plugin-listing.md §5, #3615).
 *
 * It exists so the review and the ranking of a release read the same list. A listed plugin's
 * release that grows any of these fields is ranked major (`pluginWidening`, model-view), and
 * `InstallReviewFacts` is held to this map by its type: a fact added to the review with no entry here
 * does not compile, so it cannot be shown to an admin and left out of the ranking. The review's
 * labels (`versionId`, `version`, `major`), its `migrations` (which follow today's rule, §6) and its
 * `unreadable` list are not facts of the manifest and have no entry.
 */
export const INSTALL_REVIEW_SOURCES = {
  permissions: ['registry'],
  ownerGrants: ['ownerGrants'],
  apps: ['calls', 'people'],
  dependencies: ['dependencies'],
  outbound: ['outbound'],
  publicRead: ['publicRead'],
  connectors: ['connectors'],
  contracts: ['model.contracts', 'model.offers', 'model.uses', 'model.plugin'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Every manifest field the install review reads, flattened. */
export const INSTALL_REVIEW_MANIFEST_FIELDS: readonly string[] = Object.values(INSTALL_REVIEW_SOURCES).flat();
