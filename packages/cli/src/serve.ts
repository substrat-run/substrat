/**
 * `substrat serve` (#3525): the vertical's declared worker entry, run locally the way the
 * platform runs it hosted.
 *
 * RFC `one-model-for-shipped-code.md` §5.3 asks that "the same entry runs locally and hosted".
 * The generated entry is a workerd module (Durable Objects, the router's assertion), so locally
 * it runs where it runs hosted: in workerd, under the project's own wrangler (`wrangler dev`),
 * with the deploy config `substrat push` derives from `substrat.runtimeNeeds`. Nothing in the
 * entry knows it is local except `ALLOW_DEV_NODE`, which the entry already reads: with no router,
 * every request is answered from the one dev node (`DEV_NODE_TENANT_ID`, `DEV_NODE_SCOPE_ID`).
 *
 * What the platform does around a hosted entry, this does around the local one, over the same
 * `/internal/*` contract and in the order a seeded preview gets it (#3108):
 *
 *   1. **Provision** the dev node (`/internal/provision`), with an owner principal minted once
 *      and kept in the data directory.
 *   2. **Mark it a clean-room copy** (`/internal/mark-copy`), as a seeded preview is. A sample
 *      world is seated only in one, and a local run is exactly that: a clean room on your machine.
 *   3. **Seat the sample world** (`/internal/seed-world`): the `WORLD` the entry names, its
 *      personas and their records, built once, on the first run.
 *   4. **Point its sign-in at a local issuer** (`/internal/configure`, `substrat:auth`): the
 *      vertical's dev issuer, a real OpenID provider. The login is the hosted round-trip.
 *   5. **Drain its mail** into `<data>/outbox` as `.eml` files, settled as the platform's drain
 *      settles a sent mail. Hosted, a response carrying the kick header has the router drain at
 *      once; here a small proxy in front of wrangler reads the same header, plus a slow sweep.
 *
 * Files a vertical keeps (its attachments) land in a local R2 bucket, bound under the name the
 * host reads the dev tenant's bytes by, as the platform binds one per installed tenant.
 *
 * The proxy also refuses `/internal/*` from outside, as the router does, so the platform's verbs
 * are this process's alone. Not here, and said so: the platform entry the uploader puts in front
 * of a pushed bundle (its stamp and envelope check), a router assertion (the entry runs with
 * `ALLOW_DEV_NODE`), more than one scope, and any intent but mail.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { constants } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import {
  ATTACHMENT_BLOB_BINDING,
  blobStoreBindingName,
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  PLATFORM_REQUEST_HEADER,
  PLATFORM_WORKER_FIRST_PREFIXES,
  PLATFORM_SECRET_HEADER,
  SEED_WORLD_PATH,
  SEND_EMAIL_KIND,
  outboxMailFileName,
  outboxMailOf,
  outboxMailSettlement,
  platformRequest,
  principalId,
  scopeId,
  seededPersonas,
  sendEmailRequest,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type SeededPersona,
  type AssetsNeed,
  type TenantId,
} from '@substrat-run/contracts';
import { deployConfigIfAny, readAssetsNeed, readRuntimeNeeds, resolveWrangler, wranglerEnv } from './push.js';

/** The dev node every local request is answered from: the generated entry's own. */
export const LOCAL_NODE: Readonly<{ tenantId: TenantId; scopeId: ScopeId }> = {
  tenantId: tenantId.parse(DEV_NODE_TENANT_ID),
  scopeId: scopeId.parse(DEV_NODE_SCOPE_ID),
};

/** The binding the host reads the dev node's attachment bytes through (`ATTACHMENTS__<tenant>`). */
export const LOCAL_ATTACHMENT_BINDING = blobStoreBindingName(ATTACHMENT_BLOB_BINDING, LOCAL_NODE.tenantId);

/** The scaffold template's API port (#983). A demo passes its own with `--port`. */
export const DEFAULT_SERVE_PORT = 8891;
/** `@substrat-run/dev-issuer`'s own default, which a project's `issuer` script does not move. */
export const DEFAULT_DEV_ISSUER_PORT = 8879;
/** How often the mail is swept with no kick: what a schedule queued, which no response flags. */
export const MAIL_SWEEP_MS = 60_000;
/** How long wrangler may take to answer its first request. */
export const READY_TIMEOUT_MS = 90_000;

/** The delivered-config key a vertical reads its identity choice from (vertical-auth's `AUTH_CONFIG_KEY`). */
const AUTH_CONFIG_KEY = 'substrat:auth';

export interface ServeOptions {
  dir?: string;
  /** The port the entry is served on, the one the vertical's web app proxies to. */
  port?: number;
  /** The OpenID issuer the local scope signs in at. */
  issuer?: string;
  /** Where the local scope's storage, its state and its outbox live. Default `<dir>/.data`. */
  dataDir?: string;
}

