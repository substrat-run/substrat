import { base64url } from 'jose';
import { fleetRegionCredentials, type FleetRegionSubmission } from '@substrat-run/contracts';

type Destination = Pick<FleetRegionSubmission, 'id' | 'endpoint' | 'bucket' | 'bucketRegion' | 'baseDomain'>;
type Master = { version: number; key: string };
export type Envelope = { key_version: number; wrapped_key: string; ciphertext: string };

export const masterBinding = 'fleet_region_credentials'.toUpperCase() + '_KEY';

const encoder = new TextEncoder();
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

function masters(bindings: object) {
  const ring: Master & { previous?: Master } = JSON.parse(Reflect.get(bindings, masterBinding));
  const valid = (m: Master) => Number.isSafeInteger(m.version) && m.version > 0 &&
    typeof m.key === 'string' && base64url.decode(m.key).length === 32;
  if (!valid(ring) || (ring.previous !== undefined && (!valid(ring.previous) ||
      ring.previous.version >= ring.version || ring.previous.key === ring.key))) throw new Error('Invalid regional key configuration');
  return ring;
}

// A copied envelope cannot authorize a different region or redirected destination.
function context(r: Destination, version?: number) {
  return encoder.encode(JSON.stringify(['fleet-v1', r.id, r.endpoint, r.bucket, r.bucketRegion, r.baseDomain, version ?? 'payload']));
}

async function aes(bytes: Uint8Array) {
  if (bytes.length !== 32) throw new Error('Invalid key size');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function seal(key: Uint8Array, data: Uint8Array, additionalData: Uint8Array) {
  const iv = random(12);
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, await aes(key), data);
  return base64url.encode(iv) + '.' + base64url.encode(new Uint8Array(bytes));
}

async function open(key: Uint8Array, text: string, additionalData: Uint8Array) {
  const [nonce, body, extra] = text.split('.');
  if (!nonce || !body || extra !== undefined) throw new Error('Invalid envelope');
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64url.decode(nonce), additionalData }, await aes(key), base64url.decode(body)));
}

export async function credentialInsert(db: D1Database, bindings: object, input: FleetRegionSubmission) {
  if (!input.credentials) return [];
  const master = masters(bindings);
  const dataKey = random(32);
  const wrapped = await seal(base64url.decode(master.key), dataKey, context(input, master.version));
  const body = await seal(dataKey, encoder.encode(JSON.stringify(input.credentials)), context(input));
  return [db.prepare(`INSERT INTO fleet_region_credentials (region_id, key_version, wrapped_key, ciphertext)
    VALUES (?, ?, ?, ?)`).bind(input.id, master.version, wrapped, body)];
}

async function decrypt(bindings: object, row: Destination & Envelope) {
  const current = masters(bindings);
  const master = row.key_version === current.version ? current : current.previous;
  if (!master || master.version !== row.key_version) throw new Error();
  const dataKey = await open(base64url.decode(master.key), row.wrapped_key, context(row, master.version));
  const plaintext = await open(dataKey, row.ciphertext, context(row));
  const credentials = fleetRegionCredentials.parse(JSON.parse(new TextDecoder().decode(plaintext)));
  return { current, master, dataKey, credentials };
}

// Listing is read-only, including during rotation. Project only the two public fields.
export async function publicDeployment(bindings: object, region: Destination & { bucketKeyRef: string }, envelope: Envelope | null) {
  try {
    let source;
    if (envelope) {
      source = (await decrypt(bindings, { ...region, ...envelope })).credentials;
    } else {
      source = JSON.parse(Reflect.get(bindings, region.bucketKeyRef));
      if (source.endpoint !== region.endpoint || source.bucket !== region.bucket || source.bucketRegion !== region.bucketRegion) return null;
    }
    const publicKey = fleetRegionCredentials.shape.publicKey.parse(source.publicKey);
    const fleetPrefix = fleetRegionCredentials.shape.fleetPrefix.parse(source.fleetPrefix);
    return { publicKey, fleetPrefix: fleetPrefix ?? null };
  } catch {
    return null;
  }
}

/** The database failed, which says nothing about the credential. It carries nothing of the database's own error. */
export class CredentialStoreUnavailable extends Error {
  constructor() { super('Regional credentials unavailable'); }
}
const stored = <T>(query: Promise<T>) => query.catch(() => { throw new CredentialStoreUnavailable(); });

