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
 * A driver's alarm (part 2). A facet cannot hold an alarm (`spikes/scope-facet-wakeups`), so the
 * supervisor holds the object's one alarm and the driver changes nothing: the main module it writes for
 * the loaded isolate wraps the driver's class, and the wrapper gives the driver a `ctx.storage` whose
 * `setAlarm`, `getAlarm` and `deleteAlarm` keep the time it wants under `STORE_DRIVER_ALARM_KEY` in the
 * driver's own storage, in the driver's own commit. Every answer carries that time back
 * (`STORE_DRIVER_ALARM_HEADER`, stripped before the caller sees it), and the supervisor moves its alarm
 * to it. Before a call reaches the driver, the supervisor arms `PRE_ARM_MS` ahead unless something is
 * armed sooner, and waits for that to be durable, as the spike measured: a crash between the driver's
 * commit and the move then makes the driver's alarm late by at most `PRE_ARM_MS`, never lost, whatever
 * was armed before. Moving the alarm earlier is harmless: it wakes, finds nothing due, and moves on to
 * the time the driver wants. The supervisor's `alarm()` passes the fence and asks the wrapper to run the
 * driver's alarm if it is due. An alarm the driver throws from makes the supervisor's throw, and runs
 * again on the runtime's retries of it, and on no others: one that throws through all of them is
 * dropped, and a call that moves the alarm during the backoff replaces the pending retry, both as a
 * Durable Object's own alarm behaves.
 *
 * Not in this part: the canary, rollout and backups under the supervisor; a run on a real dispatch
 * namespace. See #4596.
 */
