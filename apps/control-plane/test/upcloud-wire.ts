import { signSigV4Headers } from '@substrat-run/contracts';
import type { UpcloudFetch } from '../src/region-provision/upcloud.js';
import type { WireFault, WireOperation } from './provider-client-contract.js';

/**
 * UpCloud's API (1.3) as a hand-written recording: HAND-WRITTEN from the public documentation
 * (developers.upcloud.com/1.3, read 2026-12-26) and, for managed object storage, from the types and recorded
 * fixtures of UpCloud's public Go SDK (github.com/UpCloudLtd/upcloud-go-api). It was never recorded from
 * the real API, and no request of this suite leaves the process. Where the documentation leaves a shape open,
 * this wire picks one and `OPEN_SHAPES` names it: those are what the first real, owner-approved call confirms.
 */
export const OPEN_SHAPES = [
  'Paging: which lists honour limit/offset (documented for /server only; the SDK pages object storage lists), their maximum (the SDK says 100), and whether an endpoint that ignores them returns everything (the guard then sees repeated ids and refuses).',
  'Paging under change: offsets shift when an item is removed between two pages (by this run, another run or a person, more so where a label filter is ignored), so a walk can skip an item and still end complete. Neither the repeated-id check nor the empty-page end sees it, so the client walks every list again until two passes in a row agree (at most OFFSET_PASSES_MAX, then not complete); a change that lands identically in two passes can still hide an item.',
  'Paging: how the last page shows (no total count is documented): the client walks to an empty page.',
  'Label filter on /storage/private and /network (documented for /storage) and on /object-storage-2 (not documented): the client filters by the run\'s label itself too. Look-alikes (the run\'s name prefix without its label) are found by walking the same lists without the filter, so that walk pages through every server, private network, private storage and object storage of the account. Disks are listed from /storage/private, since /storage lists every public template as well and an ignored filter would page through them all to LIST_PAGES_MAX.',
  'A server create\'s answer: whether it carries labels (the documented example has none; the client returns the labels it asked for, so a label shape the API ignores shows only at the first list), and that it names its clone disk as storage_devices.storage_device[].storage, which the run notes so its undo removes the disk with the server whatever its labels read.',
  'Disk labels: that storage_device labels given at a clone reach the storage and appear in /storage/private lists and in /server/{uuid} storage_devices. Without them a run\'s own server is still removed with its noted disk; a disk found later by label and name but showing none is kept and named, with its cost.',
  'GET /storage/{uuid}: the attachment as storage.servers.server[] of server uuids, and the backups as storage.backups.backup[] of uuids (a read without them names "any backups" as kept).',
  'DELETE /storage/{uuid}?backups=keep leaves the disk\'s backups (documented values keep, keep_latest, delete); no backup is priced, so a kept one is named as possibly billed and no sum is given.',
  'DELETE /server/{uuid} with no storages parameter leaves the disks, detached and listed (documented in summary only).',
  'user_data: the size limit (16 KiB assumed), whether metadata "yes" is needed for cloud-init to read it, and that no GET answer returns it (the documented GET example has none).',
  'Errors: an expired token answering 401 (only the general 401 is documented), and rate limiting as 429 (not documented at all, nor Retry-After).',
  'Tokens: whether a token may delete itself (DELETE /account/tokens/{id} with the same token); the client needs the token\'s id, which the person gives with the token.',
  'Prices: /price amounts in cents of the account\'s currency per hour (the unit is not documented), storage_maxiops as the disk price per GB, tax not included, and no item for object storage or the private network (plan.ts prices those). A unit read wrong is caught by PRICE_REFERENCE (a factor 3 from the hand-read page refuses), as long as the API\'s 2xCPU-4GB is one of the page\'s 2-CPU 4-GB tiers.',
  'Object storage: the create body and answer (from the SDK\'s recorded fixture), the endpoint as endpoints[type=public].domain_name, a bucket list entry marked deleted while it goes, whether deleting a user takes its keys (the client deletes them first).',
  'Object storage policies: the document is sent URL-encoded JSON (as the API reference shows); whether deleting a user detaches its policies, and whether an attached policy can be deleted, is not documented, so the client detaches, removes the user, then the policy, and takes 404 as gone. A repeated policy create or attach is assumed to answer 409: the client reads the policy back and keeps it only if it says exactly the one bucket, and the run\'s user step is done on a read of the user\'s policies (reachOf), so a user whose policy call failed is converged on the next attempt.',
  'The private network\'s address range: a client option, not a documented default.',
  'The account a token belongs to: account.username from GET /account, stored with the run and compared before every step, undo and kept pass. A sub-account has its own username, so its token reads as another account: it goes on only while it reads one of the run\'s recorded items by id, and is refused when it reads none.',
  'A private network\'s attached servers: read as servers.server[].uuid from GET /network/{uuid}, as the documented example shows them, whatever their labels. An answer without the list is not read as none: the undo keeps the network. Whether a DELETE of a network a server is still attached to is refused (the double answers 409 NETWORK_NOT_EMPTY) is not documented, so the undo does not rest on it.',
  'Object storage policy by prefix: the users-and-access-control page says policies are AWS IAM JSON with Allow and Deny (a Deny wins), resources narrower than a bucket (`<bucket>/reports/*`) and an `s3:prefix` condition on listing, but shows no full document. The client sends contracts\' fleetBucketPolicies exactly (the documents the local proof runs under): the nodes get Get, Put and Delete on `<prefix>/v1/*`, ListBucket with s3:prefix `<prefix>/v1/*`, and a Deny on Put and Delete under `<prefix>/v1/deploy/*`; the deploy user Get, Put and Delete on `<prefix>/v1/deploy/*` and ListBucket under it; the user a removal makes for a moment (`user-inspect`) ListBucket, ListBucketMultipartUploads and GetBucketVersioning on the bucket, with no condition and no object action. Whether UpCloud takes the last two actions in a policy is not on the page. The first check confirms each is accepted and read back as sent.',
  'Object storage S3 listing, which a removal reads before it removes the run\'s bucket: the S3 API is the storage\'s public endpoint, signed with SigV4 for the service\'s region (the `region` field of /object-storage-2, `europe-1` in the Go SDK fixtures) and service `s3`, path style (`https://<endpoint>/<bucket>`). The client asks ListObjectsV2 (`list-type=2&max-keys=1`), ListMultipartUploads (`uploads&max-uploads=1`) and GetBucketVersioning (`versioning`) and reads the XML AWS documents: `<ListBucketResult>` with `<Contents>` or `<KeyCount>`, `<ListMultipartUploadsResult>` with `<Upload>`, `<VersioningConfiguration>` with no `<Status>` for never turned on. Not confirmed: that the endpoint takes path style and signs for the service region, that it implements ListMultipartUploads and GetBucketVersioning, and the answer shapes. A refusal or any other answer keeps the bucket, named, so a shape that differs leaves the bucket in place, never removes it.',
  'Object storage policy, proven by refused writes before any node is given a key: with the nodes\' key, a Put under `<prefix>/v1/deploy/`, a Put outside `<prefix>/v1/` and a Put or a List in another bucket are each refused; with the deploy key, a Get and a Put outside `<prefix>/v1/deploy/` are each refused. Not stated by the docs: that the Deny wins over the wider Allow on this service, that s3:prefix is matched as a pattern (StringLike), and that a multipart upload is judged by the same Put. Until each refusal is seen, no node gets a key.',
  'The window before the firewall (first run): whether a server can exist before it boots with its firewall set. The servers page says "New servers are automatically started." and its create table has firewall on/off and no start, boot or rules field; the firewall page says nothing of what a firewall that is on and holds no rules does with inbound traffic, and lists 409 SERVER_STATE_ILLEGAL for adding rules without naming the state it wants (developers.upcloud.com/1.3/8-servers/ and /11-firewall/, read 2026-12-27). So the run creates, then sets and reads back the rules, and the plan names the window between. The first run settles: the inbound default of a firewall with no rules; whether rules are accepted on a server in maintenance right after create; whether a create with a stopped state or a later stop, rules, start order is possible, and whether user_data runs on that first start.',
  'Firewall read-back: GET /server/{uuid}/firewall_rule is written from the firewall page with every field listed and the unused ones empty; the client compares on the fields it sends. The page says changes take 1-2 minutes to take effect, so a read showing the rules is not proof they are applied yet: the plan names that window.',
  'Firewall (first on the check list): the product docs say it is stateless and lets in replies to a server\'s own TCP connections only, so the client states tcp-only, and a node firewall admits UDP replies only from the configured resolvers (source port 53) and NTP servers (123), and only to the node\'s ephemeral ports (destination_port_start/end 32768-60999, Linux\'s default ip_local_port_range, which the node setup keeps). Without them every plan says DNS and NTP replies are dropped. ICMP replies (ping, path-MTU messages) are not admitted.',
  'Server details: networking.interfaces.interface[] with type, network and ip_addresses.ip_address[].family and .address; a server create names its private address (ip_address[].address with dhcp_provided: yes, documented in the create example), and the firewall step reads it back on the private interface. Whether DHCP then offers that address, as the docs\' dhcp_provided suggests, is for the first run to show; the docs say every server has a utility address that cannot be removed, so one utility interface is accepted.',
  'Encryption at rest: storage_device encrypted: yes on the clone (documented, free of charge), read back as storage.encrypted on GET /storage/{uuid}. Whether a clone of the stock public template accepts it, and that it costs nothing there, is for the first run to show.',
  'user_data with metadata "yes" stays readable at 169.254.169.254 by every process on the node for the server\'s life: what it carries must be single-use, short-lived and spent at first boot. App egress refuses 169.254/16; the node supervisor\'s own network is not judged by that.',
  'A bucket or user create is taken as made on any 2xx with no body checked.',
  'Object counts: a bucket list entry\'s total_objects is read as the bucket\'s count, and a missing one as not known. Whether it is live or a usage figure updated now and then is not documented: a count that lags may read 0 for a bucket just written to, so the undo removes the run\'s users and keys before it counts.',
  'Removal of what holds data is never forced: whether DELETE of a bucket that holds objects is refused, and with what status, is not documented (the double assumes 409, as S3 does); the client counts first, and the undo keeps a bucket whose removal is refused. A service is deleted without force=true and only once its buckets and users are gone; a 409 there is a failure, reported. Whether DELETE of a service still holding a bucket or user is refused at all is not documented either, so never forcing rests on the undo\'s order (users and keys, then buckets, then the service) until the first run shows the refusal. Whether a bucket listed as deleted (still going) still holds its service is not documented: if it does, the storage\'s removal fails, the token is kept, and the next undo removes it.',
  'A labels field on every listed item: the labelled lists throw on an item without one, since whether it is the run\'s cannot be told; the look-alike walk, unfiltered and over items of others, reads an absent field as no labels and judges by name alone, so one foreign item without it does not fail an undo. Whether the API lists labels: [] on every item is for the first run to show.',
] as const;

