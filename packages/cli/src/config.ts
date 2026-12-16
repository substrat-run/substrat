import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The public control plane: what `substrat login` signs in to when nothing names another. */
export const DEFAULT_CONTROL_PLANE_URL = 'https://console.substrat.net/api';

/**
 * One environment's stored login — a control plane and what this machine holds for it. A
 * service token is a machine credential; it resolves to the platform's service actor.
 */
export interface EnvironmentLogin {
  /** The API base, as given to `--cp` (an environment is keyed by its origin, see `environmentKey`). */
  controlPlaneUrl: string;
  /** A browser-login session (sent as `Authorization: Bearer`) — per-human, from `substrat login`. */
  bearerToken?: string;
  /** A shared machine credential (sent as `x-service-token`) — for CI, from `substrat login --token`. */
  serviceToken?: string;
  /**
   * The tenant a builder acts for (builder-plane.md §5) — the id or slug the control plane
   * prefixes onto a bare `--slug` to form `<tenantSlug>/<name>`. Stored by `substrat login`
   * (the sole/selected workspace); `--tenant` overrides per command. Sent as
   * `x-substrat-tenant` with every auth kind: a browser session becomes a builder narrowed
   * to it, and a service token keeps its staff reach but the control plane uses it to
   * resolve a bare slug to the workspace's `<tenantSlug>/<name>` registry id (#417).
   * Per environment: a workspace on one control plane is not one on another.
   *
   * `push` deliberately does NOT fall back to this (`useDefaultTenant: false`): which
   * workspace owns a vertical is a property of the project (package.json `substrat.tenant`),
   * and a silently-wrong machine-wide default would claim `<wrong-tenant>/<slug>` on first
   * push. For push this is only the pre-filled suggestion in the interactive picker.
   */
  defaultTenant?: string;
}

/**
 * The CLI's stored logins, one per control plane, so a person can be signed in to prod and
 * to a test environment at once. Kept in `~/.substrat/config.json`, mode 0600 — a home-dir
 * file, never in a repo. A command reads the login of the control plane it resolves to, so
 * you authenticate once per environment with `substrat login --cp <url>`, not per call.
 */
export interface CliConfig {
  /** The environment a command uses when neither `--cp` nor `SUBSTRAT_CP_URL` names one. */
  current?: string;
  /** Keyed by `environmentKey` (the control plane's origin). */
  environments: Record<string, EnvironmentLogin>;
}

/**
 * The file on disk. Before environments, it held ONE login at the top level. The top level
 * is still written, as a copy of the current environment, because a CLI from before (pinned
 * in another project) and the repo's own scripts read it there; on read it is folded back in
 * (`loadConfig`), so a login written by an older CLI lands in its environment and nothing is lost.
 */
interface ConfigFile extends Partial<EnvironmentLogin> {
  current?: string;
  environments?: Record<string, EnvironmentLogin>;
}

const LOGIN_FIELDS = ['controlPlaneUrl', 'bearerToken', 'serviceToken', 'defaultTenant'] as const;

const configDir = (): string => join(homedir(), '.substrat');
const configFile = (): string => join(configDir(), 'config.json');

/**
 * The key an environment is stored under: the control plane's origin, so
 * `https://cp.example/api`, `https://cp.example/api/` and `HTTPS://CP.example` are one
 * environment. A bare host reads as https.
 */
