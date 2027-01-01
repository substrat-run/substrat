import { compactVerify, importJWK } from 'jose';
import { signV4 } from '@substrat-run/adapter-cloudflare';
import type { FleetRegistry } from '@substrat-run/contracts';
import { SCHEDULED_PASS_CLAIM_MS, type ScheduledPassClaims } from './scheduled-pass.js';
import { refuse, refuseStatus } from './problem.js';
import { RegionRequestNotSent, sendToRegion } from './region-send.js';

type Region = Pick<FleetRegistry['regions'][number], 'id' | 'bucket' | 'bucketRegion' | 'endpoint' | 'bucketKeyRef'>;
const script = 'substrat-region';
const encode = new TextEncoder();
const hash = async (data: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encode.encode(data))),
  n => n.toString(16).padStart(2, '0')).join('');

async function verifyBuild(request: Request, regionId: string, publicKey: string) {
  const { proof, source } = await request.json<{ proof: string; source: string }>();
  if (typeof proof !== 'string' || proof.length > 32_768 || typeof source !== 'string' || !source) return null;
  const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: publicKey }, 'EdDSA');
  const { payload, protectedHeader } = await compactVerify(proof, key, { algorithms: ['EdDSA'] });
  const signed = JSON.parse(new TextDecoder().decode(payload));
  const { previous, manifest } = signed;
  const region = manifest.raw_metadata.bindings.find((binding: { name: string }) => binding.name === 'REGION_ID');
  if (protectedHeader.typ !== 'substrat-region-v1' || signed.regionId !== regionId || region?.text !== regionId ||
      (previous !== null && (typeof previous !== 'string' || !/^[0-9a-f]{16}$/.test(previous))) ||
      manifest.script_name !== script || manifest.main_module !== 'index.js' ||
      manifest.modules.length !== 1 || manifest.modules[0].name !== 'index.js' ||
      typeof manifest.version !== 'string' || !/^[0-9a-f]{16}$/.test(manifest.version) ||
      manifest.modules[0].sha256 !== await hash(source)) return null;
  return { source, previous: previous as string | null, manifest: JSON.stringify(manifest), version: manifest.version as string, digest: manifest.modules[0].sha256 as string };
}

class Conflict extends Error {}