import { DurableObject } from 'cloudflare:workers';
import { storeDriverReleaseDigest } from '@substrat-run/contracts/store-release-digest';
import driverCode from '__SUBSTRAT_STORE_DRIVER_CODE__';
import { callThroughFence, storeObjectFence, type StoreObjectFence } from './fence.js';
import {
  STORE_DRIVER_ALARM_HEADER,
  STORE_DRIVER_ALARM_KEY,
  STORE_DRIVER_FACET,
  STORE_DRIVER_INTERNAL_HEADER,
  STORE_DRIVER_MAIN_JS_MODULE,
  STORE_DRIVER_MAIN_PYTHON_MODULE,
  STORE_WRAPPED_DRIVER_CLASS,
  STORE_LOADER_BINDING,
  STORE_OBJECT_BINDING,
  STORE_OBJECT_NAME_KEY,
  STORE_PRE_ARM_BINDING,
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
  [STORE_PRE_ARM_BINDING]?: string;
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

/** The time the wrapped driver wants woken, off its answer: a number of milliseconds, or null for none. */
function wantedAlarm(response: Response): number | null | undefined {
  const value = response.headers.get(STORE_DRIVER_ALARM_HEADER);
  if (value === null) return undefined;
  if (value === '') return null;
  const ms = Number(value);
  return Number.isFinite(ms) ? ms : undefined;
}

const decode = (bytes: ArrayBuffer) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/**
 * How far ahead the supervisor arms before a call reaches the driver, when no alarm is set. The most a
 * driver's alarm can be late by, after a crash between its commit and the supervisor's move; and, for a
 * driver that sets none, the most often an alarm wakes the object for nothing.
 */
const PRE_ARM_MS = 60_000;

/**
 * The main module of a JavaScript driver's loaded isolate: the driver's class, wrapped. The wrapper
 * replaces the three alarm methods on the driver's own `ctx.storage` before the driver's constructor
 * runs, answers the supervisor's alarm request, and stamps every answer with the time the driver wants.
 */
export function jsDriverMain(entry: string, className: string): string {
  const q = JSON.stringify;
  return `import * as driverModule from ${q(`./${entry}`)};
const Driver = driverModule[${q(className)}];
const KEY = ${q(STORE_DRIVER_ALARM_KEY)};
const RETRY = ${q(`${STORE_DRIVER_ALARM_KEY}:retry`)};
const INTERNAL = ${q(STORE_DRIVER_INTERNAL_HEADER)};
const ALARM = ${q(STORE_DRIVER_ALARM_HEADER)};
const at = (time) => {
  const ms = time instanceof Date ? time.getTime() : Number(time);
  if (!Number.isFinite(ms)) throw new TypeError('setAlarm: a Date or a number of milliseconds');
  return ms;
};
function holdAlarms(storage) {
  const kv = storage.kv;
  Object.defineProperties(storage, {
    setAlarm: { configurable: true, value: async (time) => void kv.put(KEY, at(time)) },
    getAlarm: { configurable: true, value: async () => kv.get(KEY) ?? null },
    deleteAlarm: { configurable: true, value: async () => void kv.delete(KEY) },
  });
}
const stamped = (response, kv) => {
  const headers = new Headers(response.headers);
  headers.set(ALARM, String(kv.get(KEY) ?? ''));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};
export class ${STORE_WRAPPED_DRIVER_CLASS} extends Driver {
  #kv;
  constructor(ctx, env) {
    holdAlarms(ctx.storage);
    super(ctx, env);
    this.#kv = ctx.storage.kv;
  }
  async fetch(request) {
    if (request.headers.get(INTERNAL) !== 'alarm') return stamped(await super.fetch(request), this.#kv);
    const info = await request.json();
    const kv = this.#kv;
    const wanted = kv.get(KEY);
    // A failed run is kept apart and run again only on the runtime's retry, so it is retried as often
    // as the runtime retries an alarm, and no more.
    const failed = info.isRetry ? kv.get(RETRY) : undefined;
    const due = failed ?? (wanted !== undefined && wanted <= Date.now() ? wanted : undefined);
    if (due !== undefined) {
      if (failed === undefined) kv.delete(KEY);
      kv.delete(RETRY);
      try {
        if (typeof super.alarm === 'function') await super.alarm(info);
      } catch (err) {
        kv.put(RETRY, due);
        return stamped(new Response(String(err instanceof Error ? err.message : err), { status: 500 }), kv);
      }
    }
    return stamped(new Response(null, { status: 204 }), kv);
  }
}
`;
}

/**
 * The main module of a Python driver's loaded isolate: the driver's class, wrapped, as `jsDriverMain`
 * wraps a JavaScript one. Under `workers-runtime-sdk` the context is a Python object whose `.storage`
 * reaches JavaScript as a short-lived proxy, so the alarm methods are replaced on the Python side: the
 * driver's class is constructed with a context whose `storage` keeps the time in its own KV at once and
 * hands back a settled promise, and passes everything else through.
 */
export function pyDriverMain(entry: string, className: string): string {
  const q = JSON.stringify;
  const dotted = entry.replace(/\.py$/, '').replaceAll('/', '.');
  return `import json

from js import Date, Headers, Object, Promise
from js import Response as JsResponse
from pyodide.ffi import to_js

from ${dotted} import ${className} as _Driver

_KEY = ${q(STORE_DRIVER_ALARM_KEY)}
_RETRY = ${q(`${STORE_DRIVER_ALARM_KEY}:retry`)}
_INTERNAL = ${q(STORE_DRIVER_INTERNAL_HEADER)}
_ALARM = ${q(STORE_DRIVER_ALARM_HEADER)}


def _ms(time):
    ms = time.getTime() if hasattr(time, "getTime") else float(time)
    if ms != ms or ms in (float("inf"), float("-inf")):
        raise TypeError("setAlarm: a Date or a number of milliseconds")
    return ms


class _Storage:
    def __init__(self, storage):
        self._storage = storage

    def __getattr__(self, name):
        return getattr(self._storage, name)

    def setAlarm(self, time, options=None):
        self._storage.kv.put(_KEY, _ms(time))
        return Promise.resolve(None)

    def getAlarm(self, options=None):
        return Promise.resolve(self._storage.kv.get(_KEY))

    def deleteAlarm(self, options=None):
        self._storage.kv.delete(_KEY)
        return Promise.resolve(None)


class _Context:
    def __init__(self, ctx):
        self._held = ctx
        self.storage = _Storage(ctx.storage)

    def __getattr__(self, name):
        return getattr(self._held, name)


def _stamped(response, kv):
    js = getattr(response, "js_object", response)
    headers = Headers.new(js.headers)
    wanted = kv.get(_KEY)
    headers.set(_ALARM, "" if wanted is None else str(int(wanted)))
    init = to_js({"status": js.status, "statusText": js.statusText, "headers": headers}, dict_converter=Object.fromEntries)
    return JsResponse.new(js.body, init)


class ${STORE_WRAPPED_DRIVER_CLASS}(_Driver):
    def __init__(self, ctx, env):
        held = _Context(ctx)
        super().__init__(held, env)
        self._substrat_kv = held.storage.kv

    async def fetch(self, request):
        kv = self._substrat_kv
        if request.headers.get(_INTERNAL) != "alarm":
            return _stamped(await super().fetch(request), kv)
        info = json.loads(await request.text())
        wanted = kv.get(_KEY)
        failed = kv.get(_RETRY) if info.get("isRetry") else None
        due = failed if failed is not None else (wanted if wanted is not None and wanted <= Date.now() else None)
        if due is not None:
            if failed is None:
                kv.delete(_KEY)
            kv.delete(_RETRY)
            try:
                if hasattr(_Driver, "alarm"):
                    await super().alarm(to_js(info, dict_converter=Object.fromEntries))
            except Exception as err:
                kv.put(_RETRY, due)
                return _stamped(JsResponse.new(str(err), to_js({"status": 500}, dict_converter=Object.fromEntries)), kv)
        return _stamped(JsResponse.new(None, to_js({"status": 204}, dict_converter=Object.fromEntries)), kv)
`;
}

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
    modules[STORE_DRIVER_MAIN_JS_MODULE] = { js: jsDriverMain(driver.entry, driver.className) };
    mainModule = STORE_DRIVER_MAIN_JS_MODULE;
  } else {
    for (const [name, bytes] of driver.modules) {
      modules[name] = name.endsWith('.py') && !name.startsWith('python_modules/') ? { py: decode(bytes) } : { data: bytes };
    }
    if (!PY_IDENTIFIER.test(driver.className)) throw new Error(`store supervisor: '${driver.className}' is not a Python class name`);
    modules[STORE_DRIVER_MAIN_PYTHON_MODULE] = { py: pyDriverMain(driver.entry, driver.className) };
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
    return this.ctx.facets.get(STORE_DRIVER_FACET, () => ({ class: worker.getDurableObjectClass(STORE_WRAPPED_DRIVER_CLASS) })) as unknown as Fetcher;
  }

  #preArmMs(): number {
    const set = Number(this.env[STORE_PRE_ARM_BINDING]);
    return Number.isFinite(set) && set > 0 ? set : PRE_ARM_MS;
  }

  /**
   * Arm before the driver runs, unless something is armed no later than `PRE_ARM_MS` from now, and wait
   * until that is durable (the spike's order). An alarm armed further out, for a time the driver wanted
   * earlier, is moved in too: the driver may ask for a sooner time in this call, and a crash before the
   * follow would otherwise leave it waiting for the old one.
   */
  async #preArm(): Promise<void> {
    const storage = this.ctx.storage;
    const latest = Date.now() + this.#preArmMs();
    const armed = await storage.getAlarm();
    if (armed !== null && armed <= latest) return;
    await storage.setAlarm(latest);
    await storage.sync();
  }

  /** Move the object's alarm to the time the driver wants. None wanted leaves what is armed: it wakes, finds nothing, and stops. */
  async #follow(response: Response): Promise<void> {
    const wanted = wantedAlarm(response);
    if (wanted === undefined || wanted === null) return;
    if ((await this.ctx.storage.getAlarm()) !== wanted) await this.ctx.storage.setAlarm(wanted);
  }

  /** The driver's answer, with the supervisor's header taken off. */
  static #unstamped(response: Response): Response {
    if (!response.headers.has(STORE_DRIVER_ALARM_HEADER)) return response;
    const headers = new Headers(response.headers);
    headers.delete(STORE_DRIVER_ALARM_HEADER);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  override async fetch(request: Request): Promise<Response> {
    const call = await verified(request, this.env);
    if (call instanceof Response) return call;
    const ns = this.env[STORE_OBJECT_BINDING];
    if (!this.ctx.id.equals(ns.idFromName(call.envelope.name))) return new Response('unauthorized: object', { status: 401 });
    if (!this.#serves()) return refusal(LEGACY);
    // The id check above fixes the name, so this writes once: an alarm has no envelope to read it from.
    if (this.ctx.storage.kv.get(STORE_OBJECT_NAME_KEY) === undefined) this.ctx.storage.kv.put(STORE_OBJECT_NAME_KEY, call.envelope.name);
    if (typeof this.env[STORE_LOADER_BINDING]?.get !== 'function') return refusal(NO_LOADER);
    const release = this.env[STORE_RELEASE_BINDING];
    if (!(await bytesArePinned(release))) return refusal(MISPINNED);
    if (!spendStoreNonce(this.ctx.storage, call.envelope, Math.floor(Date.now() / 1000))) return refusal(spentNonce);
    await this.#preArm();
    const answer = await callThroughFence(this.#fenceOf(), call, (body) =>
      this.#driver(release as string, call.envelope.name).fetch(
        new Request(request.url, { method: 'POST', headers: storeDriverHeaders(call.envelope), body }),
      ),
    );
    if (!(answer instanceof Response)) return refusal(answer);
    await this.#follow(answer);
    return SubstratStoreObject.#unstamped(answer);
  }

  /**
   * The object's one alarm. Past the fence (D-71: never on a fenced object), the wrapped driver runs its
   * own alarm if the time it wants has come, and the supervisor moves the alarm to whatever it wants next.
   * A driver's alarm that throws throws here, so the runtime retries it.
   */
  override async alarm(alarmInfo?: AlarmInvocationInfo): Promise<void> {
    const fence = this.#fenceOf();
    if (!(await fence.admitAlarm())) return;
    try {
      const name = this.ctx.storage.kv.get(STORE_OBJECT_NAME_KEY);
      const release = this.env[STORE_RELEASE_BINDING];
      if (typeof name !== 'string' || typeof this.env[STORE_LOADER_BINDING]?.get !== 'function') {
        // Not after a first call on a correctly built script; said, so a misbuild is visible.
        console.error(`store supervisor: an alarm with ${typeof name === 'string' ? 'no Worker Loader bound' : 'no object name stored'}; nothing runs`);
        return;
      }
      if (!(await bytesArePinned(release))) throw new Error(MISPINNED.message);
      const answer = await this.#driver(release as string, name).fetch(
        new Request('https://store/alarm', {
          method: 'POST',
          headers: { [STORE_DRIVER_INTERNAL_HEADER]: 'alarm' },
          body: JSON.stringify({ retryCount: alarmInfo?.retryCount ?? 0, isRetry: alarmInfo?.isRetry ?? false }),
        }),
      );
      // A run that failed is the runtime's to retry: moving the alarm now would run it again at once.
      if (!answer.ok) throw new Error(`store driver alarm: ${await answer.text()}`);
      await this.#follow(answer);
    } finally {
      await fence.leave();
    }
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