export function environmentKey(url: string): string {
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    throw new Error(`'${url}' is not a control-plane URL — expected one like ${DEFAULT_CONTROL_PLANE_URL}`);
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Only the login fields, only the strings — whatever else a hand-edited file holds is dropped. */
function loginOf(raw: Partial<Record<(typeof LOGIN_FIELDS)[number], unknown>>, url: string): EnvironmentLogin {
  const login: EnvironmentLogin = { controlPlaneUrl: url };
  for (const field of LOGIN_FIELDS.slice(1)) {
    const value = str(raw[field]);
    if (value) login[field] = value;
  }
  return login;
}

/** Read the stored logins. A missing or unreadable file is no logins, never an error. */
export function loadConfig(): CliConfig {
  let file: ConfigFile;
  try {
    file = JSON.parse(readFileSync(configFile(), 'utf8')) as ConfigFile;
  } catch {
    return { environments: {} };
  }
  if (!file || typeof file !== 'object') return { environments: {} };

  const environments: Record<string, EnvironmentLogin> = {};
  for (const entry of Object.values(file.environments ?? {})) {
    const url = str(entry?.controlPlaneUrl);
    if (url) environments[environmentKey(url)] = loginOf(entry, url);
  }
  let current = str(file.current);

  // The top-level login: the whole of a file from before environments, a copy of the current
  // environment written by this CLI, or a login an older CLI wrote over that copy (it keeps
  // the rest of the file, `environments` included). Either way it is the latest word on its
  // environment and that environment was the current one, so it wins. A legacy file with a
  // credential and no URL held a login for the plane `substrat login` defaulted to.
  if (LOGIN_FIELDS.some((field) => str(file[field]))) {
    const url = str(file.controlPlaneUrl) ?? DEFAULT_CONTROL_PLANE_URL;
    current = environmentKey(url);
    environments[current] = loginOf(file, url);
  }
  if (current !== undefined && !environments[current]) current = undefined;
  return current === undefined ? { environments } : { current, environments };
}

/**
 * Write the config 0600 (best-effort chmod — a no-op on platforms without it), the current
 * environment copied to the top level for readers from before environments (`ConfigFile`).
 */
export function saveConfig(cfg: CliConfig): string {
  mkdirSync(configDir(), { recursive: true });
  const path = configFile();
  const current = cfg.current === undefined ? undefined : cfg.environments[cfg.current];
  const file: ConfigFile = {
    ...current,
    ...(current ? { current: cfg.current } : {}),
    environments: cfg.environments,
  };
  writeFileSync(path, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* best effort */
  }
  return path;
}

/** The stored login for the control plane at `url`, if this machine holds one. */
export function environmentFor(cfg: CliConfig, url: string): EnvironmentLogin | undefined {
  return cfg.environments[environmentKey(url)];
}

/** The environment a command uses when nothing names one. */
export function currentEnvironment(cfg: CliConfig): EnvironmentLogin | undefined {
  return cfg.current === undefined ? undefined : cfg.environments[cfg.current];
}

/** `cfg` with `login` stored for its environment — replacing only that one — and made current. */
export function withEnvironment(cfg: CliConfig, login: EnvironmentLogin): CliConfig {
  const key = environmentKey(login.controlPlaneUrl);
  return { current: key, environments: { ...cfg.environments, [key]: login } };
}

/** `cfg` without the environment at `key`; removing the current one leaves no current. */
export function withoutEnvironment(cfg: CliConfig, key: string): CliConfig {
  const { [key]: _removed, ...environments } = cfg.environments;
  return cfg.current === undefined || cfg.current === key ? { environments } : { current: cfg.current, environments };
}

/**
 * The control-plane URL a command talks to: `--cp` → `SUBSTRAT_CP_URL` → the current
 * environment. An empty `SUBSTRAT_CP_URL` counts as unset.
 */
export function resolveControlPlaneUrl(cp: string | undefined, cfg: CliConfig = loadConfig()): string | undefined {
  return (cp ?? str(process.env.SUBSTRAT_CP_URL) ?? currentEnvironment(cfg)?.controlPlaneUrl)?.replace(/\/$/, '');
}

/** `substrat login --list`: one line per stored environment, the current one starred — never a token. */
export function formatStoredLogins(cfg: CliConfig): string[] {
  const keys = Object.keys(cfg.environments).sort();
  if (keys.length === 0) return ['no environments stored — run `substrat login` (add --cp <url> for another control plane)'];
  const rows = keys.map((key) => {
    const login = cfg.environments[key]!;
    const credentials = [login.bearerToken ? 'browser session' : '', login.serviceToken ? 'service token' : '']
      .filter(Boolean)
      .join(' + ');
    return [
      key === cfg.current ? '*' : ' ',
      login.controlPlaneUrl,
      credentials || 'no credential',
      login.defaultTenant ? `workspace ${login.defaultTenant}` : 'no default workspace',
    ];
  });
  const width = (i: number): number => Math.max(...rows.map((row) => row[i]!.length));
  const lines = rows.map((row) => `${row[0]} ${row[1]!.padEnd(width(1))}  ${row[2]!.padEnd(width(2))}  ${row[3]}`.trimEnd());
  if (cfg.current === undefined) lines.push('no default environment — choose one with `substrat login --use <url>`');
  return lines;
}

export class NotSignedIn extends Error {}
export class SessionExpired extends Error {}

export interface ResolvedAuth {
  controlPlaneUrl: string;
  /** The auth header to send with an authenticated request. */
  header: Record<string, string>;
  /** Human description of how we authenticated (for the CLI to print). */
  as: string;
  /** 'session' = a per-human browser login (tenant-scoped); 'service' = the platform actor. */
  kind: 'session' | 'service';
  /** The workspace sent as `x-substrat-tenant`, if any: --tenant → SUBSTRAT_TENANT → this environment's default. */
  tenant?: string;
}

/**
 * Resolve the control-plane URL + the auth header, in precedence order:
 *   URL:   flag → SUBSTRAT_CP_URL → the current environment
 *   auth:  explicit service token (flag/env, for CI) → the stored browser session for THAT
 *          URL's environment → its stored service token
 * A browser session is sent as `Authorization: Bearer` (per-human, roster-gated); a
 * service token as `x-service-token` (the platform service actor). A login stored for one
 * control plane is never sent to another. Throws a clear, actionable error pointing at
 * `substrat login` rather than surfacing a 401 later.
 */
export function resolveAuth(flags: {
  cp?: string;
  token?: string;
  tenant?: string;
  /** false = never fall back to the stored defaultTenant (push — the project decides). */
  useDefaultTenant?: boolean;
}): ResolvedAuth {
  const cfg = loadConfig();
  const controlPlaneUrl = resolveControlPlaneUrl(flags.cp, cfg);
  if (!controlPlaneUrl) {
    throw new NotSignedIn(
      Object.keys(cfg.environments).length > 0
        ? 'no control-plane URL — pass --cp, set SUBSTRAT_CP_URL, or choose a stored environment with `substrat login --use <url>` (`substrat login --list` shows them)'
        : 'no control-plane URL — pass --cp, set SUBSTRAT_CP_URL, or run `substrat login`',
    );
  }
  const stored = environmentFor(cfg, controlPlaneUrl);

  // The workspace this command acts for: `--tenant` → SUBSTRAT_TENANT → this environment's
  // stored default (unless the caller opted out — push resolves its tenant from the project).
  // Sent with EVERY auth kind (#417): a browser session becomes a builder narrowed to it,
  // while a service token stays staff — the control plane then only uses the header to
  // resolve a bare slug to the workspace's `<tenantSlug>/<name>` registry id, so
  // `versions`/`promote` reach the same rows over either credential.
  const tenant =
    flags.tenant ??
    process.env.SUBSTRAT_TENANT ??
    (flags.useDefaultTenant === false ? undefined : stored?.defaultTenant);
  const withTenant = (header: Record<string, string>): Record<string, string> =>
    tenant ? { ...header, 'x-substrat-tenant': tenant } : header;
  const resolved = (header: Record<string, string>, how: string, kind: ResolvedAuth['kind']): ResolvedAuth => ({
    controlPlaneUrl,
    header: withTenant(header),
    as: tenant ? `${how} (workspace ${tenant})` : how,
    kind,
    ...(tenant ? { tenant } : {}),
  });

  const explicitService = flags.token ?? process.env.SUBSTRAT_SERVICE_TOKEN;
  if (explicitService) {
    // #387: a stray SUBSTRAT_SERVICE_TOKEN silently shadowed a fresh `substrat login` —
    // the highest-precedence credential won with no trace, and the session's absence
    // surfaced later as an inexplicable 401. An env var (unlike a typed --token flag)
    // is ambient state the caller may not know is set, so SAY when it overrides a
    // stored session, and when its value is an obvious copy-paste placeholder (`…`,
    // quotes, whitespace — never a real token). Warnings only: precedence is unchanged,
    // so CI that relies on the env var keeps working untouched.
    if (!flags.token) {
      if (stored?.bearerToken) {
        console.error(
          '⚠ using SUBSTRAT_SERVICE_TOKEN from the environment — your `substrat login` session is ignored\n' +
            '  (unset SUBSTRAT_SERVICE_TOKEN to use the session, or pass --token to make the override explicit).',
        );
      }
      if (/[\s…<>"'`]/.test(explicitService)) {
        console.error(
          '⚠ SUBSTRAT_SERVICE_TOKEN looks like a placeholder, not a real token — expect a 401 until it is fixed or unset.',
        );
      }
    }
    return resolved({ 'x-service-token': explicitService }, 'service token', 'service');
  }
  if (stored?.bearerToken) {
    return resolved({ authorization: `Bearer ${stored.bearerToken}` }, 'browser session', 'session');
  }
  if (stored?.serviceToken) {
    return resolved({ 'x-service-token': stored.serviceToken }, 'service token', 'service');
  }
  const others = Object.values(cfg.environments).map((login) => login.controlPlaneUrl);
  throw new NotSignedIn(
    `not signed in to ${controlPlaneUrl} — run \`substrat login --cp ${controlPlaneUrl}\` (browser), or pass --token / set SUBSTRAT_SERVICE_TOKEN for CI` +
      (others.length > 0 ? `\n  (signed in to: ${others.join(', ')} — \`substrat login --list\`)` : ''),
  );
}