type Json = Record<string, unknown>;
export const TEMPLATE_UUID = '01000000-0000-4000-8000-000030240200';
type Label = { key: string; value: string };

interface Server { uuid: string; hostname: string; title: string; plan: string; zone: string; state: 'started' | 'maintenance' | 'stopped'; stoppingReads?: number; labels: Label[]; network: string; privateAddress: string; disks: string[]; userData?: string; firewall: unknown[] }
interface Disk { uuid: string; title: string; size: number; labels: Label[]; server?: string; backups?: string[]; type?: 'normal' | 'backup' | 'template'; encrypted?: boolean; untyped?: true }
interface Network { uuid: string; name: string; zone: string; labels: Label[] }
interface Service { uuid: string; name: string; region: string; labels: Label[]; buckets: { name: string; deleted: boolean; objects?: number; listed?: boolean; uploads?: boolean; versioning?: 'Enabled' | 'Suspended' }[]; users: { username: string; keys: string[]; policies: string[] }[]; policies: { name: string; document: string }[] }

const PRICE_ZONE = {
  name: 'zone-1',
  firewall: { amount: 1, price: 0.56 },
  ipv4_address: { amount: 1, price: 0.336 },
  server_memory: { amount: 256, price: 0.45 },
  storage_maxiops: { amount: 1, price: 0.028 },
  'server_plan_2xCPU-4GB': { amount: 1, price: 4.4642 },
};

