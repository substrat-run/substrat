/**
 * The platform host builds the platform trusts (RFC §6.4, scope-facets.md §9). Imports nothing.
 *
 * A release whose script runs the platform's host (`@substrat-run/platform-host`'s `dist/platform-host.js`)
 * in place of an app's entry runs no code the app wrote in the script's isolate, so what a platform exit
 * there writes on a call can be believed. The platform knows such a release by the sha256 of that one
 * module's bytes: the module is a published, prebuilt file, so a digest names exactly one build.
 *
 * Each row is a build the platform published, recorded when its version was cut
 * (`tools/platform-host-builds.mts --record`, run by `pnpm version-packages`) and checked against what npm
 * serves after the release (`--registry`). A row is never removed or changed, except that a trusted build
 * may be **revoked**, with the date and the reason, when a hole is found in it; a revoked build is never
 * trusted again. `pnpm lint:platform-host-builds --base <ref>` holds all of that against the base branch.
 *
 * Read where the trust is used, not only where it is given: the uploader marks a release `isolated` only
 * for a trusted digest, and the fence reads the digest the mark carries and refuses a call when it is not
 * trusted HERE, in the fence's own deployment. A digest this table does not know is never trusted, so a
 * build newer than the running code, or one nobody published, carries no mark.
 *
 * Not generated: rows are appended by the tool and revoked by hand, and the gate is what refuses a change.
 */

/** The host module's name in a release, beside the platform entry. */
export const PLATFORM_HOST_MODULE = 'substrat-platform-host.js';

/** The app's data module, a text module the host imports (`platformHostData`, as JSON). */
export const PLATFORM_HOST_DATA_MODULE = 'substrat-platform-host-data.txt';

/** The package and the file inside it whose bytes a row's digest is of. */
export const PLATFORM_HOST_PACKAGE = '@substrat-run/platform-host';
export const PLATFORM_HOST_FILE = 'dist/platform-host.js';

export type PlatformHostBuildState = 'trusted' | 'revoked';

export interface PlatformHostBuild {
  /** sha256 of the module's bytes, lowercase hex. */
  readonly digest: string;
  /** The `@substrat-run/platform-host` version it was published as. */
  readonly version: string;
  readonly state: PlatformHostBuildState;
  /** Only on a revoked build: when (YYYY-MM-DD) and why. */
  readonly revoked?: { readonly on: string; readonly reason: string };
}

/** Every platform host build the platform has published, oldest first. */
export const PLATFORM_HOST_BUILDS: readonly PlatformHostBuild[] = [
  // platform-host-builds: rows
  {"digest":"6583e317b9de396c2ec88562483b924fc85c78fee438cf843af36cf5e692c7fd","version":"0.287.0","state":"trusted"},
  {"digest":"09e294dc5d91bedaa99d162a012e10682e9d2c8d0837077a76014d3631e54aae","version":"0.288.0","state":"trusted"},
  {"digest":"5d2d3828a337d12d98f9e04ff0742ccc1106e5500a3a0fe645bd7fc456408826","version":"0.289.0","state":"trusted"},
  {"digest":"5fa5967ea88d87f586ca3bde05f1b1cf2b8dddcea7400f3832d6f648d7b56405","version":"0.290.0","state":"trusted"},
  {"digest":"35432b8403690c253ed4c747b9f6fb9e47b39b1562cea98dc12c0ffcbf578c8b","version":"0.291.0","state":"trusted"},
  {"digest":"72409c86bfb53449f419cf1b31bec756dcde36e0cc8e6d53af72164dd870f1d4","version":"0.292.0","state":"trusted"},
  {"digest":"87ba30133a09b7a34dc9f9e2c11aa50d3999846463acbf5841c031a0ab624674","version":"0.293.0","state":"trusted"},
  {"digest":"7ee2487674e22a2688036db6751c5c57834ec4e3d6f0b7d2bf0476f8b7f64b0c","version":"0.294.0","state":"trusted"},
  {"digest":"d6c5f38ac982d964b52773a779683775f1aa753eeb718576e840c9af5c3dd583","version":"0.295.0","state":"trusted"},
  {"digest":"716aa3767fc3c6dbb26a69f5c106b757be649d1eb2869ac64dd592ce9ff6cf09","version":"0.295.1","state":"trusted"},
  {"digest":"a0255370e9def5766800b96e4bce55ff1d1e96569b812d848a8f78cc940dfa7d","version":"0.296.0","state":"trusted"},
  {"digest":"65b0d3a37a8b7a36b47e382cd41db9fccefcfa60fe02c16dc197519081f3ed00","version":"0.296.1","state":"trusted"},
  {"digest":"5fd05400c8873f8ad342c6699b39fdeb35faba9bf63983d0942e6518ba192520","version":"0.297.0","state":"trusted"},
  {"digest":"724c174bf1e23a023bede7e1681437858e2efd0b5714b3eb0c7571390cc38b39","version":"0.298.0","state":"trusted"},
  {"digest":"d84851e890b174cc1f48f6a60826941198e0697c811722ab4eaae88516c9b9db","version":"0.299.0","state":"trusted"},
  {"digest":"a26abae374bab111553c348c925f105a550e8c2314b3fdac13d5a00bc4d2fc11","version":"0.300.0","state":"trusted"},
  {"digest":"8c3b5f4acfad88969855a575588a19f0c532e246d42947a0993c58964832ae98","version":"0.301.0","state":"trusted"},
  {"digest":"903efd0a6f638da2464cf7ce887c06ef129df11623bf4e71d3c2a8873ec672ea","version":"0.302.0","state":"trusted"},
  {"digest":"18aa777ad315581de8dd88deb483e606845ad8f15907af5c1deba3c640331ce8","version":"0.303.0","state":"trusted"},
  {"digest":"dcafcc5d8eda01985f965fd1cbb7e3a7caddc39edca7563d417dd67164ef40dd","version":"0.304.0","state":"trusted"},
  {"digest":"5ede8f7e0e0cf85057c352c916a64e3c333563f2981cbfb2a45b8e949efffb0f","version":"0.305.0","state":"trusted"},
  {"digest":"de33541ba5d12f4916350b25d889fda8e4a10792887060599b92f6c0959e4e19","version":"0.306.0","state":"trusted"},
  {"digest":"cb103b56f839d4bf55d2eab9a990537dc1db556de6113bb9bbe5db3d82276a95","version":"0.307.0","state":"trusted"},
  {"digest":"a197795d69c20046dfc163e7bd2c4a825b26f14c6b87bbd924c6e0b50497f79a","version":"0.308.0","state":"trusted"},
  {"digest":"1fa98ba069a8986298daf6d47ef102dec948515bb13151ba2435998a856c7b0f","version":"0.309.0","state":"trusted"},
  {"digest":"b00d8eee285b60599abed1cb81a14653ff33fcfe331c6c61879740b174d001bd","version":"0.310.0","state":"trusted"},
  {"digest":"e212fd4a1dfe6697654ae016a83554a9829f01cba5add36dd4385d9ff3793baf","version":"0.311.0","state":"trusted"},
  {"digest":"d9168841f38ee219504538c378457cc007b99ee3dca3a2a31d01f5ec69bd40d6","version":"0.312.0","state":"trusted"},
  // platform-host-builds: end
];

