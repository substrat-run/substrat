/**
 * D-70, part 1 (#4596): the supervised store entry. Uploaded as the store script's main module in place
 * of `entry.ts` when the control plane's `STORE_LOADED_ISOLATES` switch is on and the script is new.
 * Platform code only: this module never imports the driver.
 *
 * The driver's modules travel inert. The uploader ships them as Data modules and writes
 * `substrat-store-driver-code.js` (`STORE_DRIVER_CODE_MODULE`), which imports their bytes and names the
 * release's entry, class and runtime. Nothing in this isolate evaluates them. The supervisor:
 *
 * 1. verifies the call (`verify.ts`, as `entry.ts` does), checks that its own id is the id of the signed
 *    name, and spends the envelope's nonce, all in its own storage;
 * 2. serves NEW objects only. An object whose own storage already holds anything, and carries no
 *    supervisor marker, ran under `entry.ts`: its driver's data is in the object's own storage, which a
 *    facet cannot read. It is refused, and nothing in it is read, moved or written;
 * 3. re-hashes the driver's bytes with `storeDriverReleaseDigest` and refuses unless they are the
 *    release the script is pinned to (`SUBSTRAT_STORE_RELEASE`), so the bytes loaded are the bytes
 *    approved (D-65);
 * 4. loads them through the Worker Loader under the id `<sha256>:<object name>`, so driver code for one
 *    object never shares an isolate with another object's, with `globalOutbound: null` (`fetch()` and
 *    `connect()` throw) and an empty env (no namespace, no keys, no platform binding);
 * 5. runs the driver's class as the facet `driver`, with a SQLite database of its own. The supervisor's
 *    nonces, fence and marker are in the object's storage, which the facet cannot read.
 *
 * The D-71 fence is the same code as `entry.ts`'s, over the supervisor's storage.
 *
 * Not in this part: a facet cannot set an alarm (`spikes/scope-facet-wakeups`), so a driver that arms
 * one is refused by the runtime; the canary, rollout and backups under the supervisor; a run on a real
 * dispatch namespace. See #4596.
 */
import { DurableObject } from 'cloudflare:workers';
import { storeDriverReleaseDigest } from '@substrat-run/contracts/store-release-digest';
import driverCode from '__SUBSTRAT_STORE_DRIVER_CODE__';
import { callThroughFence, storeObjectFence, type StoreObjectFence } from './fence.js';
import {
  STORE_DRIVER_FACET,
  STORE_DRIVER_MAIN_PYTHON_MODULE,
  STORE_LOADER_BINDING,
  STORE_OBJECT_BINDING,
  STORE_RELEASE_BINDING,
  STORE_SUPERVISED_KEY,
} from './names.js';
import {
  spendStoreNonce,
  spentNonce,
  storeDriverHeaders,
  verifiedStoreCall,
  type StoreCallRefusal,
  type VerifiedStoreCall,
} from './verify.js';

/** What `substrat-store-driver-code.js` exports: the release, inert. */
export interface StoreDriverCode {
  readonly language: 'js' | 'py';
  /** The release's entry module, as its digest names it. */
  readonly entry: string;
  /** The approved class the entry module exports. */
  readonly className: string;
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  /** Every module of the release, by name, as bytes: the Data modules the upload carries. */
  readonly modules: readonly (readonly [string, ArrayBuffer])[];
}

const code = driverCode as StoreDriverCode;

type SupervisorEnv = Record<string, unknown> & {
  [STORE_OBJECT_BINDING]: DurableObjectNamespace;
  [STORE_LOADER_BINDING]: WorkerLoader;
  [STORE_RELEASE_BINDING]?: string;
};

const refusal = ({ status, message, contentType }: StoreCallRefusal) =>
  new Response(message, { status, headers: contentType ? { 'content-type': contentType } : undefined });

/** An object that ran under the entry that imports the driver: its data is in its own storage, out of a facet's reach. */
const LEGACY: StoreCallRefusal = {
  ok: false,
  status: 409,
  message:
    'store object: this object holds data in its own storage (it ran before its driver ran in a loaded isolate). ' +
    'The supervised entry serves new objects only, and moving an object into a facet is not built (D-70)',
};

const MISPINNED: StoreCallRefusal = { ok: false, status: 500, message: 'store supervisor: the driver bytes are not the release this script is pinned to' };

const NO_LOADER: StoreCallRefusal = { ok: false, status: 500, message: 'store supervisor: this script binds no Worker Loader' };

/** The bytes and the pin, judged once per isolate and release: a release is many megabytes. */
let pinned: { release: string; verdict: Promise<boolean> } | undefined;

function bytesArePinned(release: string | undefined): Promise<boolean> {
  if (typeof release !== 'string' || !/^[0-9a-f]{64}$/.test(release)) return Promise.resolve(false);
  if (pinned?.release !== release) {
    const verdict = storeDriverReleaseDigest({
      entry: code.entry,
      modules: code.modules.map(([name, bytes]) => ({ name, content: new Uint8Array(bytes) })),
    }).then(
      (digest) => digest === release,
      () => false,
    );
    pinned = { release, verdict };
  }
  return pinned.verdict;
}

