/**
 * The semver bump a vertical's change calls for (#2364). The classifier itself lives in
 * `@substrat-run/model-view/bump` since #3539, so a host can rank a listed promote by the same
 * rules (K-65) without importing the CLI. Re-exported here, so `changeset.ts`, `plan.ts` and the
 * repo's tools keep importing it from where they always have.
 */
export * from '@substrat-run/model-view/bump';
