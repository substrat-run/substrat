/** Types for `workerd-as-uploaded.mjs` — a vertical's workerd config, as the platform uploads it (#1902). */
export function asUploaded(
  dir: string,
  derived: Record<string, unknown>,
  options?: {
    /** A directory of its own under `.workerd-uploaded`. */
    out?: string;
    /** The plugin the app holds (D-84), as the uploader is handed it. */
    pluginScope?: { readonly app: string; readonly plugin?: { readonly name: string; readonly facts: unknown; readonly digest: string; readonly text: Uint8Array } };
  },
): Promise<Record<string, unknown> & { vars: Record<string, string>; compatibility_flags: string[] }>;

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

/** D-70 (#4596): a store script as the supervised upload builds it, for a JavaScript test driver. */
export function supervisedStoreScriptAsUploaded(options: {
  driverMain: string;
  className: string;
  compatibilityDate: string;
  script: string;
  callerPublicKeys: string[];
  platformPublicKeys: string[];
}): Promise<{
  /** The release sha256 the script is pinned to. */
  sha256: string;
  /** Each module with its Miniflare type: the entry and driver-code module as ES modules, the driver as Data. */
  modules: { type: 'ESModule' | 'Data'; path: string; contents: Uint8Array }[];
  compatibilityDate: string;
  compatibilityFlags: string[];
  /** The Worker Loader binding's name. */
  loader: string;
  /** The plain-text bindings, the release pin among them. */
  text: Record<string, string>;
}>;
