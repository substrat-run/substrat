#!/usr/bin/env node
/**
 * The signers' release gate (RFC wire-signing §7, follow-on 4's last part): before a signer — the
 * router or the control plane — is deployed, read every environment's down-channel and, while any of
 * them may be `signed-only`, refuse a signer whose `sign` flag is off, or a build that would not sign.
 * In `signed-only` a deployment accepts a call down only on a valid envelope, so a signer that stops
 * signing takes every vertical in that environment down with it.
 *
 * The control plane cannot refuse this itself: it does not deploy the router or itself. So the gate
 * lives in each signer's own deploy, `cf:deploy` and `cf:deploy:test`, which both workflows run. A
 * rollback made outside them (`wrangler rollback`, a dashboard deploy) is not gated: it is §8's page,
 * and is fixed by rolling forward.
 *
 * ## What it can read, and what it cannot
 *
 * Every value here is a worker secret, and Cloudflare never returns a secret's value: only its name.
 *
 * - **An environment's down-channel.** `WIRE_DOWN_CHANNEL` on that environment's control plane asks for
 *   the flip (follow-on 7). Set, its value is unreadable, so the environment **may be** `signed-only`
 *   and the gate holds. Absent, it is `dual`. A control plane whose secrets cannot be read may be
 *   either, and holds too. A control plane that does not exist is no environment.
 *   The walk, not the setting, makes the flip, so after a revert (the setting deleted) a script stays
 *   `signed-only` until a walk takes it back: revert, walk, then touch `sign` (`secrets/wire-keys.md`).
 * - **The signer's `sign` flag.** `WIRE_SIGN` absent is off (unset is off, RFC §5), and is refused.
 *   Set, its value is unreadable: an explicit `off` written over `on` is not seen here.
 * - **Whether the build signs.** The bundle `wrangler deploy --dry-run` writes, read for two marks a
 *   signer cannot drop without dropping signing: the read of its `WIRE_SIGN` flag, and the `wire-sign`
 *   line each signature writes. A proxy, not a proof: it catches the signer leaving the bundle (a
 *   revert of the signing code, a release from before it), not a signer that signs wrongly, which the
 *   signers' own suites hold. Bundled only while an environment may be `signed-only`.
 *
 * Fails closed: what it cannot read holds the gate, and a held gate needs the flag set and a build that
 * signs, which every release since step 2 is. So a deploy is refused only when signing would stop.
 *
 * Usage (from the signer's directory, after tools/wrangler-config.mjs wrote its config):
 *   node ../../tools/wire-release-gate.mjs --signer router|control-plane --config wrangler.generated.jsonc [--env test]
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJsonc } from './jsonc.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The control plane's setting that asks for the flip (follow-on 7). */
export const DOWN_CHANNEL_SECRET = 'WIRE_DOWN_CHANNEL';
/** A signer's `sign` flag, on both signers (RFC §5). */
export const SIGN_SECRET = 'WIRE_SIGN';

/**
 * The marks a signer's bundle carries while it signs: the read of its flag, and the line each
 * signature writes (`{ router: 'wire-sign' }`, `{ substrat: 'wire-sign' }`). Renaming either in the
 * signer's source is a change to make here in the same PR.
 */
export const SIGNER_MARKS = [
  { what: 'the read of its WIRE_SIGN flag', pattern: /\bWIRE_SIGN\b/ },
  { what: 'the wire-sign line each signature writes', pattern: /["'`]wire-sign["'`]/ },
];

/**
 * One environment's down-channel, from its control plane's secret names: `null` when they could not
 * be read, `'absent'` when the control plane does not exist.
 *
 * @param {ReadonlySet<string> | null | 'absent'} names
 * @returns {'dual' | 'may-be-signed-only' | 'unknown'}
 */
export function environmentState(names) {
  if (names === 'absent') return 'dual';
  if (names === null) return 'unknown';
  return names.has(DOWN_CHANNEL_SECRET) ? 'may-be-signed-only' : 'dual';
}

/**
 * The signer's `sign` flag, from its own secret names.
 *
 * @param {ReadonlySet<string> | null | 'absent'} names
 * @returns {'set' | 'off' | 'unknown'}
 */
export function signFlag(names) {
  if (names === 'absent') return 'off';
  if (names === null) return 'unknown';
  return names.has(SIGN_SECRET) ? 'set' : 'off';
}

/**
 * The marks a bundle's modules lack (empty when it signs).
 *
 * @param {readonly string[]} texts
 */
export function bundleMissing(texts) {
  return SIGNER_MARKS.filter((m) => !texts.some((t) => m.pattern.test(t))).map((m) => m.what);
}

/**
 * The gate. Holds while any environment may be `signed-only` or cannot be read; then refuses a
 * signer whose flag is off or unreadable, and a build that lacks a mark or could not be bundled.
 *
 * @param {{
 *   signer: string;
 *   environments: readonly { name: string; state: 'dual' | 'may-be-signed-only' | 'unknown' }[];
 *   sign: 'set' | 'off' | 'unknown';
 *   bundle?: { missing: readonly string[] } | { unread: string };
 * }} input
 * @returns {{ held: readonly string[]; refusals: readonly string[] }}
 */
export function gateVerdict({ signer, environments, sign, bundle }) {
  const held = environments
    .filter((e) => e.state !== 'dual')
    .map((e) => (e.state === 'unknown' ? `${e.name}: its control plane's secrets could not be read` : `${e.name}: ${DOWN_CHANNEL_SECRET} is set, so it may be signed-only`));
  if (held.length === 0) return { held, refusals: [] };
  const refusals = [];
  if (sign === 'off') refusals.push(`${signer}'s ${SIGN_SECRET} is not set: unset is off, and a signer that stops signing refuses every call down to a signed-only deployment`);
  if (sign === 'unknown') refusals.push(`${signer}'s secrets could not be read, so whether it still signs is unknown`);
  if (!bundle) refusals.push(`${signer}'s build was not read`);
  else if ('unread' in bundle) refusals.push(`${signer}'s build could not be bundled to be read: ${bundle.unread}`);
  else for (const what of bundle.missing) refusals.push(`${signer}'s build lacks ${what}: it would not sign`);
  return { held, refusals };
}

// ── The reads ────────────────────────────────────────────────────────────────────────

/** Same flat-env parse as scripts/secrets.mjs, for the account id a local deploy reads. */
function envFileValue(path, key) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0 || line.slice(0, eq).trim() !== key) continue;
    let v = line.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    return v === '' ? undefined : v;
  }
  return undefined;
}