export class UpcloudWire {
  readonly servers: Server[] = [];
  /** How many reads of a server a stop stays in maintenance before it reads stopped: a stop still under way. */
  stopReads = 0;
  readonly disks: Disk[] = [];
  readonly networks: Network[] = [];
  /** Devices a server create's answer lists besides the clone (the clone's source, say). */
  answerAlso: Json[] = [];
  /** Templates listed before the public one, as an account's own private templates may be. */
  templatesBefore: Json[] = [];
  /** Interfaces a server's details list beyond the documented three. */
  extraInterfaces: Json[] = [];
  /** A clone asked for encrypted comes out unencrypted, as if the request were ignored. */
  ignoreEncrypted = false;
  /** A firewall read leaves out the last rule set, as a set not yet applied might. */
  firewallReadDropsLast = false;
  /** A server create's answer whose devices carry no titles. */
  answerWithoutTitles = false;
  readonly services: Service[] = [];
  /** Tokens by their bearer string, with their id. */
  readonly tokens = new Map<string, { id: string; expired: boolean }>();
  revokeAnswer: 'revoked' | 'expires' | 'fails' = 'revoked';
  /** Pages hold at most this many items, whatever limit is asked: a cap the client is not told of. */
  pageCap = 100;
  /** The provider repeats the token in its error bodies. */
  echoToken = true;
  readonly requests: { method: string; path: string; body?: unknown }[] = [];
  /** Each access key's secret, by its id, as the storage holds it to check a signed S3 request. */
  readonly secrets = new Map<string, string>();
  private faults: { operation: WireOperation; fault: WireFault }[] = [];
  private seq = 0;

  issue(token: string): string {
    const id = `0c${String(++this.seq).padStart(6, '0')}-0000-4000-8000-000000000000`;
    this.tokens.set(token, { id, expired: false });
    return id;
  }

  fault(operation: WireOperation, fault: WireFault): void {
    this.faults.push({ operation, fault });
  }

  private uuid(prefix: string): string {
    return `${prefix}${String(++this.seq).padStart(6, '0')}-0000-4000-8000-${String(this.seq).padStart(12, '0')}`;
  }

