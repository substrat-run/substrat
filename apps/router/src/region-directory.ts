import { DurableObject } from 'cloudflare:workers';
import { EncryptJWT, jwtDecrypt } from 'jose';
import {
  FLEET_DIRECTORY_MAX_BYTES, FLEET_DIRECTORY_TTL_MS, fleetHealthKey, fleetDirectory, fleetDirectoryKey, type FleetDirectory,
} from '@substrat-run/contracts';
import { bindingRefusesRanges, clusterAddressesOfEnv, nodeAddressesIncomplete, REGION_EGRESS_ON, type EgressEnv } from './region-egress.js';
import { answerProblem } from './worker.js';
import { regionBuild, type BuildEnv } from './region-build.js';

export interface DirectoryEnv extends BuildEnv {
  REGION_ID?: string;
  REGION_PLATFORM_SECRET?: string;
  /** Bound on celld. Without it (workerd) the snapshot lives in the publisher's own storage and is read from there. */
  ROUTES?: KVNamespace;
  DIRECTORY: DurableObjectNamespace<DirectoryPublisher>;
  /** How long the region retries its own read of the directory before it answers 503, in milliseconds (default 2000). */
  REGION_DIRECTORY_RETRY_MS?: string;
}

const key = (id: string) => 'directory/v1/' + id;

// A single writer per fleet serializes the comparison and the whole-snapshot KV swap.
// Only this celld binding writes. Public requests read regional KV directly.
//
// Without KV (a workerd region, where a KV read may be a minute stale) the snapshot is kept in this object's
// storage and every reader asks the object: after a publish or a rollback no request is served from an older one.
export class DirectoryPublisher extends DurableObject<DirectoryEnv> {
  publish(next: FleetDirectory): Promise<boolean> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.read(next.regionId);
      if (current && current.startedAt >= next.startedAt) return false;
      if (this.env.ROUTES) await this.env.ROUTES.put(key(next.regionId), JSON.stringify(next));
      else await this.ctx.storage.put(key(next.regionId), next);
      return true;
    });
  }

  async read(regionId: string): Promise<FleetDirectory | null> {
    return this.env.ROUTES
      ? this.env.ROUTES.get<FleetDirectory>(key(regionId), 'json')
      : (await this.ctx.storage.get<FleetDirectory>(key(regionId))) ?? null;
  }
}

export async function receiveDirectory(request: Request, env: DirectoryEnv): Promise<Response> {
  const { REGION_ID: id, REGION_PLATFORM_SECRET: secret } = env;
  if (!id || !secret || request.method !== 'PUT') return answerProblem(404, 'Not found.');
  const size = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > FLEET_DIRECTORY_MAX_BYTES) {
    return answerProblem(413, 'Invalid directory size.');
  }
  let directory: FleetDirectory;
  try {
    const { payload } = await jwtDecrypt(await request.text(), await fleetDirectoryKey(id, secret), {
      audience: id, keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
      requiredClaims: ['exp', 'iat'], maxTokenAge: '90s',
    });
    directory = fleetDirectory.parse(payload.directory);
    // The authenticated iat above limits delivery to 90s. The snapshot can take
    // longer to build, but must predate issuance (iat has whole-second precision).
    if (directory.startedAt >= (payload.iat! + 1) * 1000) return answerProblem(409, 'Invalid directory start.');
  } catch {
    return answerProblem(403, 'Invalid directory publication.');
  }
  if (directory.regionId !== id || Date.now() - directory.startedAt >= FLEET_DIRECTORY_TTL_MS) {
    return answerProblem(409, 'Wrong region or stale directory.');
  }
  const accepted = await env.DIRECTORY.getByName(id).publish(directory);
  return accepted ? new Response(null, { status: 204 }) : answerProblem(409, 'Superseded directory.');
}

