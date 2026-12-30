import { PLATFORM_SCRIPT_NAMES } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * Which services are this environment's own.
 *
 * The provider's logs, metrics and object namespaces are one account's, and an account may hold more
 * than one environment. A service is this environment's when it is:
 *  - a script in the environment's own dispatch namespace, or
 *  - a platform worker (`PLATFORM_SCRIPT_NAMES`) of the same kind: the `-test` workers belong to a
 *    namespace named `…-test`, the others to one that is not.
 *
 * The route files ask this one place, both for a name a caller sends and for the rows an answer holds:
 * two environments may each have a script of the same name, which only the row's namespace tells apart.
 */
export interface EnvironmentServices {
  /** Refuses (404) unless every name is this environment's own, in one wording for any name that is not. */
  assertOwn(names: readonly string[]): Promise<void>;
  /** The names, of those given, that are this environment's own. */
  ownOf(names: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * Whether a row says of itself that it is this environment's. Its namespace decides; `null` is the
   * provider's word for a worker outside any namespace.
   */
  ownRow(row: { service: string; namespace: string | null }): boolean;
  /** Whether a row names another environment's namespace. One that names none is not known to. */
  foreignNamespace(namespace: string | null | undefined): boolean;
}

export interface EnvironmentServicesDeps {
  /** The environment's own dispatch namespace. */
  dispatchNamespace: string;
  /** Every script in that namespace now; throws when it cannot show the list is whole. */
  listScripts?: () => Promise<readonly string[]>;
  /** The invocations counted for the named services, each row with the namespace it ran in. */
  counted?: (input: { hours: number; services: string[] }) => Promise<readonly { service: string; namespace: string | null }[]>;
}

/** The longest window the log and metrics routes read: a script removed inside it still has lines to read. */
export const SERVICE_WINDOW_HOURS_MAX = 72;

const TEST = '-test';

export function environmentServices(deps: EnvironmentServicesDeps): EnvironmentServices {
  const { dispatchNamespace } = deps;
  const isTest = dispatchNamespace.endsWith(TEST);
  const ownPlatformWorker = (name: string) => PLATFORM_SCRIPT_NAMES.has(name) && name.endsWith(TEST) === isTest;

  const ownRow: EnvironmentServices['ownRow'] = ({ service, namespace }) =>
    namespace === null ? ownPlatformWorker(service) : namespace === dispatchNamespace;

  const ownOf = async (names: readonly string[]): Promise<ReadonlySet<string>> => {
    const own = new Set(names.filter(ownPlatformWorker));
    // A platform worker's name is no app's to take, so it is never looked for in the namespace.
    let open = [...new Set(names)].filter((name) => !PLATFORM_SCRIPT_NAMES.has(name));
    if (open.length > 0 && deps.counted) {
      // One read, and it also knows a script that was removed inside the window. A failed read proves nothing.
      const rows = await deps.counted({ hours: SERVICE_WINDOW_HOURS_MAX, services: open }).catch(() => []);
      for (const row of rows) if (row.namespace === dispatchNamespace) own.add(row.service);
      open = open.filter((name) => !own.has(name));
    }
    if (open.length > 0) {
      let scripts: ReadonlySet<string>;
      try {
        if (!deps.listScripts) throw new Error('no script list');
        scripts = new Set(await deps.listScripts());
      } catch (err) {
        console.error('environment services: the dispatch namespace could not be listed', err);
        throw new ControlPlaneError(503, 'the scripts of this environment could not be read, so nothing was answered; try again');
      }
      for (const name of open) if (scripts.has(name)) own.add(name);
    }
    return own;
  };

  return {
    ownOf,
    ownRow,
    foreignNamespace: (namespace) => typeof namespace === 'string' && namespace !== dispatchNamespace,
    async assertOwn(names) {
      const own = await ownOf(names);
      const others = [...new Set(names)].filter((name) => !own.has(name));
      if (others.length > 0) {
        throw new ControlPlaneError(404, `not a service of this environment: ${others.map((name) => `'${name}'`).join(', ')}`);
      }
    },
  };
}