  readonly fetch: UpcloudFetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname.endsWith('.upcloudobjects.example')) return this.s3(u, init);
    const path = u.pathname.replace(/^\/1\.3/, '');
    const body = init.body === undefined ? undefined : (JSON.parse(init.body) as Json);
    this.requests.push({ method: init.method, path: `${path}${u.search}`, ...(body === undefined ? {} : { body }) });
    const token = /^Bearer (.+)$/.exec(init.headers.Authorization ?? '')?.[1] ?? '';
    const held = this.tokens.get(token);
    if (!held || held.expired) return this.error(401, 'AUTHENTICATION_FAILED', 'Authentication failed using the given token.', token);

    const operation = this.operationOf(init.method, path);
    const i = this.faults.findIndex((f) => f.operation === operation);
    const fault = i < 0 ? undefined : this.faults.splice(i, 1)[0]!.fault;
    if (fault === 'rate-limited') return this.error(429, 'RATE_LIMITED', `Too many requests for ${token}.`, token);
    if (fault === 'server-error') return this.error(503, 'SERVICE_UNAVAILABLE', `Maintenance (request by ${token}).`, token);

    const answer = this.route(init.method, path, u.searchParams, body, token);
    if (fault === 'lost-answer') return this.error(502, 'BAD_GATEWAY', 'Bad gateway.', token);
    if (fault === 'hang-after-made') {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    return answer;
  };

  /**
   * A storage's S3 endpoint, path style: the request's signature is checked by signing it again with the key's
   * secret (a wrong secret, region or service is refused), and the key's user must hold a policy that allows the
   * action on the whole bucket, with no condition. Answers as S3 documents them, in XML.
   */
  private async s3(u: URL, init: Parameters<UpcloudFetch>[1]): Promise<{ status: number; text(): Promise<string> }> {
    this.requests.push({ method: init.method, path: `s3 ${u.hostname}${u.pathname}${u.search}` });
    const xml = (status: number, body: string) => ({ status, text: async () => `<?xml version="1.0" encoding="UTF-8"?>${body}` });
    const refused = (code: string) => xml(403, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
    const service = this.services.find((s) => u.hostname === `${s.uuid.slice(0, 5)}.upcloudobjects.example`);
    if (!service || init.method !== 'GET') return xml(404, '<Error><Code>NoSuchHost</Code></Error>');
    const auth = init.headers.authorization ?? '';
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/\d{8}\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/.exec(auth);
    if (!m) return refused('AccessDenied');
    const [, keyId, region, svc] = m as unknown as [string, string, string, string];
    const user = service.users.find((x) => x.keys.includes(keyId));
    const secret = this.secrets.get(keyId);
    if (!user || !secret) return refused('InvalidAccessKeyId');
    const date = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(init.headers['x-amz-date'] ?? '');
    if (!date || region !== service.region || svc !== 's3') return refused('SignatureDoesNotMatch');
    const [, y, mo, d, h, mi, se] = date.map(Number) as number[];
    const again = await signSigV4Headers({
      method: init.method, host: u.host, path: decodeURIComponent(u.pathname), query: [...u.searchParams.entries()],
      credentials: { accessKeyId: keyId, secretAccessKey: secret }, region, service: 's3', now: Date.UTC(y!, mo! - 1, d!, h!, mi!, se!),
    }, { payloadHash: init.headers['x-amz-content-sha256'] ?? '', contentSha256: true });
    if (again.headers.authorization !== auth) return refused('SignatureDoesNotMatch');
    const name = decodeURIComponent(u.pathname.slice(1));
    const bucket = service.buckets.find((b) => b.name === name && !b.deleted);
    if (!bucket) return xml(404, '<Error><Code>NoSuchBucket</Code></Error>');
    const action = u.searchParams.has('versioning') ? 's3:GetBucketVersioning' : u.searchParams.has('uploads') ? 's3:ListBucketMultipartUploads' : u.searchParams.get('list-type') === '2' ? 's3:ListBucket' : undefined;
    if (!action) return xml(400, '<Error><Code>InvalidRequest</Code></Error>');
    const allows = user.policies.some((p) => {
      const doc = JSON.parse(decodeURIComponent(service.policies.find((x) => x.name === p)?.document ?? '%7B%7D')) as { Statement?: { Effect?: string; Action?: string[]; Resource?: string[]; Condition?: unknown }[] };
      return (doc.Statement ?? []).some((st) => st.Effect === 'Allow' && st.Condition === undefined && st.Action?.includes(action) && st.Resource?.includes(`arn:aws:s3:::${name}`));
    });
    if (!allows) return refused('AccessDenied');
    const ns = 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
    if (action === 's3:GetBucketVersioning') return xml(200, bucket.versioning ? `<VersioningConfiguration ${ns}><Status>${bucket.versioning}</Status></VersioningConfiguration>` : `<VersioningConfiguration ${ns}/>`);
    if (action === 's3:ListBucketMultipartUploads') {
      return xml(200, `<ListMultipartUploadsResult ${ns}><Bucket>${name}</Bucket><MaxUploads>1</MaxUploads><IsTruncated>false</IsTruncated>${bucket.uploads ? '<Upload><Key>fleet/v1/part</Key><UploadId>u-1</UploadId></Upload>' : ''}</ListMultipartUploadsResult>`);
    }
    const shown = bucket.listed === true || (bucket.objects ?? 0) !== 0;
    return xml(200, `<ListBucketResult ${ns}><Name>${name}</Name><Prefix></Prefix><KeyCount>${shown ? 1 : 0}</KeyCount><MaxKeys>1</MaxKeys><IsTruncated>${shown && (bucket.objects ?? 0) > 1}</IsTruncated>${shown ? '<Contents><Key>fleet/v1/object</Key><Size>1</Size></Contents>' : ''}</ListBucketResult>`);
  }

  private operationOf(method: string, path: string): WireOperation {
    if (path.startsWith('/account/tokens')) return 'revoke';
    if (path === '/price' || path === '/account') return 'prices';
    if (method === 'DELETE') return 'remove';
    if (method === 'PUT') return 'firewall';
    if (method === 'POST' && path.endsWith('/stop')) return 'stop';
    if (method === 'POST' && path.includes('/policies')) return 'policy';
    if (method === 'POST') return 'create';
    return 'list';
  }

  private ok(status: number, json?: unknown) {
    const text = json === undefined ? '' : JSON.stringify(json);
    return { status, text: async () => text };
  }

  private error(status: number, code: string, message: string, token: string) {
    const words = this.echoToken ? `${message} (token ${token})` : message;
    return this.ok(status, { error: { error_code: code, error_message: words } });
  }

  private page<T>(items: T[], q: URLSearchParams): T[] {
    const limit = Math.min(Number(q.get('limit') ?? 100), this.pageCap);
    const offset = Number(q.get('offset') ?? 0);
    return items.slice(offset, offset + limit);
  }

  private labelled<T extends { labels: Label[] }>(items: T[], q: URLSearchParams): T[] {
    const filter = q.get('label');
    if (!filter) return items;
    const [key, value] = filter.split('=') as [string, string?];
    return items.filter((r) => r.labels.some((l) => l.key.toLowerCase() === key.toLowerCase() && (value === undefined || l.value === value)));
  }

  private route(method: string, path: string, q: URLSearchParams, body: Json | undefined, token: string) {
    const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
    const notFound = (code: string) => this.error(404, code, 'Not found.', token);
    const [root, id, sub, subId, leaf, leafId] = parts;

    if (method === 'GET' && root === 'price') return this.ok(200, { prices: { zone: [PRICE_ZONE] } });
    if (method === 'GET' && root === 'account' && !id) return this.ok(200, { account: { username: 'example', credits: 1000, currency: 'EUR' } });
    if (root === 'account' && id === 'tokens' && method === 'DELETE') {
      if (this.revokeAnswer === 'fails') return this.error(500, 'INTERNAL_ERROR', 'Internal error.', token);
      const entry = [...this.tokens.entries()].find(([, t]) => t.id === sub);
      if (!entry) return notFound('TOKEN_NOT_FOUND');
      this.tokens.delete(entry[0]);
      return this.ok(204);
    }

    if (root === 'storage' && id === 'template' && method === 'GET') {
      return this.ok(200, { storages: { storage: [...this.templatesBefore, { uuid: '01000000-0000-4000-8000-000030240200', title: 'Ubuntu Server 24.04 LTS (Noble Numbat)', type: 'template', access: 'public' }] } });
    }

    if (root === 'network') {
      if (method === 'POST' && !id) {
        const n = body?.network as Json;
        const made: Network = { uuid: this.uuid('03'), name: String(n.name), zone: String(n.zone), labels: (n.labels as Label[]) ?? [] };
        this.networks.push(made);
        return this.ok(201, { network: { ...this.networkView(made) } });
      }
      if (method === 'GET' && !id) return this.ok(200, { networks: { network: this.page(this.labelled(this.networks, q), q).map((n) => this.networkView(n)) } });
      if (method === 'GET' && id) {
        const found = this.networks.find((n) => n.uuid === id);
        return found ? this.ok(200, { network: this.networkView(found) }) : notFound('NETWORK_NOT_FOUND');
      }
      if (method === 'DELETE' && id) {
        const i = this.networks.findIndex((n) => n.uuid === id);
        if (i < 0) return notFound('NETWORK_NOT_FOUND');
        if (this.servers.some((s) => s.network === id)) return this.error(409, 'NETWORK_NOT_EMPTY', 'All cloud servers must be detached.', token);
        this.networks.splice(i, 1);
        return this.ok(204);
      }
    }

    if (root === 'server') {
      if (method === 'POST' && !id) {
        const s = body?.server as Json;
        const device = ((s.storage_devices as Json).storage_device as Json[])[0]!;
        const priv = ((s.networking as Json).interfaces as { interface: Json[] }).interface.find((x) => x.type === 'private');
        if (!this.networks.some((n) => n.uuid === priv?.network)) return notFound('NETWORK_NOT_FOUND');
        const server: Server = {
          uuid: this.uuid('00'), hostname: String(s.hostname), title: String(s.title), plan: String(s.plan), zone: String(s.zone), state: 'started',
          labels: ((s.labels as { label: Label[] }).label) ?? [], network: String(priv!.network), disks: [], firewall: [],
          // An address named on the private interface is the one it gets; else the next free one, as the docs say.
          privateAddress: String(((priv!.ip_addresses as { ip_address: Json[] }).ip_address[0] ?? {}).address ?? `172.16.0.${10 + this.servers.length}`),
          ...(typeof s.user_data === 'string' ? { userData: s.user_data } : {}),
        };
        const disk: Disk = { uuid: this.uuid('01'), title: String(device.title), size: Number(device.size), labels: (device.labels as Label[]) ?? [], server: server.uuid, encrypted: device.encrypted === 'yes' && !this.ignoreEncrypted };
        server.disks.push(disk.uuid);
        this.servers.push(server);
        this.disks.push(disk);
        // As the documented create answer: no labels, state maintenance, the storage devices.
        const devices: Json[] = [{ storage: disk.uuid, storage_title: disk.title, storage_size: disk.size, type: 'disk' }, ...this.answerAlso];
        if (this.answerWithoutTitles) for (const d of devices) delete d.storage_title;
        return this.ok(202, { server: { uuid: server.uuid, hostname: server.hostname, title: server.title, plan: server.plan, zone: server.zone, state: 'maintenance', storage_devices: { storage_device: devices } } });
      }
      if (method === 'GET' && !id) {
        return this.ok(200, { servers: { server: this.page(this.labelled(this.servers, q), q).map((s) => ({ uuid: s.uuid, hostname: s.hostname, title: s.title, plan: s.plan, state: s.state, zone: s.zone, labels: { label: s.labels } })) } });
      }
      const server = this.servers.find((s) => s.uuid === id);
      if (!server) return notFound('SERVER_NOT_FOUND');
      if (method === 'GET' && !sub) {
        // A stop still under way reads maintenance, and stopped once its reads are spent.
        if (server.state === 'maintenance' && server.stoppingReads !== undefined && server.stoppingReads-- <= 0) (server.state = 'stopped', delete server.stoppingReads);
        const devices = server.disks.map((d) => this.disks.find((x) => x.uuid === d)!).map((d) => ({ storage: d.uuid, storage_title: d.title, storage_size: d.size, type: 'disk', labels: d.labels }));
        // As the documented details: every server also has a utility interface, which the create cannot leave out.
        const networking = { interfaces: { interface: [
          { index: 1, type: 'public', network: '03000000-0000-4000-8100-000000000000', ip_addresses: { ip_address: [{ address: '198.51.100.10', family: 'IPv4' }] } },
          { index: 2, type: 'utility', network: '03000000-0000-4000-8045-000000000000', ip_addresses: { ip_address: [{ address: '10.1.0.10', family: 'IPv4' }] } },
          { index: 3, type: 'private', network: server.network, ip_addresses: { ip_address: [{ address: server.privateAddress, family: 'IPv4' }] } },
          ...this.extraInterfaces,
        ] } };
        return this.ok(200, { server: { uuid: server.uuid, hostname: server.hostname, title: server.title, plan: server.plan, state: server.state, labels: { label: server.labels }, storage_devices: { storage_device: devices }, networking } });
      }
      if (method === 'POST' && sub === 'stop') {
        if (server.state !== 'started') return this.error(409, 'SERVER_STATE_ILLEGAL', 'The server is not started.', token);
        if (this.stopReads > 0) (server.state = 'maintenance', (server.stoppingReads = this.stopReads));
        else server.state = 'stopped';
        return this.ok(200, { server: { uuid: server.uuid, state: 'started' } });
      }
      if (method === 'PUT' && sub === 'firewall_rule') {
        server.firewall = ((body?.firewall_rules as Json).firewall_rule as unknown[]) ?? [];
        return this.ok(204);
      }
      if (method === 'GET' && sub === 'firewall_rule') {
        // Written by hand from the firewall page: a read lists every field, the ones not set empty.
        const empty = { comment: '', destination_address_start: '', destination_address_end: '', destination_port_start: '', destination_port_end: '', icmp_type: '', family: '', protocol: '', source_address_start: '', source_address_end: '', source_port_start: '', source_port_end: '' };
        const shown = this.firewallReadDropsLast ? server.firewall.slice(0, -1) : server.firewall;
        return this.ok(200, { firewall_rules: { firewall_rule: shown.map((r) => ({ ...empty, ...(r as Json) })) } });
      }
      if (method === 'DELETE' && !sub) {
        if (server.state !== 'stopped') return this.error(409, 'SERVER_STATE_ILLEGAL', 'The server must be stopped.', token);
        for (const d of this.disks) if (d.server === server.uuid) delete d.server;
        this.servers.splice(this.servers.indexOf(server), 1);
        return this.ok(204);
      }
    }

    if (root === 'storage') {
      // `/storage` lists the public templates too; `/storage/private` the account's own storages only.
      if (method === 'GET' && (!id || id === 'private')) {
        return this.ok(200, { storages: { storage: this.page(this.labelled(this.disks, q), q).map((d) => ({ uuid: d.uuid, title: d.title, size: d.size, labels: d.labels, state: 'online', ...(d.untyped ? {} : { type: d.type ?? 'normal' }), access: 'private' })) } });
      }
      if (method === 'GET' && id === TEMPLATE_UUID) return this.ok(200, { storage: { uuid: TEMPLATE_UUID, title: 'Ubuntu Server 24.04 LTS (Noble Numbat)', size: 4, type: 'template', access: 'public', labels: [], servers: { server: [] } } });
      const disk = this.disks.find((d) => d.uuid === id);
      if (!disk) return notFound('STORAGE_NOT_FOUND');
      if (method === 'GET') return this.ok(200, { storage: { uuid: disk.uuid, title: disk.title, size: disk.size, ...(disk.untyped ? {} : { type: 'normal' }), encrypted: disk.encrypted ? 'yes' : 'no', labels: disk.labels, servers: { server: disk.server ? [disk.server] : [] }, backups: { backup: disk.backups ?? [] } } });
      if (method === 'DELETE') {
        if (disk.server) return this.error(409, 'STORAGE_ATTACHED', 'The storage is attached.', token);
        this.disks.splice(this.disks.indexOf(disk), 1);
        return this.ok(204);
      }
    }

    if (root === 'object-storage-2') {
      if (method === 'GET' && id === 'regions') return this.ok(200, [{ name: 'europe-1', primary_zone: 'zone-1', zones: [{ name: 'zone-1' }, { name: 'zone-2' }] }]);
      if (method === 'POST' && !id) {
        const made: Service = { uuid: this.uuid('12'), name: String(body!.name), region: String(body!.region), labels: (body!.labels as Label[]) ?? [], buckets: [], users: [], policies: [] };
        this.services.push(made);
        return this.ok(201, this.serviceView(made));
      }
      if (method === 'GET' && !id) return this.ok(200, this.page(this.services, q).map((s) => this.serviceView(s)));
      const service = this.services.find((s) => s.uuid === id);
      if (!service) return notFound('SERVICE_NOT_FOUND');
      if (method === 'GET' && !sub) return this.ok(200, this.serviceView(service));
      if (method === 'DELETE' && !sub) {
        // Assumed: a bucket marked deleted no longer holds its service (the open shapes list it).
        if (q.get('force') !== 'true' && (service.buckets.some((b) => !b.deleted) || service.users.length > 0)) return this.error(409, 'SERVICE_NOT_EMPTY', 'Not empty.', token);
        this.services.splice(this.services.indexOf(service), 1);
        return this.ok(204);
      }
      if (sub === 'buckets') {
        if (method === 'POST') {
          service.buckets.push({ name: String(body!.name), deleted: false });
          return this.ok(201, { name: body!.name, total_objects: 0, total_size_bytes: 0 });
        }
        if (method === 'GET') return this.ok(200, this.page(service.buckets, q).map((b) => ({ name: b.name, deleted: b.deleted, ...(b.objects === -1 ? {} : { total_objects: b.objects ?? 0 }), total_size_bytes: 0 })));
        if (method === 'DELETE') {
          const b = service.buckets.find((x) => x.name === subId && !x.deleted);
          if (!b) return notFound('BUCKET_NOT_FOUND');
          // Assumed, as S3 does: a bucket that holds objects is refused (the open shapes list it).
          if ((b.objects ?? 0) > 0) return this.error(409, 'BUCKET_NOT_EMPTY', 'Not empty.', token);
          b.deleted = true; // listed, marked, while it goes
          return this.ok(204);
        }
      }
      if (sub === 'policies') {
        if (method === 'POST') {
          if (service.policies.some((x) => x.name === body!.name)) return this.error(409, 'POLICY_EXISTS', 'The policy exists.', token);
          service.policies.push({ name: String(body!.name), document: String(body!.document) });
          return this.ok(201, { name: body!.name, description: body!.description, document: body!.document, attachment_count: 0, default_version_id: 'v1' });
        }
        if (method === 'GET' && !subId) return this.ok(200, this.page(service.policies, q).map((x) => ({ name: x.name, document: x.document })));
        const policy = service.policies.find((x) => x.name === subId);
        if (!policy) return notFound('POLICY_NOT_FOUND');
        if (method === 'GET') return this.ok(200, { name: policy.name, document: policy.document, attachment_count: service.users.filter((u) => u.policies.includes(policy.name)).length });
        if (method === 'DELETE') {
          // Assumed strict: a policy still attached to a user is refused (open: OPEN_SHAPES).
          if (service.users.some((u) => u.policies.includes(policy.name))) return this.error(409, 'POLICY_ATTACHED', 'The policy is attached.', token);
          service.policies.splice(service.policies.indexOf(policy), 1);
          return this.ok(204);
        }
      }
      if (sub === 'users') {
        if (method === 'POST' && !subId) {
          service.users.push({ username: String(body!.username), keys: [], policies: [] });
          return this.ok(201, { access_keys: [], arn: `urn:ecs:iam::${service.uuid}:user/${body!.username}`, created_at: '2026-12-26T00:00:00Z', policies: [], username: body!.username });
        }
        if (method === 'GET' && !subId) return this.ok(200, this.page(service.users, q).map((x) => ({ username: x.username, access_keys: x.keys.map((k) => ({ access_key_id: k, status: 'Active' })), policies: x.policies.map((name) => ({ name })) })));
        const user = service.users.find((x) => x.username === subId);
        if (!user) return notFound('USER_NOT_FOUND');
        if (method === 'GET' && !leaf) return this.ok(200, { username: user.username, access_keys: user.keys.map((k) => ({ access_key_id: k, status: 'Active' })), policies: user.policies.map((name) => ({ name })) });
        if (method === 'DELETE' && !leaf) {
          service.users.splice(service.users.indexOf(user), 1);
          return this.ok(204);
        }
        if (leaf === 'policies') {
          if (method === 'POST') {
            if (!service.policies.some((x) => x.name === body!.name)) return notFound('POLICY_NOT_FOUND');
            // Assumed strict: attaching what is attached is refused (open: OPEN_SHAPES); the client takes 409 as there.
            if (user.policies.includes(String(body!.name))) return this.error(409, 'POLICY_ATTACHED', 'Already attached.', token);
            user.policies.push(String(body!.name));
            return this.ok(204);
          }
          if (method === 'DELETE') {
            if (!user.policies.includes(leafId!)) return notFound('POLICY_NOT_FOUND');
            user.policies.splice(user.policies.indexOf(leafId!), 1);
            return this.ok(204);
          }
        }
        if (leaf === 'access-keys') {
          if (method === 'POST') {
            const key = `AKIA${String(++this.seq).padStart(16, '0')}`;
            user.keys.push(key);
            const secret = `secret-${crypto.randomUUID()}`;
            this.secrets.set(key, secret);
            return this.ok(201, { access_key_id: key, created_at: '2026-12-26T00:00:00Z', last_used_at: '0001-01-01T00:00:00Z', secret_access_key: secret, status: 'Active' });
          }
          if (method === 'GET') return this.ok(200, this.page(user.keys, q).map((k) => ({ access_key_id: k, created_at: '2026-12-26T00:00:00Z', status: 'Active' })));
          if (method === 'DELETE') {
            if (!user.keys.includes(leafId!)) return notFound('ACCESS_KEY_NOT_FOUND');
            user.keys.splice(user.keys.indexOf(leafId!), 1);
            this.secrets.delete(leafId!);
            return this.ok(204);
          }
        }
      }
    }
    return this.error(400, 'REQUEST_INVALID', `No such operation: ${method} ${path}`, token);
  }

  private networkView(n: Network) {
    return { uuid: n.uuid, name: n.name, zone: n.zone, type: 'private', labels: n.labels, ip_networks: { ip_network: [] }, servers: { server: this.servers.filter((s) => s.network === n.uuid).map((s) => ({ uuid: s.uuid, title: s.title })) } };
  }

  /** The buckets a user's keys reach, read from the policies attached to it ('*' for every bucket). */
  reach(username: string): string[] {
    const out = new Set<string>();
    for (const service of this.services) {
      for (const user of service.users.filter((u) => u.username === username)) {
        for (const name of user.policies) {
          const doc = JSON.parse(decodeURIComponent(service.policies.find((x) => x.name === name)!.document)) as { Statement: { Resource: string[] }[] };
          // The buckets the Allow statements name; how far inside each one they reach is the client's read to judge.
          for (const st of doc.Statement as { Effect?: string; Resource: string[] }[]) if (st.Effect !== 'Deny') for (const r of st.Resource) out.add(r === '*' ? '*' : r.replace(/^arn:aws:s3:::/, '').split('/')[0]!);
        }
      }
    }
    return [...out].sort();
  }

  private serviceView(s: Service) {
    return {
      uuid: s.uuid, name: s.name, region: s.region, configured_status: 'started', operational_state: 'pending', labels: s.labels,
      endpoints: [{ domain_name: `${s.uuid.slice(0, 5)}.upcloudobjects.example`, type: 'public' }], networks: [{ family: 'IPv4', name: 'public', type: 'public' }], users: [],
    };
  }
}
