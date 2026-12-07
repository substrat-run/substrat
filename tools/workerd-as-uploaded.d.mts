/** Types for `workerd-as-uploaded.mjs` — a vertical's workerd config, as the platform uploads it (#1902). */
export function asUploaded(
  dir: string,
  derived: Record<string, unknown>,
): Promise<Record<string, unknown> & { vars: Record<string, string> }>;

/** A vertical's entry, bundled the way `substrat push` bundles it — memoized per entry. */
export { bundledEntry } from './bundled-entry.mjs';

/** What a push of `dir` declares about its sweeper — memoized per directory. */
export function declaredSweeper(
  dir: string,
  cfg: Record<string, unknown>,
): Promise<{
  /** The manifest's `schedules`, as `deriveDeclaredSurface` flattens them. */
  schedules: readonly unknown[] | undefined;
  sweeperClasses: string[] | undefined;
}>;

/** A store script as the platform uploads it (#2289): the entry in front of the driver. */
export function storeScriptAsUploaded(
  dir: string,
  options: {
    driverMain: string;
    className: string;
    script: string;
    callerPublicKeys: string[];
    platformPublicKeys: string[];
    /** K-67: upload it as the one script the control plane's setting names, with the envelope minimum. */
    envelopeMin?: 2;
  },
): Promise<{
  main: string;
  modules: string[];
  className: string;
  binding: string;
  /** The compatibility flags the upload carries; a suite runs the script with them. */
  compatibilityFlags: string[];
  /** The plain-text bindings the upload carries, by name. */
  text: Record<string, string>;
}>;
