#!/usr/bin/env node
/**
 * The standing local workerd environment: `pnpm local-env <start|stop|reset|status|prove>`.
 *
 * What it is, in the repo's own terms and no new host form: Todo as a pushed-style vertical
 * (`substrat.entry.scopes: "new-supervised"`, so a new scope runs as a facet under the supervisor and
 * an old one stays an object) served by the pinned `workerd` over the config `substrat serve` derives
 * (`localConfigFor`), provisioned and signed in through `@substrat-run/dev-issuer` by the same
 * `localPlatform` calls `substrat serve` makes. Nothing here is Cloudflare. See README.md for what that
 * cannot show.
 *
 * One resident process (the keeper) holds the issuer, the public routers and the ceilings, and keeps the
 * workerd nodes it was asked to keep. It binds 127.0.0.1 only, keeps its state under
 * `~/.substrat-local/workerd-env` (override: LOCAL_ENV_DIR), and stops itself after LOCAL_ENV_IDLE_MIN
 * minutes with no request, so it never sits there slowing the other workers.
 *
 * Needs `pnpm build` of the packages Todo and the CLI depend on first.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TODO = join(ROOT, 'demos', 'todo');
/** The scratch copy of Todo the environment runs; gitignored build output (`.workerd-uploaded/`). */
const PROJECT = join(TODO, '.workerd-uploaded', 'local-env');

import { CONFIG, ISSUER } from './config.mjs';
import { assertHome, childEnv, isOurs, writeMarker } from './safety.mjs';
const WORKERD_VERSION = '1.20261217.1';

const paths = (home = CONFIG.home) => ({
  state: join(home, 'state.json'),
  control: join(home, 'control.json'),
  log: join(home, 'keeper.log'),
  owner: join(home, 'owner.json'),
  build: join(home, 'build'),
  config: join(home, 'build', 'config.capnp'),
  node: (n) => join(home, 'nodes', n),
  outbox: join(home, 'outbox'),
});
const P = paths();
const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
/** Replaced by rename, so a reader never meets a half-written file. */
const writeJson = (file, value) => {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
};
/** A process this environment started: its pid, and a fragment only its own command line holds. */
const keeperTag = () => `keeper ${CONFIG.home}`;
const nodeTag = (name) => `do-storage=${P.node(name)}`;
const s3Tag = () => join(CONFIG.home, 's3', 'data');
const alive = (pid, tag) => isOurs(pid, tag);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function workerdBin() {
  const dir = join(ROOT, 'node_modules', '.pnpm', `workerd@${WORKERD_VERSION}`, 'node_modules', 'workerd', 'bin', 'workerd');
  if (!existsSync(dir)) throw new Error(`workerd ${WORKERD_VERSION} is not installed: run pnpm install --filter @substrat-run/demo-todo...`);
  return dir;
}

/** Todo, copied and declared `new-supervised`, its generated entry rendered and its facet packaged. */
async function prepareProject(cluster) {
  rmSync(PROJECT, { recursive: true, force: true });
  mkdirSync(PROJECT, { recursive: true });
  for (const d of ['src', 'spec']) cpSync(join(TODO, d), join(PROJECT, d), { recursive: true });
  const pkg = JSON.parse(readFileSync(join(TODO, 'package.json'), 'utf8'));
  const { client: _c, conformance: _k, ...substrat } = pkg.substrat;
  const { build: _b, assets: _a, ...runtimeNeeds } = substrat.runtimeNeeds;
  // Todo declares a refresh token for a peer call as the person; this copy has no peer to call.
  const { refreshTokens: _t, ...entry } = substrat.entry;
  const out = {
    name: `${pkg.name}-local-env`,
    version: pkg.version,
    private: true,
    type: pkg.type,
    dependencies: pkg.dependencies,
    devDependencies: pkg.devDependencies,
    substrat: { ...substrat, runtimeNeeds, entry: { ...entry, scopes: 'new-supervised' } },
  };
  writeFileSync(join(PROJECT, 'package.json'), `${JSON.stringify(out, null, 2)}\n`);
  const cli = (f) => import(pathToFileURL(join(ROOT, 'packages', 'cli', 'dist', f)).href);
  const { emitEntry } = await cli('entry.js');
  await emitEntry(PROJECT);
  const { bundleScopeFacet } = await cli('scope-facet.js');
  const { localConfigFor } = await cli('serve.js');
  const secret = readJson(P.owner, {}).secret;
  // The move of a scope into a facet and back, which the platform switches on per app (scope-facets.md §6).
  const cfg = localConfigFor(PROJECT, secret, { SUBSTRAT_SCOPE_FACET_MOVE: 'on' }, await bundleScopeFacet(PROJECT));
  // API only: no web app is built here. `writeCapnp` is the one translation to workerd's own config.
  const { writeCapnp } = await import('./capnp.mjs');
  await writeCapnp(cfg, P.build, { cluster: cluster ?? false });
}

