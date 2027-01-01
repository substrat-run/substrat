/**
 * What a command line may say, decided once and before any command runs.
 *
 * Two slips used to reach a control plane the person did not name, both with the stored
 * "current" environment answering instead:
 *
 * - `--cp=<url>` / `--tenant=<id>` (the `=` spelling). `flag()` reads `--name value` only, so
 *   the `=` form was no flag at all and the command fell back to the saved login — a read
 *   answered from the wrong environment, and a write would have acted on it.
 * - a flag a command never reads (`substrat model --cp …`), which nothing refused.
 *
 * `normalizeArgv` gives the `=` spelling the meaning it has everywhere else, and `checkArgv`
 * refuses any `--flag` the command does not take. `COMMANDS` is the one list, so a command that
 * is not in it fails `args.test.ts`, which compares it with the dispatch and with `USAGE`.
 */

/** The flags that choose an environment and a credential. A command lists them only if it uses them. */
export const ENVIRONMENT_FLAGS = ['cp', 'tenant', 'token'] as const;

const env = (...rest: string[]): readonly string[] => [...ENVIRONMENT_FLAGS, ...rest];

/**
 * Every command word the CLI dispatches and the `--flags` it takes (without the dashes).
 * `environment: true` marks a command that talks to a control plane: it resolves the target
 * through `resolveAuth`, so each of its calls goes to the URL and workspace the line names.
 * A command with `environment: false` takes no `--cp`/`--tenant`/`--token`, so none is ignored.
 */
export const COMMANDS: Readonly<Record<string, { flags: readonly string[]; environment: boolean }>> = {
  login: { environment: true, flags: ['cp', 'token', 'workspace', 'fresh', 'list', 'use', 'json'] },
  logout: { environment: false, flags: ['cp'] },
  whoami: { environment: true, flags: env('json', 'dashboard') },
  workspaces: { environment: true, flags: env('json', 'dashboard') },
  doctor: { environment: false, flags: ['fix'] },
  versions: { environment: true, flags: env() },
  review: { environment: true, flags: env('json', 'wait', 'base', 'slug') },
  installs: { environment: true, flags: env('json', 'active') },
  install: { environment: true, flags: env('json', 'config', 'use', 'host', 'name', 'people-master') },
  update: { environment: true, flags: env('json', 'snapshot', 'ack-export-break') },
  push: {
    environment: true,
    flags: env(
      'json', 'allow-fork', 'allow-unserved-ui', 'allow-unswept-schedules', 'check', 'follow', 'promote',
      'skip-lint', 'store-drivers', 'name', 'slug', 'version', 'strict', 'require-data-loss-check', 'require-generated-entry', 'async-build',
    ),
  },
  promote: {
    environment: true,
    flags: env(
      'json', 'review-only', 'version', 'channel', 'review', 'ack-permissions', 'ack-migrations',
      'ack-export-break', 'ack-entitlement-change', 'without-copy', 'copy-skipped', 'no-copy', 'earlier-major', 'earlier-major-ends',
    ),
  },
  status: { environment: true, flags: env('json') },
  changes: { environment: true, flags: env('json') },
  clone: { environment: true, flags: env('json', 'dashboard') },
  repo: { environment: true, flags: env('json', 'undo', 'dashboard') },
  'git-credential': { environment: true, flags: env('dashboard') },
  dashboard: { environment: true, flags: env('dashboard', 'all-workspaces', 'versions') },
  publish: { environment: true, flags: env() },
  unpublish: { environment: true, flags: env() },
  'store-driver': {
    environment: true,
    flags: env(
      'json', 'deploy-finished', 'emergency', 'foundation', 'kind', 'wait', 'commit', 'dir', 'entry', 'class-name',
      'driver', 'sha256', 'isolation-review', 'reason', 'schema', 'source-references', 'operation',
    ),
  },
  connection: {
    environment: true,
    flags: env('scope', 'operation', 'permission', 'organization-id', 'currency', 'horizon-years', 'from-year', 'to-year', 'folder'),
  },
  scope: {
    environment: true,
    flags: env(
      'json', 'abandon-data', 'accept-empty-cells', 'accept-schema-loss', 'ack-export-break', 'ack-migrations', 'canonical', 'full', 'snapshot', 'system-held',
      'domain', 'file', 'out', 'principal', 'review', 'role', 'surface', 'to', 'version', 'vertical',
    ),
  },
  hostnames: { environment: true, flags: env('json', 'surface', 'domain', 'scope', 'canonical') },
  entitlements: { environment: true, flags: env('json', 'plan', 'quota', 'expires') },
  billing: { environment: true, flags: env('json', 'reason', 'until') },
  preview: {
    environment: true,
    flags: env(
      'ack-migrations', 'ack-permissions', 'allow-unserved-ui', 'allow-unswept-schedules', 'empty', 'keep-world',
      'refresh', 'seed', 'skip-lint', 'require-data-loss-check', 'async-build', 'max-rows', 'review', 'sample', 'sample-over-cap', 'slug', 'source-scope', 'surface', 'tag',
      'ttl', 'version', 'version-id',
    ),
  },
  environment: {
    environment: true,
    flags: env('ack-migrations', 'ack-permissions', 'delete-data', 'remove', 'review', 'slug', 'version', 'tag', 'ttl', 'yes'),
  },
  env: {
    environment: true,
    flags: env('ack-migrations', 'ack-permissions', 'delete-data', 'remove', 'review', 'slug', 'version', 'tag', 'ttl', 'yes'),
  },
  // `dev` and `serve` reach a control plane only for the model relay, which needs a session.
  dev: { environment: true, flags: ['cp', 'tenant', 'no-trace', 'no-models', 'any-outbound', 'connectors'] },
  serve: { environment: true, flags: ['cp', 'tenant', 'port', 'issuer', 'peer', 'no-models', 'any-outbound', 'peer-query-only', 'record-peers'] },
  recording: { environment: false, flags: ['secret-env'] },
  init: { environment: false, flags: ['cp', 'branch', 'ci', 'out', 'path', 'previews', 'release', 'slug', 'force'] },
  model: { environment: false, flags: ['out'] },
  changeset: { environment: false, flags: ['check', 'json', 'base', 'summary'] },
  concept: { environment: false, flags: ['check'] },
  plan: { environment: false, flags: ['json', 'base', 'why', 'approve', 'by'] },
  entry: { environment: false, flags: ['check'] },
  client: { environment: false, flags: ['check', 'out', 'from'] },
  surface: { environment: false, flags: ['check'] },
  version: { environment: false, flags: [] },
  help: { environment: false, flags: [] },
};