const decode = (bytes: ArrayBuffer) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** A Python identifier, as the uploader already holds the class to. */
const PY_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The code the loader builds the driver's isolate from: the release's modules, nothing of this
 * script's, an empty env and no network.
 */
export function loadedDriverCode(driver: StoreDriverCode): WorkerLoaderWorkerCode {
  const modules: Record<string, WorkerLoaderModule> = {};
  let mainModule = driver.entry;
  if (driver.language === 'js') {
    for (const [name, bytes] of driver.modules) modules[name] = /\.m?js$/.test(name) ? { js: decode(bytes) } : { data: bytes };
  } else {
    for (const [name, bytes] of driver.modules) {
      modules[name] = name.endsWith('.py') && !name.startsWith('python_modules/') ? { py: decode(bytes) } : { data: bytes };
    }
    if (!PY_IDENTIFIER.test(driver.className)) throw new Error(`store supervisor: '${driver.className}' is not a Python class name`);
    const dotted = driver.entry.replace(/\.py$/, '').replaceAll('/', '.');
    modules[STORE_DRIVER_MAIN_PYTHON_MODULE] = { py: `from ${dotted} import ${driver.className}\n` };
    mainModule = STORE_DRIVER_MAIN_PYTHON_MODULE;
  }
  return {
    compatibilityDate: driver.compatibilityDate,
    compatibilityFlags: [...driver.compatibilityFlags],
    mainModule,
    modules,
    env: {},
    globalOutbound: null,
  };
}

/** The call, read once and verified, or the response that refuses it. */
async function verified(request: Request, env: SupervisorEnv): Promise<Extract<VerifiedStoreCall, { ok: true }> | Response> {
  const call = await verifiedStoreCall(request, env);
  return call.ok ? call : refusal(call);
}

/** SQLite's own tables and the runtime's, which every object has: not data anyone wrote. */
const INTERNAL_TABLE = /^(sqlite_|_cf_)/;

export class SubstratStoreObject extends DurableObject<SupervisorEnv> {
  #fence: StoreObjectFence | undefined;
  /** Whether this object is one the supervisor serves: decided on its first verified call, then fixed. */
  #served: boolean | undefined;

  #fenceOf(): StoreObjectFence {
    this.#fence ??= storeObjectFence(this.ctx.storage, undefined, true);
    return this.#fence;
  }

  /**
   * New, or already this supervisor's: the marker is written before anything else, on a fresh object
   * only. Synchronous, so no other call interleaves between the look and the write. An object with
   * anything in its storage and no marker is refused, and nothing is written to it.
   */
  #serves(): boolean {
    if (this.#served !== undefined) return this.#served;
    const { kv, sql } = this.ctx.storage;
    if (kv.get(STORE_SUPERVISED_KEY) !== undefined) return (this.#served = true);
    const anyKey = [...kv.list({ limit: 1 })].length > 0;
    const anyTable = sql
      .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .toArray()
      .some(({ name }) => !INTERNAL_TABLE.test(name));
    if (anyKey || anyTable) return (this.#served = false);
    kv.put(STORE_SUPERVISED_KEY, new Date().toISOString());
    return (this.#served = true);
  }

  #driver(release: string, name: string): Fetcher {
    const loader = this.env[STORE_LOADER_BINDING];
    const worker = loader.get(`${release}:${name}`, () => loadedDriverCode(code));
    return this.ctx.facets.get(STORE_DRIVER_FACET, () => ({ class: worker.getDurableObjectClass(code.className) })) as unknown as Fetcher;
  }

  override async fetch(request: Request): Promise<Response> {
    const call = await verified(request, this.env);
    if (call instanceof Response) return call;
    const ns = this.env[STORE_OBJECT_BINDING];
    if (!this.ctx.id.equals(ns.idFromName(call.envelope.name))) return new Response('unauthorized: object', { status: 401 });
    if (!this.#serves()) return refusal(LEGACY);
    if (typeof this.env[STORE_LOADER_BINDING]?.get !== 'function') return refusal(NO_LOADER);
    const release = this.env[STORE_RELEASE_BINDING];
    if (!(await bytesArePinned(release))) return refusal(MISPINNED);
    if (!spendStoreNonce(this.ctx.storage, call.envelope, Math.floor(Date.now() / 1000))) return refusal(spentNonce);
    const answer = await callThroughFence(this.#fenceOf(), call, (body) =>
      this.#driver(release as string, call.envelope.name).fetch(
        new Request(request.url, { method: 'POST', headers: storeDriverHeaders(call.envelope), body }),
      ),
    );
    return answer instanceof Response ? answer : refusal(answer);
  }
}

export default {
  async fetch(request: Request, env: SupervisorEnv): Promise<Response> {
    const call = await verified(request, env);
    if (call instanceof Response) return call;
    const ns = env[STORE_OBJECT_BINDING];
    return ns.get(ns.idFromName(call.envelope.name)).fetch(
      new Request(request.url, { method: 'POST', headers: request.headers, body: call.body }),
    );
  },
};
