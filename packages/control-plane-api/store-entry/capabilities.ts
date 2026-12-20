/**
 * The platform capabilities a store entry hands its driver (D-99). Both entries run this one
 * implementation: the TypeScript entry imports it, and the Python entry reaches it through the
 * verifier module, which re-exports it.
 *
 * A capability is an object in the driver's env with one narrow surface onto a platform service. The
 * binding behind it is the entry's, in its reserved space, so the driver's env never carries it. The
 * first is `EMBED`, over the model gate (D-101): `embed(texts, model?)`, answered as D-102 says.
 *
 * Whom it acts for comes from the object's name, never from the driver. The entry binds the
 * capability to the name it verified the object's own id against (K-52's check 5), on every call it
 * admits to the driver, and keeps that name under `STORE_NAME_KEY` for an alarm, which carries no
 * name. Each admitted call writes the name back when the stored one differs, so a wipe that cleared
 * the object's storage loses it only until the next call. An alarm on an instance that has admitted
 * no call yet reads the stored name back and accepts it only if the object's id is the id of that
 * name. A driver that rewrites the key cannot make the object act for another scope: it only loses
 * the capability until the next call the entry admits. Before any name is bound, a call answers
 * `503 not-offered`.
 *
 * `embed` never throws. A call outside `embedRequest`'s limits (`STORE_EMBED_LIMITS`), or one whose
 * texts cannot be read or sent, answers `400 bad-request` before anything leaves the object: it is
 * the driver's to fix, and trying again would not help. A gate that cannot be reached answers
 * `503 unavailable`. Every answer is a fresh object, so a driver may keep or annotate it.
 *
 * Absent unless the upload bound the service: a driver finds no `EMBED` then, and runs without it. A
 * driver never awaits `EMBED` inside a storage transaction (K-62), and other calls to the object may
 * run while it awaits, since a Durable Object's input gate opens across an outbound call.
 *
 * What this is not: a boundary against a hostile driver while D-67's lift holds. The driver runs in
 * this isolate, so a driver written to interfere could reach the entry's own objects, and the binding
 * through them (D-99, "What it does not do"). The review of a release stands there.
 */
import type { EmbedAnswer, ModelGateClaim } from '@substrat-run/contracts';
import { STORE_EMBED_BINDING, STORE_EMBED_LIMITS, STORE_MODELS_BINDING, STORE_NAME_KEY, STORE_OBJECT_BINDING } from './names.js';

/** What `EMBED` sends the gate: the texts copied out of the driver's list, and the model or null. */
interface EmbedSent {
  readonly texts: string[];
  readonly model: string | null;
}

/** The model gate's entrypoint, as the entry's binding reaches it. */
interface ModelGateBinding {
  embed(claim: ModelGateClaim, request: EmbedSent): Promise<EmbedAnswer>;
}

/** The part of the object's `ctx` the capabilities use: its id, and the synchronous KV of its storage. */
export interface StoreCapabilityContext {
  readonly id: { equals(other: unknown): boolean };
  readonly storage: { readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void } };
}

/** What an entry holds per object instance. */
export interface StoreCapabilities {
  /** The capabilities, by the name the driver finds each under. Merged into the driver's env. */
  readonly driverEnv: Readonly<Record<string, unknown>>;
  /** After check 5, on a call the entry admits to the driver: bind to `name`, if it is the object's own. */
  bind(name: string): boolean;
  /** On an alarm: bind to the stored name, if none is bound and the stored one is the object's own. */
  bindStored(): boolean;
}

const notBound = (): EmbedAnswer => ({
  ok: false,
  status: 503,
  code: 'not-offered',
  detail: 'this store object has admitted no signed call since it started, so it acts for no scope yet',
});

const unreached = (): EmbedAnswer => ({ ok: false, status: 503, code: 'unavailable', detail: 'the model gate could not be reached; try again' });

const badRequest = (detail: string): EmbedAnswer => ({ ok: false, status: 400, code: 'bad-request', detail });

const MODEL_ID = new RegExp(STORE_EMBED_LIMITS.modelIdPattern);

/** UTF-8 bytes of `text`, counted without encoding it; a lone surrogate counts as its replacement, 3. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit < 0xdc00 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * The texts a driver handed `embed`, copied into an array, or why they are refused. A Python list
 * arrives as a proxy that lives only for this call, so it is read here, before anything awaits, and
 * never past one text more than a call may send.
 */
