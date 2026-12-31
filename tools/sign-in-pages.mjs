#!/usr/bin/env node
/**
 * A page that offers a sign-in reads the session first, and tells "signed in without access here"
 * apart from "signed out".
 *
 * The owner of nearly every new app met the same page: they installed it from the dashboard,
 * opened it, signed in, landed back on it, and it still said "sign in". The install reserves the
 * owner seat for the installer's dashboard address (#3723); the app signs people in at the team's
 * own issuer, where the same person often has another address, so the sign-in seats nobody. A page
 * that only offers "sign in" then sends them back to the issuer, whose own session signs them
 * straight in again. The example pages had a sign-in link that never changed. No suite sees it: a
 * scenario drives the module, never a page.
 *
 * The rule, judged per app — every page source of one app together, since a link in one file and
 * the session read in another is one page:
 *   1. an app whose page sources link to `/api/auth/login` reads the session: `/api/me`, the
 *      generated client's `me()`, or an element that reads it (`<sub-auth-gate>`,
 *      `<sub-user-menu>`, `sessionAt`, `SessionStore`);
 *   2. and it handles the `no-access` answer, or reads the session through one of those elements,
 *      which handle it.
 *
 * In scope: the pages of every example (`examples/**\/public`), demo (`demos/*\/app`,
 * `demos/*\/site`), every scaffold template's `app/` (`TEMPLATE_LIST`) and the portal starter.
 * Server code that redirects to the login route is not a page. Generated files and tests are not read.
 *
 * `ALLOWED` names an app that does not meet a rule yet, with the rule and the reason. An entry that
 * meets its rule is refused too, so the list only shrinks.
 *
 *   node tools/sign-in-pages.mjs          exit 1 on an offence, 2 when it cannot run
 *   node --test tools/sign-in-pages.test.mjs   its fixtures
 *
 * Not yet in CI: running it there takes a root script and a step in .github/workflows/ci.yml, and a
 * change to either redeploys every demo on merge, so that wiring waits for the owner.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_LIST } from './template-sync.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Apps that do not meet a rule yet. `session`: it reads no session; `no-access`: it reads one but
 * cannot tell signed in without access from signed out. Each is covered meanwhile by the door's
 * own no-access page at the login callback (`workerDoor`'s `noAccessPage`, on by default).
 */
export const ALLOWED = {
  'demos/manyfold/app': { rule: 'no-access', reason: 'its door is not opted in to `unbound`; opting in changes a deployed /api/me answer' },
  'demos/ticket0/app': { rule: 'no-access', reason: 'its door is not opted in to `unbound`; opting in changes a deployed /api/me answer' },
  'demos/tock/app': { rule: 'no-access', reason: 'its door is not opted in to `unbound`; opting in changes a deployed /api/me answer' },
  'demos/start/site': { rule: 'session', reason: 'offers a sign-in on a 401 from the draft read, on the public homepage dialog' },
};

/** Every template `npm create substrat` writes: a page of one lives under its `app/`. */
const TEMPLATE_RELS = TEMPLATE_LIST.map((t) => t.rel);
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const PAGE_FILE = /\.(html|js|mjs|jsx|ts|tsx|vue|svelte)$/;
const SIGN_IN = /\/api\/auth\/login\b/;
const ELEMENT_READER = /<sub-auth-gate\b|\bsub-auth-gate\b|<sub-user-menu\b|\bSubAuthGate\b|\bsessionAt\(|\bSessionStore\b/;
const SESSION_READ = /\/api\/me\b|\.me\(\s*\)/;
const NO_ACCESS = /['"`]no-access['"`]/;

/** The app a tracked file belongs to, or null when it is not a page source in scope. */
export function appOf(file) {
  if (!PAGE_FILE.test(file) || /\.generated\.|(^|\/)(test|tests|__tests__|dist|node_modules)\/|\.test\.|\.spec\./.test(file)) return null;
  let m = file.match(/^(examples\/(?:[^/]+\/)+?public)\//);
  if (m) return m[1];
  m = file.match(/^(demos\/[^/]+\/(?:app|site))\//);
  if (m) return m[1];
  m = file.match(/^(packages\/portal-starter)\/(?:src\/|index\.html$)/);
  if (m) return m[1];
  for (const rel of TEMPLATE_RELS) {
    m = file.match(new RegExp(`^(${escaped(rel)}/app)/`));
    if (m) return m[1];
  }
  return null;
}

/** One app's sources, joined: the offence it has, or null. */
export function judge(sources) {
  const all = sources.join('\n');
  if (!SIGN_IN.test(all)) return null;
  const elements = ELEMENT_READER.test(all);
  if (!elements && !SESSION_READ.test(all)) return 'session';
  if (!elements && !NO_ACCESS.test(all)) return 'no-access';
  return null;
}

const WORDS = {
  session: 'links to /api/auth/login and reads no session (/api/me, the client\'s me(), <sub-auth-gate>, <sub-user-menu>)',
  'no-access':
    'links to /api/auth/login and cannot tell "signed in without access here" from signed out: handle the `no-access` answer (`unbound: true` on the door) or use <sub-auth-gate>',
};

/** Every offence and every stale allowlist entry, as lines to print. */
export function check(files, read, allowed = ALLOWED) {
  const apps = new Map();
  for (const f of files) {
    const app = appOf(f);
    if (app) apps.set(app, [...(apps.get(app) ?? []), f]);
  }
  const problems = [];
  for (const [app, list] of [...apps].sort(([a], [b]) => a.localeCompare(b))) {
    const offence = judge(list.map(read));
    const entry = allowed[app];
    if (offence && entry?.rule !== offence) problems.push(`${app}: ${WORDS[offence]}`);
    if (entry && entry.rule !== offence) problems.push(`${app}: is in ALLOWED for \`${entry.rule}\` but no longer offends it — remove the entry`);
  }
  for (const app of Object.keys(allowed)) if (!apps.has(app)) problems.push(`${app}: is in ALLOWED but has no page sources — remove the entry`);
  return problems;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  let files;
  try {
    // Tracked and untracked (not ignored) alike, so a new page is judged before it is staged; a tracked
    // file deleted in the working tree is skipped.
    files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'examples', 'demos', 'packages/portal-starter', ...TEMPLATE_RELS], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((f) => f && existsSync(resolve(ROOT, f)));
  } catch (err) {
    console.error(`sign-in-pages: cannot list the tracked files: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  const problems = check(files, (f) => readFileSync(resolve(ROOT, f), 'utf8'));
  if (problems.length > 0) {
    for (const p of problems) console.error(`sign-in-pages: ${p}`);
    console.error('\nA page that offers "sign in" to someone the issuer already signed in sends them straight back, signed in again.');
    process.exit(1);
  }
  for (const [app, { rule, reason }] of Object.entries(ALLOWED)) console.log(`sign-in-pages: allowed ${app} (${rule}): ${reason}`);
  console.log('sign-in-pages: every page that offers a sign-in reads the session and tells no access from signed out.');
}