// Only an absent row permits legacy bindings. Never propagate JSON, crypto or database errors.
export async function regionCredential(db: D1Database, bindings: object, id: string, kind: 'platform' | 'bucket', ref: string) {
  try {
    const row = await stored(db.prepare(`SELECT id, endpoint, bucket, bucket_region AS bucketRegion, base_domain AS baseDomain,
      key_version, wrapped_key, ciphertext FROM fleet_region_credentials
      JOIN fleet_regions ON id = region_id WHERE region_id = ?`).bind(id).first<Destination & Envelope>());
    if (!row) {
      const legacy = Reflect.get(bindings, ref);
      return typeof legacy === 'string' ? legacy : undefined;
    }
    const { current, master, dataKey, credentials } = await decrypt(bindings, row);
    const { platformSecret, ...auth } = credentials;
    if (master.version !== current.version) {
      // The scheduled publication visits every region. Rewrap only after authenticating
      // the entire record, without overwriting a concurrent rotation.
      const wrapped = await seal(base64url.decode(current.key), dataKey, context(row, current.version));
      await stored(db.prepare(`UPDATE fleet_region_credentials SET key_version = ?, wrapped_key = ?
        WHERE region_id = ? AND key_version = ? AND wrapped_key = ?`)
        .bind(current.version, wrapped, id, master.version, row.wrapped_key).run());
    }
    return kind === 'platform' ? platformSecret :
      JSON.stringify({ ...auth, endpoint: row.endpoint, bucket: row.bucket, bucketRegion: row.bucketRegion });
  } catch (error) {
    throw error instanceof CredentialStoreUnavailable ? error : new Error('Regional credentials unavailable');
  }
}

/**
 * The deploy key id a region's sealed record holds, and its bucket: never a secret. A provisioning run's
 * register step (#4646) reads it back to know its write landed, and to know a row it meets is its own.
 */
export async function regionDeployKeyId(db: D1Database, bindings: object, id: string): Promise<{ readonly keyId: string; readonly bucket: string } | undefined> {
  try {
    const row = await db.prepare(`SELECT id, endpoint, bucket, bucket_region AS bucketRegion, base_domain AS baseDomain,
      key_version, wrapped_key, ciphertext FROM fleet_region_credentials
      JOIN fleet_regions ON id = region_id WHERE region_id = ?`).bind(id).first<Destination & Envelope>();
    if (!row) return undefined;
    const { credentials } = await decrypt(bindings, row);
    return { keyId: credentials.keyId, bucket: row.bucket };
  } catch {
    throw new Error('Regional credentials unavailable');
  }
}

/**
 * Whether another region's sealed record holds this deploy public key, read through `publicDeployment`, so
 * only the public part of each record leaves the read. A record that cannot be read is not "no": the
 * answer then names it, and a registration is refused. The rowid tells which region was registered first.
 */
export async function deployKeyElsewhere(db: D1Database, bindings: object, exceptId: string, publicKey: string): Promise<
  | { readonly holder: string; readonly rowid: number }
  | { readonly unreadable: string }
  | undefined
> {
  const rows = await db.prepare(`SELECT id, fleet_regions.rowid AS rowid, endpoint, bucket, bucket_region AS bucketRegion, base_domain AS baseDomain,
    bucket_key_ref AS bucketKeyRef, key_version, wrapped_key, ciphertext
    FROM fleet_region_credentials JOIN fleet_regions ON id = region_id WHERE region_id != ? ORDER BY fleet_regions.rowid`)
    .bind(exceptId).all<Destination & Envelope & { rowid: number; bucketKeyRef: string }>();
  for (const row of rows.results ?? []) {
    const shown = await publicDeployment(bindings, row, { key_version: row.key_version, wrapped_key: row.wrapped_key, ciphertext: row.ciphertext });
    if (!shown) return { unreadable: row.id };
    if (shown.publicKey === publicKey) return { holder: row.id, rowid: row.rowid };
  }
  return undefined;
}

/** The refusal of a deploy key another region holds, in the words both the staff route and a run use. */
export const deployKeyRefusal = (found: { holder: string } | { unreadable: string }): string =>
  'holder' in found
    ? `region ${found.holder} already holds this deploy public key: each region needs its own`
    : `region ${found.unreadable}'s record cannot be read, so whether it holds this deploy public key is not known: the registration is refused`;

// #4646: a provisioning run's cloud token and access-key secrets, sealed under the same master ring
// while the run needs them. Bound to the run and the purpose, so a sealed value copied to another run
// or another purpose does not open. Never rewrapped: a run lives an hour at most.
const runContext = (runId: string, purpose: string, version: number) =>
  encoder.encode(JSON.stringify(['region-run-v1', runId, purpose, version]));

export async function sealRunSecret(bindings: object, runId: string, purpose: string, plaintext: string): Promise<string> {
  const master = masters(bindings);
  return `${master.version}.${await seal(base64url.decode(master.key), encoder.encode(plaintext), runContext(runId, purpose, master.version))}`;
}

export async function openRunSecret(bindings: object, runId: string, purpose: string, sealed: string): Promise<string> {
  const at = sealed.indexOf('.');
  const version = Number(sealed.slice(0, at));
  const current = masters(bindings);
  const master = version === current.version ? current : current.previous;
  if (!master || master.version !== version) throw new Error('Run secret sealed under a retired key');
  return new TextDecoder().decode(await open(base64url.decode(master.key), sealed.slice(at + 1), runContext(runId, purpose, version)));
}