async function start() {
  const state = readJson(P.state, null);
  if (state && alive(state.keeper, keeperTag())) return console.log('already running; see `status`');
  workerdBin();
  mkdirSync(CONFIG.home, { recursive: true });
  writeMarker(CONFIG.home);
  mkdirSync(P.node('a'), { recursive: true });
  mkdirSync(P.node('b'), { recursive: true });
  mkdirSync(P.outbox, { recursive: true });
  const cluster = process.argv.includes('--cluster');
  if (!existsSync(P.owner)) {
    const { localUlid } = await import(pathToFileURL(join(ROOT, 'packages', 'cli', 'dist', 'serve.js')).href);
    const secret = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    writeJson(P.owner, { owner: localUlid(), secret });
  }
  await prepareProject(cluster);
  writeJson(P.control, { cluster, want: cluster ? { a: true, b: true } : { a: true, b: false } });
  const tsx = join(TODO, 'node_modules', '.bin', 'tsx');
  const logFd = (await import('node:fs')).openSync(P.log, 'a');
  const keeper = spawn(tsx, [fileURLToPath(import.meta.url), 'keeper', CONFIG.home], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: childEnv({ LOCAL_ENV_DIR: CONFIG.home }),
  });
  keeper.unref();
  writeJson(P.state, { keeper: keeper.pid, startedAt: new Date().toISOString(), nodes: {}, lastRequest: Date.now() });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const s = readJson(P.state, {});
    if (s.ready) return status();
    if (!alive(keeper.pid, keeperTag())) {
      await stop(); // whatever it started before it failed goes with it
      throw new Error(`the keeper exited; see ${P.log}`);
    }
    await sleep(500);
  }
  await stop();
  throw new Error(`not ready in 120 s; see ${P.log}`);
}

/** Signal `pid` only while it is still the process `tag` names: a pid the system has reused is left alone. */
function signal(pid, tag, sig = 'SIGTERM') {
  if (!isOurs(pid, tag)) return false;
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
}

/** Every process the state file names, each only if it is still ours. */
const named = (state) => [
  [state?.keeper, keeperTag()],
  ...Object.entries(state?.nodes ?? {}).map(([n, v]) => [v?.pid, nodeTag(n)]),
  [state?.s3?.pid, s3Tag()],
];

async function stop() {
  const state = readJson(P.state, null);
  if (!existsSync(CONFIG.home)) return console.log('stopped (nothing was running)');
  const mine = () => named(readJson(P.state, state)).filter(([pid, tag]) => alive(pid, tag));
  if (alive(state?.keeper, keeperTag())) {
    signal(state.keeper, keeperTag());
    const deadline = Date.now() + 20_000;
    while (alive(state.keeper, keeperTag()) && Date.now() < deadline) await sleep(200);
  }
  for (const [pid, tag] of mine()) signal(pid, tag); // a node or the store the keeper did not take down
  const deadline = Date.now() + 10_000;
  while (mine().length > 0 && Date.now() < deadline) await sleep(200);
  for (const [pid, tag] of mine()) signal(pid, tag, 'SIGKILL');
  writeJson(P.state, {});
  console.log('stopped');
}

function rssMb(pid) {
  const r = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' });
  return r.status === 0 ? Math.round(Number(r.stdout.trim()) / 1024) : null;
}
function diskMb() {
  const r = spawnSync('du', ['-sk', CONFIG.home], { encoding: 'utf8' });
  return r.status === 0 ? Math.round(Number(r.stdout.split('\t')[0]) / 1024) : null;
}

function status() {
  const s = readJson(P.state, {});
  const running = alive(s.keeper, keeperTag());
  const lines = [`environment: ${running ? 'running' : 'stopped'}  (data: ${CONFIG.home})`];
  if (running) {
    lines.push(`sign-in:     ${ISSUER}  (people: ada, bjorn, cleo)`);
    for (const [n, node] of Object.entries(s.nodes ?? {})) {
      const up = alive(node.pid, nodeTag(n));
      lines.push(`node ${n}:      ${up ? `pid ${node.pid}, ${rssMb(node.pid)} MB of ${CONFIG.memMb}` : 'down'}  http://127.0.0.1:${CONFIG.nodes[n].public}${node.cluster ? `  cluster 127.0.0.1:${CONFIG.nodes[n].cluster}` : ''}`);
    }
    lines.push(`disk:        ${diskMb()} MB of ${CONFIG.diskMb}`);
    const idle = Math.round((Date.now() - (s.lastRequest ?? Date.now())) / 60000);
    lines.push(`idle:        ${idle} min; stops itself at ${CONFIG.idleMin}`);
    if (s.s3) lines.push(`bucket:      http://127.0.0.1:${CONFIG.s3Port} (${s.s3.pid ? `pid ${s.s3.pid}` : 'external'})`);
  }
  console.log(lines.join('\n'));
  return running ? 0 : 1;
}