function textsOf(texts: unknown): string[] | string {
  if (typeof texts !== 'object' || texts === null) return 'texts is a list of strings';
  const { texts: most } = STORE_EMBED_LIMITS;
  const list: unknown[] = [];
  if (typeof (texts as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function') {
    for (const text of texts as Iterable<unknown>) {
      if (list.length === most) return `a call embeds at most ${most} texts`;
      list.push(text);
    }
  } else {
    const { length } = texts as ArrayLike<unknown>;
    if (!Number.isSafeInteger(length) || length < 0) return 'texts is a list of strings';
    if (length > most) return `a call embeds at most ${most} texts`;
    for (let i = 0; i < length; i++) list.push((texts as ArrayLike<unknown>)[i]);
  }
  if (list.length === 0) return 'a call embeds at least one text';
  const { textBytes } = STORE_EMBED_LIMITS;
  for (const text of list) {
    if (typeof text !== 'string') return 'each text is a string';
    if (text.length === 0) return 'a text is not empty';
    if (text.length > textBytes || utf8Length(text) > textBytes) {
      return `a text is at most ${textBytes} bytes of UTF-8, and a longer one is refused, not truncated`;
    }
  }
  return list as string[];
}

/** The model a driver named, null for none, or why it is refused. */
function modelOf(model: unknown): string | null | { refused: string } {
  if (model === undefined || model === null) return null;
  if (typeof model !== 'string' || model.length > STORE_EMBED_LIMITS.modelIdLength || !MODEL_ID.test(model)) {
    return { refused: 'a model is named by its catalog id, provider:model' };
  }
  return model;
}

/**
 * The claim an object name makes: `<tenant>/<app>/<scope>/<binding>` (`scopeStoreObjectName`). The app
 * may hold one `/`, and it sits between the two ids, so the name splits one way. A name that makes
 * no claim binds nothing.
 */
function claimOf(name: string): ModelGateClaim | undefined {
  const parts = name.split('/');
  if (parts.length < 4) return undefined;
  const claim = { tenantId: parts[0]!, scopeId: parts[parts.length - 2]!, app: parts.slice(1, -2).join('/') };
  if (!claim.tenantId || !claim.scopeId || !claim.app || !parts[parts.length - 1]) return undefined;
  return claim as ModelGateClaim;
}

/** Whether `error` is the runtime refusing to copy what a call would send. */
const cannotSend = (error: unknown): boolean => (error as { name?: unknown } | null)?.name === 'DataCloneError';

/**
 * The capabilities for one object instance. `env` is the entry's own env, `ctx` the object's. Without
 * the models binding there is nothing to bind, and the entry writes nothing.
 */
export function storeCapabilities(env: Record<string, unknown>, ctx: StoreCapabilityContext): StoreCapabilities {
  const gate = env[STORE_MODELS_BINDING] as ModelGateBinding | undefined;
  if (!gate) return { driverEnv: {}, bind: () => false, bindStored: () => false };
  const namespace = env[STORE_OBJECT_BINDING] as { idFromName(name: string): unknown };
  let bound: string | undefined;
  let claim: ModelGateClaim | undefined;
  /** Hold `name` if it makes a claim and the object's id is its id. */
  const hold = (name: unknown): name is string => {
    if (typeof name !== 'string' || name.length === 0) return false;
    const claimed = claimOf(name);
    if (!claimed || !ctx.id.equals(namespace.idFromName(name))) return false;
    bound = name;
    claim = claimed;
    return true;
  };

  const embed = async (texts: unknown, model?: unknown): Promise<EmbedAnswer> => {
    const asking = claim;
    if (!asking) return notBound();
    let request: EmbedSent;
    try {
      const list = textsOf(texts);
      if (typeof list === 'string') return badRequest(list);
      const named = modelOf(model);
      if (named !== null && typeof named === 'object') return badRequest(named.refused);
      request = { texts: list, model: named };
    } catch {
      return badRequest('the texts could not be read; hand embed a list of strings');
    }
    try {
      return await gate.embed(asking, request);
    } catch (error) {
      return cannotSend(error) ? badRequest('the call could not be sent to the model gate as it stands') : unreached();
    }
  };

  return {
    driverEnv: { [STORE_EMBED_BINDING]: { embed } },
    bind(name) {
      if (name !== bound && !hold(name)) return false;
      if (ctx.storage.kv.get(STORE_NAME_KEY) !== name) ctx.storage.kv.put(STORE_NAME_KEY, name);
      return true;
    },
    bindStored() {
      if (bound !== undefined) return true;
      return hold(ctx.storage.kv.get(STORE_NAME_KEY));
    },
  };
}
