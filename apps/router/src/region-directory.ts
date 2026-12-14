import { DurableObject } from 'cloudflare:workers';
import { jwtDecrypt } from 'jose';
import {
  FLEET_DIRECTORY_MAX_BYTES, FLEET_DIRECTORY_TTL_MS, fleetDirectory, fleetDirectoryKey, type FleetDirectory,
} from '@substrat-run/contracts';
import { answerProblem } from './worker.js';

export interface DirectoryEnv {
  REGION_ID?: string;
  REGION_PLATFORM_SECRET?: string;
  ROUTES: KVNamespace;
  DIRECTORY: DurableObjectNamespace<DirectoryPublisher>;
}

const key = (id: string) => 'directory/v1/' + id;

// A single writer per fleet serializes the comparison and the whole-snapshot KV swap.
// Only this celld binding writes. Public requests read regional KV directly.
export class DirectoryPublisher extends DurableObject<DirectoryEnv> {
  publish(next: FleetDirectory): Promise<boolean> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.env.ROUTES.get<FleetDirectory>(key(next.regionId), 'json');
      if (current && current.startedAt >= next.startedAt) return false;
      await this.env.ROUTES.put(key(next.regionId), JSON.stringify(next));
      return true;
    });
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

export async function regionalEntries(env: DirectoryEnv) {
  const id = env.REGION_ID;
  // The supervisor rereads this after the router has checked the fleet secret.
  if (!id) return undefined;
  const snapshot = await env.ROUTES.get<FleetDirectory>(key(id), 'json');
  if (snapshot?.regionId !== id || Date.now() - snapshot.startedAt >= FLEET_DIRECTORY_TTL_MS) return undefined;
  return snapshot.entries;
}

export async function directoryEntry(env: DirectoryEnv, hostname: string) {
  return (await regionalEntries(env))?.find(entry => entry.hostname === hostname);
}