/**
 * `--name=value` → `--name`, `value`, up to a bare `--` (what follows is passed through as given).
 * Only a long option's own name is split: a value containing `=` (`--config key=value`) is no option.
 */
export function normalizeArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  let rest = false;
  for (const token of argv) {
    if (rest) {
      out.push(token);
      continue;
    }
    if (token === '--') rest = true;
    const m = /^(--[A-Za-z][A-Za-z0-9-]*)=([\s\S]*)$/.exec(token);
    if (m) out.push(m[1]!, m[2]!);
    else out.push(token);
  }
  return out;
}

/**
 * Refuse a `--flag` the command does not take, with the flags it does. Returns the message, or
 * undefined. A word that is no command is left to the dispatch's own "unknown command".
 * `--help`/`-h` never reach here (decided before), and a bare `--` ends the options.
 */
export function unknownFlag(argv: readonly string[]): string | undefined {
  const command = argv[0];
  const spec = command === undefined ? undefined : COMMANDS[command];
  if (!spec) return undefined;
  for (const token of argv.slice(1)) {
    if (token === '--') return undefined;
    if (!token.startsWith('--')) continue;
    const name = token.slice(2);
    if (name === 'help' || spec.flags.includes(name)) continue;
    const takes = spec.flags.length > 0 ? `it takes ${spec.flags.map((f) => `--${f}`).join(', ')}` : 'it takes no options';
    const environmentHint = (ENVIRONMENT_FLAGS as readonly string[]).includes(name)
      ? ' — it does not talk to a control plane, so a --cp/--tenant/--token here would be ignored'
      : '';
    return `unknown option --${name} for 'substrat ${command}'${environmentHint}; ${takes}`;
  }
  return undefined;
}