// A registered region supplies the destination. The bucket credential also pins it:
// even a newly registered endpoint cannot redirect a signed request or receive code.
export async function deployRegion(
  region: Region, bindings: { PLATFORM_DRAIN_KICK?: DurableObjectNamespace }, request: Request, send: typeof fetch = fetch,
) {
  const credential = Reflect.get(bindings, region.bucketKeyRef);
  const { endpoint, bucket, bucketRegion, id } = region;
  let auth: Record<string, unknown> | null;
  try {
    auth = typeof credential === 'string' ? JSON.parse(credential) : null;
  } catch {
    return refuseStatus(503, 'Invalid region deploy credential.');
  }
  if (!auth || auth.endpoint !== endpoint || auth.bucket !== bucket || auth.bucketRegion !== bucketRegion ||
      typeof auth.keyId !== 'string' || !auth.keyId || typeof auth.secret !== 'string' || !auth.secret ||
      typeof auth.publicKey !== 'string' || !auth.publicKey) return refuseStatus(503, 'No matching region deploy credential.');
  // celld stores all fleet objects under the bucket prefix. Pointers inside
  // the fleet remain relative. Only the pinned credential chooses the prefix.
  const { keyId, secret, fleetPrefix } = auth;
  if (fleetPrefix !== undefined && (typeof fleetPrefix !== 'string' || fleetPrefix.length > 255 ||
      !/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/.test(fleetPrefix))) {
    return refuseStatus(503, 'Invalid regional fleet prefix.');
  }
  const root = '/' + bucket + '/' + (fleetPrefix ? fleetPrefix + '/' : '');
  const size = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > 20 * 1024 * 1024) return refuseStatus(413, 'Expected a build up to 20 MiB.');
  const build = await verifyBuild(request, id, auth.publicKey).catch(() => null);
  if (!build) return refuse('validation_failed', 'Expected a signed build for this region.');
  const { version, previous, digest } = build;
  const prefix = `deploy/${script}/${version}`;
  const pointer = JSON.stringify({ script_name: script, version, prefix, rollout: { percent: 100 } });

  async function object(key: string, body?: string, condition: Record<string, string> = {}) {
    const path = root + key;
    const method = body === undefined ? 'GET' : 'PUT';
    const payloadHash = key === prefix + '/index.js' ? digest : await hash(body ?? '');
    const headers = {
      'x-amz-date': new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''),
      'x-amz-content-sha256': payloadHash, ...condition,
    };
    const authorization = await signV4({
      method, path, headers: { ...headers, host: new URL(endpoint).host }, payloadHash,
      region: bucketRegion, service: 's3', keyId, secret,
    });
    // Never start a request that could outlive our claim, even after a stalled read.
    if (Date.now() + 15_000 >= expires) throw new Conflict();
    // A redirect is not followed: the signature is for this address alone, and `!res.ok` refuses the answer.
    const res = await sendToRegion(send, endpoint + path, {
      method, headers: { ...headers, authorization }, redirect: 'manual', signal: AbortSignal.timeout(15_000),
      ...(body === undefined ? {} : { body }),
    });
    if (res.status === 412 || res.status === 409) throw new Conflict();
    if (!res.ok) throw new Error('Bucket request failed');
    return res;
  }

  // A retry may find this pointer already at the target version.
  async function predecessorEtag(key: string) {
    const current = await object(key);
    const etag = current.headers.get('etag');
    const old = await current.json<{ script_name: string; version: string; prefix: string }>();
    if (old.script_name !== script || old.prefix !== `deploy/${script}/${old.version}`) throw new Conflict();
    if (old.version === version) return null;
    if (previous === null || !etag || old.version !== previous) throw new Conflict();
    return etag;
  }

  async function createPointer(key: string) {
    try {
      await object(key, pointer, { 'if-none-match': '*' });
    } catch (e) {
      if (!(e instanceof Conflict)) throw e;
      await predecessorEtag(key); // Only an identical initial deployment can be retried.
    }
  }

  // Serialize across isolates using a separate drain object per region. Unlike a
  // scheduled sweep, publication must fail closed if the claim is unavailable.
  const ns = bindings.PLATFORM_DRAIN_KICK;
  if (!ns) return refuseStatus(503, 'Regional deployment coordination unavailable.');
  const holder = crypto.randomUUID();
  const expires = Date.now() + SCHEDULED_PASS_CLAIM_MS;
  let claims: ScheduledPassClaims;
  try {
    claims = ns.get(ns.idFromName('region-deploy:' + id)) as unknown as ScheduledPassClaims;
    if (await claims.claimScheduledPass(holder, null) !== 'claimed') {
      return refuse('conflict', 'Another deployment is in progress for this region. Retry after it finishes.');
    }
  } catch {
    return refuseStatus(503, 'Regional deployment coordination unavailable.');
  }

  const named = `deploy/${script}/current.json`;
  const fleet = 'deploy/current.json';
  try {
    // The named pointer can be ahead after a failed fleet PUT. Only the fleet
    // authorizes a successor. Keep its original ETag through the final write.
    const fleetEtag = previous === null ? undefined : await predecessorEtag(fleet);
    if (fleetEtag === null) return Response.json({ version });
    await object(prefix + '/index.js', build.source);
    await object(prefix + '/manifest.json', build.manifest);
    if (fleetEtag === undefined) {
      await createPointer(named);
      await createPointer(fleet);
    } else {
      const namedEtag = await predecessorEtag(named);
      if (namedEtag !== null) await object(named, pointer, { 'if-match': namedEtag });
      await object(fleet, pointer, { 'if-match': fleetEtag });
    }
    return Response.json({ version });
  } catch (e) {
    if (e instanceof RegionRequestNotSent) return refuseStatus(500, 'Bucket request not sent. Check both pointers before retrying.');
    return e instanceof Conflict
      ? refuse('conflict', 'Check both pointers. Finish any pending named deployment, then rebuild against the current fleet version.')
      : refuseStatus(502, 'Bucket deployment failed. Check both pointers before retrying.');
  } finally {
    await claims.releaseScheduledPass(holder).catch(() => console.error('Region deployment claim will expire', id));
  }
}