/** A script's name in one wrangler environment: its own `name`, else wrangler's `<name>-<env>`. */
export function scriptName(config, env) {
  if (!env) return config.name;
  return config.env?.[env]?.name ?? `${config.name}-${env}`;
}

/** The names of a deployed script's secrets; `'absent'` when the script does not exist; `null` when they could not be read. */
function secretNames(script, { cwd, account }) {
  const res = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'list', '--name', script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: account },
  });
  const text = String(res.stdout ?? '') + String(res.stderr ?? '');
  // Only Cloudflare's own answer for a missing script is no environment: anything else (a missing
  // wrangler, a token without access, a network failure) is not evidence, and reads as unknown.
  if (res.status !== 0) return scriptMissing(text) ? 'absent' : null;
  try {
    const list = JSON.parse(res.stdout.slice(res.stdout.indexOf('[')));
    return new Set(list.map((x) => x.name));
  } catch {
    return null;
  }
}

/** Whether a failed wrangler call says the script does not exist (Cloudflare's code 10007), and nothing weaker. */
export function scriptMissing(text) {
  return /\[code: 10007\]/.test(text) || /this worker does not exist on your account/i.test(text);
}

function filesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else if (/\.(m?js|cjs)$/.test(entry)) out.push(path);
  }
  return out;
}

/** The bundle `wrangler deploy --dry-run` writes for this deploy, read as text. */
function bundleOf({ cwd, config, env }) {
  const outdir = mkdtempSync(join(tmpdir(), 'wire-release-gate-'));
  try {
    const res = spawnSync(
      'pnpm',
      ['exec', 'wrangler', 'deploy', '-c', config, ...(env ? ['--env', env] : []), '--dry-run', '--outdir', outdir, '--x-provision=false'],
      { cwd, encoding: 'utf8' },
    );
    if (res.status !== 0) return { unread: `wrangler deploy --dry-run exited ${res.status}` };
    const texts = filesUnder(outdir).map((f) => readFileSync(f, 'utf8'));
    if (texts.length === 0) return { unread: 'the dry run wrote no module' };
    return { missing: bundleMissing(texts) };
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}

function main(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i !== -1 ? argv[i + 1] : undefined;
  };
  const signer = flag('signer');
  const config = flag('config');
  const env = flag('env');
  if ((signer !== 'router' && signer !== 'control-plane') || !config) {
    console.error('usage: wire-release-gate.mjs --signer router|control-plane --config <generated config> [--env <name>]');
    return 2;
  }
  const cwd = process.cwd();
  const fromEnv = (key) => (process.env[key] ? process.env[key] : undefined);
  const account = fromEnv('CLOUDFLARE_ACCOUNT_ID') ?? envFileValue(join(ROOT, 'secrets/platform.prod.env'), 'CF_ACCOUNT_ID');

  // Every environment's control plane: the committed config names them all, whichever this deploy is.
  const cp = parseJsonc(readFileSync(join(ROOT, 'apps/control-plane/wrangler.jsonc'), 'utf8'));
  const envs = [undefined, ...Object.keys(cp.env ?? {})];
  const environments = envs.map((e) => {
    const script = scriptName(cp, e);
    return { name: e ?? 'prod', state: account ? environmentState(secretNames(script, { cwd, account })) : 'unknown' };
  });
  const own = parseJsonc(readFileSync(join(cwd, config), 'utf8'));
  const first = gateVerdict({ signer, environments, sign: 'set', bundle: { missing: [] } });
  if (first.held.length === 0) {
    console.log(`wire-release-gate: no environment may be signed-only (${environments.map((e) => e.name).join(', ')}): ${signer} deploys ungated.`);
    return 0;
  }
  const sign = account ? signFlag(secretNames(scriptName(own, env), { cwd, account })) : 'unknown';
  const bundle = bundleOf({ cwd, config, env });
  const verdict = gateVerdict({ signer, environments, sign, bundle });
  for (const h of verdict.held) console.log(`wire-release-gate: held — ${h}`);
  if (!account) console.log('wire-release-gate: no account id to read with (CLOUDFLARE_ACCOUNT_ID, or CF_ACCOUNT_ID in secrets/platform.prod.env)');
  if (verdict.refusals.length === 0) {
    console.log(`wire-release-gate: ${signer} keeps signing: its flag is set and its build carries the signer.`);
    return 0;
  }
  console.error(`\nwire-release-gate: refusing to deploy ${signer} — an environment may be signed-only, and:`);
  for (const r of verdict.refusals) console.error(`  - ${r}`);
  console.error(`
  In signed-only a deployment accepts a call down only on a valid envelope (RFC wire-signing §7).
  Revert the flip first: delete the control plane's ${DOWN_CHANNEL_SECRET}, deploy it, and walk the
  fleet so every script is dual again (secrets/wire-keys.md, "The flip to signed-only"). Then deploy.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