/** What a run keeps between runs, beside the scope's storage: who provisioned it. */
interface LocalState {
  owner: PrincipalId;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID, for the owner principal a provision names. The CLI carries no kernel. */
export function localUlid(now: number = Date.now()): string {
  let time = '';
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  const random = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return time + Array.from(random, (b) => CROCKFORD[b % 32]).join('');
}

/** A per-run secret for the platform's verbs: only this process calls them. */
function localSecret(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The config `wrangler dev` runs with: the one a push derives, with `main` made absolute (the
 * file is written into the data directory, not beside the entry, and wrangler resolves a relative
 * path against the config's own directory), the static assets a push uploads beside the bundle,
 * and the two values a local run gives the entry. Throws when the project declares nothing to run.
 *
 * The assets are the declared ones, `runtimeNeeds.assets` or an authored `wrangler.jsonc`'s block,
 * read as a push reads them (`readAssetsNeed`) and routed as the upload routes them: the
 * vertical's worker-first routes with the platform's own. A push hands them to the platform rather
 * than to wrangler, so the config it derives has none; a local run has no platform to hand them
 * to, so it gives them to wrangler, whose build has just written them. A file a desk serves as an
 * asset (ticket0's `widget.js`) is then served locally as it is hosted.
 */
export function localConfigFor(project: string, secret: string): Record<string, unknown> {
  const cfg = deployConfigIfAny(project);
  if (!cfg) {
    throw new Error(
      `nothing to serve in ${project}: declare substrat.runtimeNeeds in package.json (or keep a wrangler.jsonc), ` +
        'as substrat push reads it. A vertical on a generated entry (substrat.entry) points runtimeNeeds.entry at it.',
    );
  }
  const main = cfg.main;
  if (typeof main !== 'string' || main.length === 0) throw new Error(`the deploy config in ${project} names no entry (main)`);
  const vars = (cfg.vars && typeof cfg.vars === 'object' ? cfg.vars : {}) as Record<string, unknown>;
  const assets = readAssetsNeed(cfg, readRuntimeNeeds(project));
  const { assets: _authored, ...rest } = cfg;
  const buckets = Array.isArray(cfg.r2_buckets) ? (cfg.r2_buckets as { binding?: unknown }[]) : [];
  // An authored bucket under the attachment store's name would be a second meaning for it, which
  // a push refuses too (`assertAttachmentBindingFree`). Refused here rather than replaced, so the
  // worker never runs on storage other than what the file declares.
  if (buckets.some((b) => b.binding === LOCAL_ATTACHMENT_BINDING)) {
    throw new Error(
      `the deploy config in ${project} binds an R2 bucket as '${LOCAL_ATTACHMENT_BINDING}', the name the host reads the ` +
        `scope's attachments by (${ATTACHMENT_BLOB_BINDING}__<tenant>), which substrat serve binds itself. Rename the binding.`,
    );
  }
  return {
    ...rest,
    main: isAbsolute(main) ? main : resolve(project, main),
    ...(assets ? { assets: localAssetsConfig(project, assets) } : {}),
    // The dev node's attachment store, under the name the host reads it by: the bucket the
    // platform binds per installed tenant when a push declares one (#1995), here a local bucket
    // wrangler keeps in the data directory. Bound whatever the modules declare, since nothing
    // reads it unless one declares an attachment target.
    r2_buckets: [...buckets, { binding: LOCAL_ATTACHMENT_BINDING, bucket_name: 'substrat-local-attachments' }],
    // Never the platform's secrets: a fresh one per run, and no router to assert a node.
    vars: { ...vars, ALLOW_DEV_NODE: 'true', PLATFORM_SECRET: secret },
  };
}

/** Wrangler's `assets` block for a declared need, as the upload configures it (`assetConfigOf`). */
function localAssetsConfig(project: string, need: AssetsNeed): Record<string, unknown> {
  const workerFirst = Array.isArray(need.runWorkerFirst)
    ? [...new Set([...need.runWorkerFirst, ...PLATFORM_WORKER_FIRST_PREFIXES])]
    : need.runWorkerFirst;
  return {
    directory: isAbsolute(need.directory) ? need.directory : resolve(project, need.directory),
    ...(need.htmlHandling ? { html_handling: need.htmlHandling } : {}),
    ...(need.notFoundHandling ? { not_found_handling: need.notFoundHandling } : {}),
    ...(workerFirst !== undefined ? { run_worker_first: workerFirst } : {}),
  };
}

/** A failed platform call: the verb, the status and the problem's own words. */
export class LocalPlatformError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    detail: string,
  ) {
    super(`${path} answered ${status}: ${detail}`);
  }
}

export interface LocalPlatformDeps {
  /** Where the entry answers, without a trailing slash. */
  origin: string;
  /** The `PLATFORM_SECRET` the entry was started with. */
  secret: string;
  /** Where mail is written. */
  outboxDir: string;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

/** The platform's half of a local run, over the entry's `/internal/*` contract. */
export function localPlatform(deps: LocalPlatformDeps) {
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => process.stdout.write(`${line}\n`));

  const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> => {
    const response = await doFetch(`${deps.origin}${path}`, {
      method,
      headers: { [PLATFORM_SECRET_HEADER]: deps.secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try {
        const problem = JSON.parse(text) as { detail?: unknown; error?: unknown };
        detail = String(problem.detail ?? problem.error ?? text);
      } catch {
        // not a problem document; the body is the detail
      }
      throw new LocalPlatformError(path, response.status, detail);
    }
    return text ? JSON.parse(text) : null;
  };

  return {
    /**
     * Steps 1 to 4: provision, mark, seat, sign in. Answers the personas the world offers, or
     * null when the entry names no world (its `/internal/seed-world` answers 501), which leaves
     * a scope nobody is seated in: sign in, and the owner claim or an invite decides who you are.
     */
    async bootstrap(input: { owner: PrincipalId; fresh: boolean; issuer: string; clientId: string; clientSecret: string }): Promise<SeededPersona[] | null> {
      await call('POST', '/internal/provision', { ...LOCAL_NODE, owner: input.owner });
      await call('POST', '/internal/mark-copy', { scopeId: LOCAL_NODE.scopeId, lineage: { kind: 'preview', forkedFrom: null } });
      let personas: SeededPersona[] | null = null;
      try {
        personas = seededPersonas.parse(await call('POST', SEED_WORLD_PATH, { ...LOCAL_NODE, build: input.fresh })).personas;
      } catch (e) {
        if (!(e instanceof LocalPlatformError) || e.status !== 501) throw e;
      }
      const auth = { mode: 'oidc', issuer: input.issuer, clientId: input.clientId, clientSecret: input.clientSecret };
      await call('POST', '/internal/configure', { ...LOCAL_NODE, entries: [{ key: AUTH_CONFIG_KEY, value: JSON.stringify(auth) }] });
      return personas;
    },

    /**
     * Step 5: write every pending mail as an `.eml` and settle it. Any other intent is left
     * pending, for a platform this process is not. One mail that fails stays queued for the next
     * drain and does not hold back the rest. Answers the files written.
     */
    async drainMail(): Promise<string[]> {
      const q = new URLSearchParams(LOCAL_NODE);
      const listed = await call('GET', `/internal/platform-requests?${q}`);
      const written: string[] = [];
      for (const raw of Array.isArray(listed) ? listed : []) {
        const entry = platformRequest.safeParse(raw);
        // A row that did not decode is the platform drain's to refuse; nothing here acts on it.
        if (!entry.success || entry.data.kind !== SEND_EMAIL_KIND || entry.data.decodeError !== undefined) continue;
        const mail = sendEmailRequest.safeParse(entry.data.payload);
        if (!mail.success) continue;
        try {
          mkdirSync(deps.outboxDir, { recursive: true });
          const file = join(deps.outboxDir, outboxMailFileName(entry.data));
          writeFileSync(file, outboxMailOf(entry.data, mail.data, LOCAL_NODE));
          await call('POST', '/internal/platform-requests/settle', {
            ...LOCAL_NODE,
            id: entry.data.id,
            ...outboxMailSettlement(entry.data, mail.data, file),
          });
          log(`mail to ${mail.data.to}, "${mail.data.subject}": ${file}`);
          written.push(file);
        } catch (e) {
          log(`mail outbox: could not write ${entry.data.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return written;
    },
  };
}

/** The state a previous run left, or a new owner and `fresh` when there is none. */
function loadState(file: string): { state: LocalState; fresh: boolean } {
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { owner?: unknown };
    return { state: { owner: principalId.parse(parsed.owner) }, fresh: false };
  }
  return { state: { owner: principalId.parse(localUlid()) }, fresh: true };
}

/** A free loopback port for wrangler, which only this process talks to. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

/** Whether anything answers HTTP on the loopback port, within two seconds. */
function answers(port: number): Promise<boolean> {
  return new Promise((done) => {
    const probe = httpRequest({ host: '127.0.0.1', port, path: '/', method: 'GET', timeout: 2_000 }, (res) => {
      res.resume();
      done(true);
    });
    probe.on('timeout', () => probe.destroy());
    probe.on('error', () => done(false));
    probe.end();
  });
}

/** Wait until wrangler answers anything, or fail when it exits or takes too long. */
async function waitReady(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('wrangler exited before the entry answered');
    if (await answers(port)) return;
    await new Promise((done) => setTimeout(done, 300));
  }
  throw new Error(`the entry did not answer within ${READY_TIMEOUT_MS / 1000} s`);
}

/**
 * The local router: every request passed to wrangler with its Host kept (the entry builds its
 * sign-in callback from it, as hosted), `/internal/*` refused as the router refuses it, and a
 * response carrying the kick header answered by a drain.
 */
function localRouter(upstreamPort: number, onKick: () => void): Server {
  return createServer((req, res) => {
    const path = req.url ?? '/';
    if (path === '/internal' || path.startsWith('/internal/')) {
      res.writeHead(404, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ type: 'about:blank', title: 'Not found', status: 404, detail: 'the platform verbs are not served to the outside' }));
      return;
    }
    const upstream = httpRequest(
      { host: '127.0.0.1', port: upstreamPort, method: req.method, path, headers: req.headers },
      (answer) => {
        if (answer.headers[PLATFORM_REQUEST_HEADER]) onKick();
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`the local entry did not answer: ${e.message}`);
    });
    req.pipe(upstream);
  });
}

export async function serve(options: ServeOptions = {}): Promise<number> {
  const project = resolve(options.dir ?? '.');
  const port = options.port ?? DEFAULT_SERVE_PORT;
  const issuer = (options.issuer ?? `http://localhost:${DEFAULT_DEV_ISSUER_PORT}`).replace(/\/+$/, '');
  const data = resolve(project, options.dataDir ?? '.data');
  const local = join(data, 'serve');
  mkdirSync(local, { recursive: true });

  const secret = localSecret();
  const configFile = join(local, 'wrangler.json');
  writeFileSync(configFile, `${JSON.stringify(localConfigFor(project, secret), null, 2)}\n`);
  const stateFile = join(local, 'state.json');
  const { state, fresh } = loadState(stateFile);

  const wrangler = resolveWrangler(project);
  const innerPort = await freePort();
  const grouped = process.platform !== 'win32';
  const child = spawn(
    process.execPath,
    [
      wrangler.bin,
      'dev',
      '--config', configFile,
      '--ip', '127.0.0.1',
      '--port', String(innerPort),
      '--persist-to', join(local, 'storage'),
      '--show-interactive-dev-session=false',
    ],
    { cwd: project, env: wranglerEnv(project), stdio: 'inherit', detached: grouped },
  );
  const exited = new Promise<number>((done) => {
    child.once('error', (error) => {
      process.stderr.write(`error: could not run wrangler: ${error.message}\n`);
      done(127);
    });
    child.once('exit', (code, signal) => done(code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1)));
  });
  const stop = (signal: NodeJS.Signals) => {
    try {
      if (grouped && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      /* wrangler already exited */
    }
  };

  const origin = `http://127.0.0.1:${innerPort}`;
  const platform = localPlatform({ origin, secret, outboxDir: process.env.MAIL_OUTBOX_DIR ?? join(data, 'outbox') });
  // One drain at a time: a kick that lands while one runs is answered by one more after it.
  let draining: Promise<unknown> = Promise.resolve();
  const drain = () => {
    draining = draining
      .then(() => platform.drainMail())
      .catch((e: unknown) => process.stderr.write(`mail outbox: ${e instanceof Error ? e.message : String(e)}\n`));
  };

  const router = localRouter(innerPort, drain);
  let sweep: ReturnType<typeof setInterval> | undefined;
  const onInt = () => stop('SIGINT');
  const onTerm = () => stop('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  try {
    await Promise.race([waitReady(innerPort, child), exited.then(() => Promise.reject(new Error('wrangler exited before the entry answered')))]);
    const personas = await platform.bootstrap({
      owner: state.owner,
      fresh,
      issuer,
      clientId: 'substrat-local',
      clientSecret: localSecret(),
    });
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    drain();
    sweep = setInterval(drain, MAIL_SWEEP_MS);
    await new Promise<void>((done, fail) => {
      router.once('error', fail);
      router.listen(port, done);
    });
    process.stdout.write(
      [
        `entry on :${port}, in workerd — sign-in: ${issuer}`,
        personas ? `  ${fresh ? 'seated' : 'kept'} ${personas.length} persona(s): ${personas.map((p) => p.name).join(', ')}` : '  no sample world declared: nobody is seated',
        '',
      ].join('\n'),
    );
    return await exited;
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    stop('SIGTERM');
    await exited;
    return 1;
  } finally {
    if (sweep) clearInterval(sweep);
    router.close();
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
  }
}
