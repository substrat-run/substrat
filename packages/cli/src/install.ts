/**
 * `substrat install <slug>` and `substrat update <slug|scopeId>` (#4599): install an app the workspace
 * owns, and move an install to the app's current prod version, without a visit to the dashboard.
 *
 * Both run on the control plane, as the person signed in (`substrat login`), through the sequence the
 * dashboard's Install and Update buttons run, so they meet the same refusals. Where the dashboard's
 * form would ask a question — which install a dependent takes its people from, which install a
 * contract use binds to — the control plane refuses instead and names the flag that answers it.
 */
import { APP_INSTALL_CHOICE_REASON, HOME_SCOPE_TYPE, type AppInstallAnswer, type AppUpdateAnswer } from '@substrat-run/contracts';
import { planeFor, refusalBody, viaPlane, walkAll } from './plane.js';
import { refusalText } from './scope.js';

/** `KEY=VALUE` → [key, value], split at the first `=`: a value may itself hold one. */
function pairOf(flag: string, raw: string, at: 'first' | 'last'): [string, string] {
  const i = at === 'first' ? raw.indexOf('=') : raw.lastIndexOf('=');
  if (i <= 0) throw new Error(`${flag} takes KEY=VALUE, got '${raw}'`);
  return [raw.slice(0, i), raw.slice(i + 1)];
}

/** The `--config` and `--use` values as the request carries them. A key given twice is refused, not overwritten. */
export function pairsOf(flag: string, values: readonly string[], at: 'first' | 'last' = 'first'): Record<string, string> | undefined {
  if (values.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const raw of values) {
    const [key, value] = pairOf(flag, raw, at);
    if (key in out) throw new Error(`${flag} names ${key} twice`);
    out[key] = value;
  }
  return out;
}

export async function installApp(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  slug: string;
  name?: string | undefined;
  config: readonly string[];
  peopleMaster?: string | undefined;
  host?: string | undefined;
  /** `<contract>=<scopeId>`, split at the LAST `=`: a contract name holds none, a scope id none either. */
  use: readonly string[];
  json: boolean;
}): Promise<AppInstallAnswer> {
  const config = pairsOf('--config', opts.config);
  const uses = pairsOf('--use', opts.use, 'last');
  const answer = await viaPlane(
    () =>
      planeFor(opts.controlPlaneUrl, opts.header).installApp(opts.tenantId, {
        vertical: opts.slug,
        ...(opts.name ? { name: opts.name } : {}),
        ...(config ? { config } : {}),
        ...(opts.peopleMaster ? { peopleMaster: opts.peopleMaster } : {}),
        ...(opts.host ? { host: opts.host } : {}),
        ...(uses ? { uses } : {}),
      }),
    (e) => {
      const body = refusalBody(e) as { reason?: string; candidates?: { scopeId: string; name: string }[] } | null;
      const text = refusalText(body, `install refused: ${e.status} ${e.statusText}`);
      // A choice it was not given: the detail names the flag; the installs it may name, one per line.
      const listed = body?.reason === APP_INSTALL_CHOICE_REASON && body.candidates?.length
        ? `\n${body.candidates.map((c) => `  ${c.scopeId}  ${c.name}`).join('\n')}`
        : '';
      return new Error(text + listed);
    },
  );
  if (opts.json) {
    console.log(JSON.stringify(answer, null, 2));
    return answer;
  }
  console.log(`✓ installed '${answer.name}' (${answer.vertical}) as ${answer.app_scope_id}`);
  console.log(answer.hostname ? `  https://${answer.hostname}` : '  no hostname could be bound: add one under the app’s Domains in the dashboard');
  console.log(
    answer.ownerSeat === 'reserved'
      ? '  the owner seat waits for your sign-in: open it and sign in as yourself'
      : answer.ownerSeat === 'unknown'
        ? '  This install resumed after provisioning. The owner seat reservation could not be verified.'
        : '  this app could not hold its owner seat for you: the first person to sign in takes it, so sign in first',
  );
  for (const problem of answer.problems) console.log(`⚠ ${problem}`);
  return answer;
}

/** A ULID is a scope id; anything else names an app. */
const SCOPE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * The install `target` names: a scope id as given, or the workspace's one live install of an app,
 * matched tail-tolerantly as `substrat installs` matches it. Several installs are refused, naming each,
 * since moving one the person did not mean is the hand-off this command exists to avoid.
 */
export async function installTarget(controlPlaneUrl: string, header: Record<string, string>, tenantId: string, target: string): Promise<string> {
  if (SCOPE_ID.test(target)) return target;
  const client = planeFor(controlPlaneUrl, header);
  const scopes = await walkAll((page) => client.listScopes(tenantId, page));
  const installs = scopes.filter(
    (s) => s.status === 'active' && !s.forkedFrom && s.kind !== 'preview' &&
      s.parentScopeId == null && (s.scopeType == null || s.scopeType === HOME_SCOPE_TYPE) && (s.vertical === target || (s.vertical ?? '').endsWith(`/${target}`)),
  );
  if (installs.length === 1) return installs[0]!.id;
  if (installs.length === 0) throw new Error(`no live install of '${target}' in this workspace: \`substrat installs ${target}\` lists them`);
  throw new Error(
    `this workspace has ${installs.length} installs of '${target}': name one by its scope id\n` +
      installs.map((s) => `  ${s.id}  ${s.name}`).join('\n'),
  );
}

export async function updateInstall(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  target: string;
  snapshot: boolean;
  ackExportBreak: boolean;
  json: boolean;
}): Promise<AppUpdateAnswer> {
  const scopeId = await installTarget(opts.controlPlaneUrl, opts.header, opts.tenantId, opts.target);
  const answer = await viaPlane(
    () =>
      planeFor(opts.controlPlaneUrl, opts.header).updateInstall(opts.tenantId, scopeId, {
        ...(opts.snapshot ? { snapshot: true } : {}),
        ...(opts.ackExportBreak ? { acknowledge: { exportBreak: true } } : {}),
      }),
    // #1756: the apps a move would break are named, so --ack-export-break is an informed answer.
    (e) => {
      const body = refusalBody(e) as { exportBreaks?: unknown } | null;
      const hint = body?.exportBreaks ? '\n  update again with --ack-export-break to move it anyway' : '';
      return new Error(refusalText(body, `update refused: ${e.status} ${e.statusText}`) + hint);
    },
  );
  if (opts.json) {
    console.log(JSON.stringify(answer, null, 2));
    return answer;
  }
  console.log(
    answer.updated
      ? `✓ ${scopeId} moved ${answer.previousVersion ?? '—'} → ${answer.version ?? '—'}`
      : `${scopeId} already runs the prod version${answer.version ? ` (${answer.version})` : ''}: nothing to move`,
  );
  return answer;
}