const DIGEST = /^[0-9a-f]{64}$/;

/**
 * What this deployment says of a host build: `trusted`, `revoked`, or `unknown` for a digest it has no row
 * for (and for anything that is not a digest). Only `trusted` may carry the mark.
 */
export function platformHostBuildState(digest: unknown, builds: readonly PlatformHostBuild[] = PLATFORM_HOST_BUILDS): PlatformHostBuildState | 'unknown' {
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return 'unknown';
  const row = builds.find((b) => b.digest === digest);
  return row === undefined ? 'unknown' : row.state;
}

/**
 * The oldest host build the egress gate (D-91) believes: the first whose scopes each have an isolate of their
 * own while the gate is on. An older one stays `trusted` for everything else, a store's proof among it, so this
 * is a floor and not a revocation. Only ever raised (`lint:platform-host-builds`).
 */
export const EGRESS_GATE_HOST_FLOOR = '0.313.0';

/** Is `version` before `floor`, by their three numbers? A pre-release of the floor is before it. */
function before(version: string, floor: string): boolean {
  const [a, b] = [version, floor].map((v) => v.split('-')[0]!.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (a![i] !== b![i]) return !(a![i]! > b![i]!);
  return version !== floor;
}

/**
 * What the egress gate says of a host build: {@link platformHostBuildState}, but `too-old` for a trusted one before
 * {@link EGRESS_GATE_HOST_FLOOR}. Asked at every call, so a release uploaded before the floor is held by it too.
 */
export function gateHostState(digest: unknown, builds: readonly PlatformHostBuild[] = PLATFORM_HOST_BUILDS): PlatformHostStateFrom {
  return stateFrom(EGRESS_GATE_HOST_FLOOR, digest, builds);
}

type PlatformHostStateFrom = PlatformHostBuildState | 'too-old' | 'unknown';
function stateFrom(floor: string, digest: unknown, builds: readonly PlatformHostBuild[]): PlatformHostStateFrom {
  const state = platformHostBuildState(digest, builds);
  return state === 'trusted' && before(builds.find((b) => b.digest === digest)!.version, floor) ? 'too-old' : state;
}

/**
 * The oldest host build a script takes once its `SCOPE` binds the supervisor class (scope-facets.md §7): the first
 * that exports the supervisor under that class's name too. Only ever raised.
 */
export const MOVED_APP_HOST_FLOOR = '0.314.0';

/** What a host build is to such a script: {@link platformHostBuildState}, but `too-old` before {@link MOVED_APP_HOST_FLOOR}. */
export function movedAppHostState(digest: unknown, builds: readonly PlatformHostBuild[] = PLATFORM_HOST_BUILDS): PlatformHostStateFrom {
  return stateFrom(MOVED_APP_HOST_FLOOR, digest, builds);
}

/**
 * The Durable Object classes the platform's host exports. A script that has run another class of the app's own
 * cannot be served by it: the runtime refuses an upload that no longer exports a class the script has objects of.
 */
export const PLATFORM_HOST_CLASSES: readonly string[] = ['ScopeDO', 'SupervisedScopeDO', 'IdentityDO', 'SweeperDO', 'DeliveryBrokerDO'];