async function readDirectory(env: DirectoryEnv) {
  const id = env.REGION_ID;
  if (!id) return 'missing';
  const snapshot = env.ROUTES ? await env.ROUTES.get<FleetDirectory>(key(id), 'json') : await env.DIRECTORY.getByName(id).read(id);
  if (snapshot?.regionId !== id || !Array.isArray(snapshot.entries) || !Number.isSafeInteger(snapshot.startedAt)) return 'missing';
  if (Date.now() - snapshot.startedAt >= FLEET_DIRECTORY_TTL_MS) return 'expired';
  return snapshot;
}

export async function regionalEntries(env: DirectoryEnv) {
  const snapshot = await readDirectory(env);
  return typeof snapshot === 'string' ? undefined : snapshot.entries;
}

async function egressClosed(env: EgressEnv & { REGION_EGRESS?: string }): Promise<boolean> {
  if (env.REGION_EGRESS !== REGION_EGRESS_ON) return false;
  // Egress on and the network unbound: the app gets no outbound at all (`regionEgressOutbound`), which is closed too.
  if (!env.EGRESS_NET) return true;
  const cluster = clusterAddressesOfEnv(env);
  return !!cluster && !(await bindingRefusesRanges(env.EGRESS_NET, cluster));
}

// Answer only a fresh control-plane probe. An empty published directory is valid.
export async function regionHealth(request: Request, env: DirectoryEnv & EgressEnv & { REGION_EGRESS?: string }): Promise<Response> {
  const { REGION_ID: id, REGION_PLATFORM_SECRET: secret } = env;
  if (!id || !secret || request.method !== 'POST') return answerProblem(404, 'Not found.');
  const size = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > 2048) return answerProblem(413, 'Invalid probe size.');
  const key = await fleetHealthKey(id, secret);
  let nonce;
  try {
    const { payload } = await jwtDecrypt(await request.text(), key, {
      audience: id, subject: 'probe', requiredClaims: ['iat', 'exp', 'jti'], maxTokenAge: '30s',
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    });
    nonce = payload.jti;
  } catch {
    return answerProblem(403, 'Invalid regional probe.');
  }
  if (typeof nonce !== 'string' || !nonce || nonce.length > 64) return answerProblem(403, 'Invalid regional probe.');
  const snapshot = await readDirectory(env);
  // A node that needs the region's addresses and lacks them is not ready: its apps would have no way out.
  // A node whose egress is on and whose network does not refuse every range that must stay shut, its own region's nodes
  // included, answers no app call: it is not ready either, and says why (`bindingRefusesRanges` is what the egress asks).
  const state = typeof snapshot === 'string' ? snapshot : nodeAddressesIncomplete(env) ? 'incomplete' : await egressClosed(env) ? 'egress-closed' : 'ready';
  const reply = await new EncryptJWT({ state, build: await regionBuild(env) }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(id).setSubject('health').setJti(nonce).setIssuedAt().setExpirationTime('30s').encrypt(key);
  return new Response(reply, { headers: { 'cache-control': 'no-store' } });
}

/**
 * Retries the region's own directory read while its owner moves to another node: short waits, 2 s in all by default,
 * then the last failure. Only a READ the region makes for itself, before anything is dispatched to an app, is passed
 * through here; a call to an app is never retried.
 */
export const directoryRetryBudget = (env: DirectoryEnv) => {
  const budget = Number(env.REGION_DIRECTORY_RETRY_MS ?? 2000);
  return Number.isFinite(budget) && budget >= 0 ? budget : 2000;
};

export async function withDirectoryRetry<T>(env: DirectoryEnv, read: () => Promise<T>): Promise<T> {
  const until = Date.now() + directoryRetryBudget(env);
  for (let wait = 50; ; wait = Math.min(wait * 2, 400)) {
    try {
      return await read();
    } catch (error) {
      // Jittered, so requests meeting a struggling owner together do not come back together.
      const pause = Math.round(wait * (0.5 + Math.random()));
      if (Date.now() + pause >= until) throw error;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
}

export async function directoryEntry(env: DirectoryEnv, hostname: string) {
  return (await regionalEntries(env))?.find(entry => entry.hostname === hostname);
}
