import { PLATFORM_SCRIPT_NAMES } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * Which services are this environment's own.
 *
 * The provider's logs, metrics and object namespaces are one account's, and an account may hold more
 * than one environment. A service is this environment's when it is:
 *  - a script in one of the environment's own dispatch namespaces, or
 *  - a platform worker (`PLATFORM_SCRIPT_NAMES`) of the same kind: the `-test` workers belong to a
 *    first namespace named `…-test`, the others to one that is not.
 *
 * The route files ask this one place, both for a name a caller sends and for the rows an answer holds:
 * two environments may each have a script of the same name, which only the row's namespace tells apart.
 */
export interface EnvironmentServices {
  /** Refuses (404) unless every name is this environment's own, in one wording for any name that is not. */
  assertOwn(names: readonly string[]): Promise<void>;
  /**
   * Whether a row says of itself that it is this environment's. Its namespace decides; `null` is the
   * provider's word for a worker outside any namespace.
   */
  ownRow(row: { service: string; namespace: string | null }): boolean;
  /**
   * A log line is judged as a metrics row is. A line that names a dispatch namespace is this environment's
   * when the namespace is. A line that names none is this environment's only when its service is one of the
   * platform's own workers here, which run in no namespace. Any other line is left out, and the answer says
   * so: it is marked incomplete, and it carries the number of lines that named no namespace (`unplaced`;
   * a platform worker of the other kind is placed by its name, and is not counted).
   */
  ownLines<L extends { service: string | null; namespace?: string }>(lines: readonly L[]): { own: L[]; unplaced: number };
}

/** One dispatch namespace of the environment. */
export interface EnvironmentNamespace {
  name: string;
  /** Every script in it now; throws when it cannot show the list is whole. */
  listScripts?: () => Promise<readonly string[]>;
}

export interface EnvironmentServicesDeps {
  /** The environment's own dispatch namespaces, the one its apps run in first. */
  namespaces: readonly [EnvironmentNamespace, ...EnvironmentNamespace[]];
  /** The invocations counted for the named services, each row with the namespace it ran in. */
  counted?: (input: { hours: number; services: string[] }) => Promise<readonly { service: string; namespace: string | null }[]>;
}

/** The longest window the log and metrics routes read: a script removed inside it still has lines to read. */
export const SERVICE_WINDOW_HOURS_MAX = 72;

const TEST = '-test';

/** The platform's own workers in the environment whose apps run in `appNamespace`. */
export const ownPlatformWorkers = (appNamespace: string): string[] =>
  [...PLATFORM_SCRIPT_NAMES].filter((name) => name.endsWith(TEST) === appNamespace.endsWith(TEST));

export function environmentServices(deps: EnvironmentServicesDeps): EnvironmentServices {
  const { namespaces } = deps;
  const workers = new Set(ownPlatformWorkers(namespaces[0].name));
  const isOwn = (namespace: string | null) => namespaces.some((n) => n.name === namespace);

  const ownRow: EnvironmentServices['ownRow'] = ({ service, namespace }) =>
    namespace === null ? workers.has(service) : isOwn(namespace);

  /** The names, of those given, that are this environment's own. */
  const ownOf = async (names: readonly string[]): Promise<ReadonlySet<string>> => {
    const own = new Set(names.filter((name) => workers.has(name)));
    // A platform worker's name is no app's to take, so it is never looked for in a namespace.
    let open = [...new Set(names)].filter((name) => !PLATFORM_SCRIPT_NAMES.has(name));
    if (open.length > 0 && deps.counted) {
      // One read, and it also knows a script that was removed inside the window. A failed read proves nothing.
      const rows = await deps.counted({ hours: SERVICE_WINDOW_HOURS_MAX, services: open }).catch(() => []);
      for (const row of rows) if (isOwn(row.namespace)) own.add(row.service);
      open = open.filter((name) => !own.has(name));
    }
    let unread = false;
    for (const { name: namespace, listScripts } of namespaces) {
      if (open.length === 0) break;
      try {
        if (!listScripts) throw new Error('no script list');
        const scripts = new Set(await listScripts());
        for (const name of open) if (scripts.has(name)) own.add(name);
        open = open.filter((name) => !own.has(name));
      } catch (err) {
        console.error(`environment services: the dispatch namespace '${namespace}' could not be listed`, err);
        unread = true;
      }
    }
    // A name no list showed is only known not to be here when every list was read.
    if (unread && open.length > 0) {
      throw new ControlPlaneError(503, 'the scripts of this environment could not be read, so nothing was answered; try again');
    }
    return own;
  };

  return {
    ownRow,
    ownLines: (lines) => ({
      own: lines.filter((l) => ownRow({ service: l.service ?? '', namespace: l.namespace ?? null })),
      unplaced: lines.filter((l) => l.namespace === undefined && !PLATFORM_SCRIPT_NAMES.has(l.service ?? '')).length,
    }),
    async assertOwn(names) {
      const own = await ownOf(names);
      const others = [...new Set(names)].filter((name) => !own.has(name));
      if (others.length > 0) {
        throw new ControlPlaneError(404, `not a service of this environment: ${others.map((name) => `'${name}'`).join(', ')}`);
      }
    },
  };
}
