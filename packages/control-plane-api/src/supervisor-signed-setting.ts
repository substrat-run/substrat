/**
 * Track B (scope-facets.md §7, broker RFC §6.2, #3466): which pushed apps' scope supervisors verify a
 * signed call themselves, one control-plane setting per path. The uploader binds the path's variable
 * `on` on the scripts of the apps the setting names, at each app's next upload or serve, and only where
 * {@link supervisorSignedRefusal} finds nothing against it. Otherwise the variable is not bound, the
 * script keeps the path it had, and the reason is logged: the release still uploads, since a release that
 * cannot take the switch (an older one served again, say) works without it. Off by default.
 *
 * What an upload cannot see is whether the router signs: with its `WIRE_SIGN` off a switched supervisor
 * refuses every relay, so whoever sets the relay's setting answers for that. Nor does it see what changes
 * after it: scope-facets.md §7 lists what an app is taken out and uploaded again before.
 */
import {
  DOOR_HANDS_SIGNED_KEY,
  SCOPE_SUPERVISED_BINDING,
  SUPERVISOR_SIGNED_PEER_VAR,
  SUPERVISOR_SIGNED_PLATFORM_VAR,
  SUPERVISOR_SIGNED_RELAY_VAR,
  SUPERVISOR_VERIFIES_SIGNED_KEY,
} from '@substrat-run/contracts';
import { WIRE_AUDIENCE_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_ROUTER_KEYS_VAR, wireSigningOn } from '@substrat-run/contracts/wire-signing';
import { appsNamed, type AppSelection } from './app-selection.js';
import type { VerticalBundle } from './deploy.js';
import { ownScripts } from './platform-entry.js';
import { wireNonceStoreOf } from './wire-upload.js';

/** Each signed path: the control plane's setting, and the variable it binds. */
export const SUPERVISOR_SIGNED_PATHS = Object.freeze({
  relay: { setting: 'SUPERVISOR_SIGNED_RELAY_APPS', variable: SUPERVISOR_SIGNED_RELAY_VAR },
  peer: { setting: 'SUPERVISOR_SIGNED_PEER_APPS', variable: SUPERVISOR_SIGNED_PEER_VAR },
  platform: { setting: 'SUPERVISOR_SIGNED_PLATFORM_APPS', variable: SUPERVISOR_SIGNED_PLATFORM_VAR },
} as const);

export type SupervisorSignedPath = keyof typeof SUPERVISOR_SIGNED_PATHS;
export const SUPERVISOR_SIGNED_PATH_NAMES = Object.freeze(Object.keys(SUPERVISOR_SIGNED_PATHS) as SupervisorSignedPath[]);

/** The apps each path is asked for. A path left out is asked for on none. */
export type SupervisorSignedApps = Partial<Record<SupervisorSignedPath, ReadonlySet<string> | 'all'>>;

/** What the control plane's own settings say, the same for every app: they hold a path for the whole environment. */
export interface SupervisorSignedEnvironment {
  /** `ENVIRONMENT_BROKER_RELAY` is on: a named environment's events are relayed too. */
  readonly environmentRelays: boolean;
  /** The control plane signs its own calls (`WIRE_SIGN`). */
  readonly platformSigns: boolean;
}

/** Both facts, each read as the code that acts on it reads it (`deliveryBrokerWakeOf`, `platformSignedFetch`). */
export function supervisorSignedEnvironmentOf(env: { readonly ENVIRONMENT_BROKER_RELAY?: string; readonly WIRE_SIGN?: string }): SupervisorSignedEnvironment {
  return { environmentRelays: env.ENVIRONMENT_BROKER_RELAY === 'on', platformSigns: wireSigningOn(env.WIRE_SIGN) };
}

/** `all`, or exact registry app IDs, comma-separated. Unset selects none; anything else is refused and selects none. */
export function supervisorSignedApps(setting: unknown): AppSelection {
  return appsNamed(setting);
}

/**
 * Why no app's peer calls are switched yet, whatever its release carries. The supervisor admits a peer
 * call on the router's key alone (`admitSignedPeer`), and the control plane signs one kind itself, the
 * queued leg, which a switched supervisor would refuse. When the supervisor admits that call, this
 * becomes a key of its own read from the bundle, as the other two paths' is, never the key they read:
 * the adapters that already publish that one do not admit it.
 */
export const SUPERVISOR_SIGNED_PEER_HELD =
  'the scope supervisor does not admit the peer call the control plane makes itself (the queued leg) yet, so switching it on would refuse those calls';

/** Why `path` is on for no app of this environment, in words, or null when its own settings hold nothing. */
export function supervisorSignedHeld(path: SupervisorSignedPath, environment: SupervisorSignedEnvironment): string | null {
  switch (path) {
    case 'peer':
      return SUPERVISOR_SIGNED_PEER_HELD;
    case 'relay':
      // It refuses one for good (`admitSignedRelay`), so the event would never be delivered.
      return environment.environmentRelays ? 'ENVIRONMENT_BROKER_RELAY is on, and a scope supervisor takes no relay that names an environment' : null;
    case 'platform':
      return environment.platformSigns ? null : 'WIRE_SIGN is not on, and a scope supervisor would refuse every call the control plane does not sign';
  }
}

/** Why `path` cannot be switched on for the script this bundle becomes, in words, or null when it can. */
export function supervisorSignedRefusal(
  path: SupervisorSignedPath,
  bundle: Pick<VerticalBundle, 'bindings' | 'modules' | 'supplyScopeFacet' | 'supplyBroker'>,
  environment: SupervisorSignedEnvironment,
): string | null {
  const held = supervisorSignedHeld(path, environment);
  if (held !== null) return held;
  if (bundle.supplyScopeFacet !== true) return 'the release runs no scope supervisor';
  const texts = [...ownScripts(bundle)];
  const carries = (key: string) => texts.some((text) => text.includes(key));
  if (!carries(SUPERVISOR_VERIFIES_SIGNED_KEY)) return 'its @substrat-run/adapter-cloudflare predates the switch: update it and push again';
  if (!carries(DOOR_HANDS_SIGNED_KEY)) return 'its @substrat-run/vertical-host predates the switch: update it and push again';
  const given = (name: string) => bundle.bindings.some((b) => b.name === name && 'text' in b && typeof b.text === 'string' && b.text.trim() !== '');
  if (![WIRE_ROUTER_KEYS_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_AUDIENCE_VAR].every(given)) {
    return 'this upload gives the script no keys to verify a signed call with';
  }
  if (path === 'relay') {
    if (bundle.bindings.some((b) => b.name === SCOPE_SUPERVISED_BINDING)) {
      return 'the release runs both scope classes, and a scope still served as an object takes no signed relay';
    }
    if (bundle.supplyBroker !== true) return "the release runs no broker of the platform's, which is the one a supervisor hands a relay to";
  }
  if (path === 'platform' && !wireNonceStoreOf(bundle.modules)) {
    return "the release keeps no nonces, so its entry vouches for none of the control plane's calls that change state";
  }
  return null;
}