async function reset() {
  if (!existsSync(CONFIG.home)) return console.log('reset: nothing to remove');
  await stop();
  rmSync(CONFIG.home, { recursive: true, force: true });
  rmSync(PROJECT, { recursive: true, force: true });
  console.log('reset: data folder and scratch copy removed');
}

/** `node <a|b> <stop|kill|start>`: one node, for the failover proof and by hand. */
async function nodeCommand(name, verb) {
  const s = readJson(P.state, {});
  const control = readJson(P.control, { want: {} });
  if (!CONFIG.nodes[name]) throw new Error('node a or b');
  if (verb === 'start') {
    control.want[name] = true;
    writeJson(P.control, control);
    return;
  }
  control.want[name] = false;
  writeJson(P.control, control);
  const pid = s.nodes?.[name]?.pid;
  if (!signal(pid, nodeTag(name), verb === 'kill' ? 'SIGKILL' : 'SIGTERM')) return console.log(`node ${name} is not running`);
  console.log(`node ${name}: ${verb === 'kill' ? 'kill -9' : 'SIGTERM (planned stop)'} sent to ${pid}`);
}

// ---------------------------------------------------------------------------------------------
// The keeper.
// ---------------------------------------------------------------------------------------------

async function keeper() {
  const log = (m) => process.stdout.write(`${new Date().toISOString()} ${m}\n`);
  const cli = (f) => import(pathToFileURL(join(ROOT, 'packages', 'cli', 'dist', f)).href);
  const { localPlatform, localRouter, loadState, LOCAL_CLIENT_ID } = await cli('serve.js');
  const { owner, secret } = readJson(P.owner, {});

  // The issuer: a real OIDC provider, in this process, on loopback only.
  const issuerDir = join(ROOT, 'packages', 'dev-issuer');
  const { createDevIssuer } = await import(pathToFileURL(join(issuerDir, 'dist', 'index.js')).href);
  const { serve } = createRequire(join(issuerDir, 'package.json'))('@hono/node-server');
  const { PERSONAS } = await import(pathToFileURL(join(TODO, 'src', 'personas.ts')).href);
  const issuerServer = serve({ fetch: createDevIssuer({ personas: PERSONAS }).fetch, port: CONFIG.issuerPort, hostname: '127.0.0.1' });

  const nodes = {};
  const routers = [];
  let clusterCfg;
  let storeStop;
  let stopping = false;
  /** Everything this keeper started, taken down; on a signal, a ceiling, or any failure of its own. */
  const shutdown = async (why, code = 0) => {
    if (stopping) return;
    stopping = true;
    log(`stopping: ${why}`);
    for (const r of routers) r.close();
    issuerServer.close();
    for (const n of Object.values(nodes)) n.child.kill('SIGTERM');
    const deadline = Date.now() + 15_000;
    while (Object.keys(nodes).length > 0 && Date.now() < deadline) await sleep(200);
    for (const n of Object.values(nodes)) n.child.kill('SIGKILL');
    try {
      await storeStop?.();
    } catch {
      // the store is the last thing to go, and is killed with the process group below if it is not
    }
    writeJson(P.state, {});
    process.exit(code);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', (e) => void shutdown(`uncaught: ${e?.message ?? e}`, 1));
  process.on('unhandledRejection', (e) => void shutdown(`unhandled: ${e?.message ?? e}`, 1));
  try {
    await run();
  } catch (e) {
    await shutdown(`failed: ${e?.message ?? e}`, 1);
  }

  async function run() {
  const saveState = (extra = {}) => {
    const cur = readJson(P.state, {});
    writeJson(P.state, { ...cur, ...extra, nodes: Object.fromEntries(Object.entries(nodes).map(([k, v]) => [k, { pid: v.pid, cluster: v.cluster }])) });
  };
  let lastRequest = Date.now();
  const touch = () => {
    lastRequest = Date.now();
  };

  const spawnNode = (name, cluster) => {
    const n = CONFIG.nodes[name];
    const args = ['serve', '--experimental', '-d', `do-storage=${P.node(name)}`, '-s', `http=127.0.0.1:${n.inner}`];
    if (cluster) args.push('--cluster-addr', `127.0.0.1:${n.cluster}`, '--cluster-advertise', `127.0.0.1:${n.cluster}`);
    args.push(P.config, 'config');
    const env = childEnv(cluster?.env ?? {});
    const child = spawn(workerdBin(), args, { stdio: ['ignore', 'inherit', 'inherit'], env });
    child.on('exit', (code, sig) => {
      log(`node ${name} exited (${sig ?? code})`);
      delete nodes[name];
      saveState();
    });
    nodes[name] = { pid: child.pid, child, cluster: Boolean(cluster) };
    saveState();
    log(`node ${name} started, pid ${child.pid}`);
  };

  const ready = async (port) => {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' });
        if (r.status > 0) return;
      } catch {
        // not yet
      }
      await sleep(300);
    }
    throw new Error(`node on ${port} did not answer in 90 s`);
  };

  const control0 = readJson(P.control, { want: { a: true } });
  const clusterEnv = control0.cluster ? (await import('./cluster.mjs')).clusterEnv(CONFIG, P, log, saveState, (stopStore) => (storeStop = stopStore)) : undefined;
  clusterCfg = clusterEnv ? await clusterEnv : undefined;
  if (control0.want.a) spawnNode('a', clusterCfg);
  await ready(CONFIG.nodes.a.inner);
  if (control0.want.b) {
    spawnNode('b', clusterCfg);
    await ready(CONFIG.nodes.b.inner); // not ready until every node asked for answers
  }

  const { state, fresh } = loadState(join(CONFIG.home, 'serve-state.json'));
  state.owner = owner;
  const platform = localPlatform({
    origin: `http://127.0.0.1:${CONFIG.nodes.a.inner}`,
    secret,
    outboxDir: P.outbox,
    children: state.children,
    saveChildren: () => {},
    log,
  });
  const personas = await platform.bootstrap({ owner, fresh, issuer: ISSUER, clientId: LOCAL_CLIENT_ID, clientSecret: secret, sharedIssuer: false, contractBindings: [] });
  writeJson(join(CONFIG.home, 'serve-state.json'), state);
  log(`bootstrapped: ${personas ? personas.map((p) => p.name).join(', ') : 'no world'}`);

  let draining = Promise.resolve();
  const drain = () => {
    draining = draining.then(() => platform.drain()).catch((e) => log(`drain: ${e.message}`));
  };
  const listen = (name) => {
    const router = localRouter(CONFIG.nodes[name].inner, drain);
    router.prependListener('request', touch);
    router.prependListener('upgrade', touch);
    routers.push(router);
    return new Promise((done, fail) => {
      router.once('error', fail);
      router.listen(CONFIG.nodes[name].public, '127.0.0.1', done);
    });
  };
  await listen('a');
  await listen('b');
  saveState({ ready: true });
  log('ready');

  // The ceilings, and the nodes the control file asks for, every 3 s.
  setInterval(() => {
    if (stopping) return;
    const want = readJson(P.control, { want: {} }).want;
    for (const name of ['a', 'b']) {
      if (want[name] && !nodes[name]) spawnNode(name, clusterCfg);
    }
    for (const [name, n] of Object.entries(nodes)) {
      const mb = rssMb(n.pid);
      if (mb !== null && mb > CONFIG.memMb) {
        log(`node ${name} holds ${mb} MB, over ${CONFIG.memMb}: killed`);
        n.child.kill('SIGKILL');
      }
    }
    const disk = diskMb();
    if (disk !== null && disk > CONFIG.diskMb) void shutdown(`disk ${disk} MB over ${CONFIG.diskMb}`);
    if (Date.now() - lastRequest > CONFIG.idleMin * 60_000) void shutdown(`idle for ${CONFIG.idleMin} min`);
    saveState({ lastRequest });
  }, 3000);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
const usage = 'usage: local-env <start [--cluster]|stop|reset|status|node <a|b> <stop|kill|start>|prove>';
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    if (cmd !== undefined && cmd !== 'prove') assertHome(CONFIG.home, { repo: ROOT, mayCreate: cmd === 'start' });
    if (cmd === 'start') await start();
    else if (cmd === 'stop') await stop();
    else if (cmd === 'reset') await reset();
    else if (cmd === 'status') process.exitCode = status();
    else if (cmd === 'node') await nodeCommand(rest[0], rest[1]);
    else if (cmd === 'keeper') await keeper();
    else if (cmd === 'prove') await (await import('./prove.mjs')).prove();
    else {
      console.error(usage);
      process.exitCode = 2;
    }
  } catch (e) {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
