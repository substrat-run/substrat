import { fleetBucketPolicies, signSigV4Headers, SIGV4_EMPTY_PAYLOAD } from '@substrat-run/contracts';
import { diskName, runNamePrefix } from './plan.js';
import {
  reachName, LIST_PAGES_MAX, ProviderError, RUN_LABEL, walkPages,
  type BucketHolds, type ChildKind, type FirewallRule, type LabelledKind, type Listing, type PriceList, type ProviderClient, type Reach, type Resource, type ResourceKind, type ResourceSpec, type UdpReplySources,
} from './provider.js';

/**
 * A client for UpCloud's API (1.3), written from its public documentation (developers.upcloud.com/1.3, read
 * 2026-12-26) and, for managed object storage, whose page did not render, from the types and recorded
 * fixtures of UpCloud's public Go SDK. It has never been run against the real API: the first call there is
 * the owner's to approve, and it is what settles the shapes `test/upcloud-wire.ts` lists as open. Nothing
 * wires it in yet (`noProviderClient` still answers 501).
 *
 * What it promises, per `providerClientContractSuite`:
 * - every list walks `limit`/`offset` pages to an empty one (a page shorter than asked does not end it, in
 *   case the API caps a page silently), at most `LIST_PAGES_MAX` pages, and filters by the run's label
 *   itself as well as asking the API to;
 * - a create, a change or a removal is sent once (the run retries, by reading what exists); a GET answered
 *   429 or 503 is asked again at most `GET_RETRIES_MAX` times;
 * - a failure is a `ProviderError` with a code only (`unauthorized` for 401, `rate-limited` for 429,
 *   `http-<status>` otherwise, `timeout`, `transport`, `bad-answer`): the provider's body is never read
 *   into an error, so its words, which can repeat the token, go nowhere;
 * - a server's one-time password, an access key's secret after its create, and `user_data` are never in
 *   an answer, and the log gets the method, the path and the status, never a header or a body.
 */

/** The `fetch` this client needs: a status and a body as text. `globalFetch` from the kernel satisfies it. */
export type UpcloudFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ readonly status: number; text(): Promise<string> }>;

export interface UpcloudOptions {
  readonly token: string;
  /** The token's id (`/account/tokens/{id}`): with it the client deletes the token; without, it can only say the token expires. */
  readonly tokenId?: string;
  readonly fetch: UpcloudFetch;
  /** The OS template a server's disk is cloned from, by its title among the PUBLIC templates in `/storage/template`. */
  readonly templateTitle: string;
  /** The template's id, configured: used as it is, and the title is not looked up. */
  readonly templateUuid?: string;
  /**
   * The private network's IPv4 range, as CIDR: what a network is made with and what the firewall admits.
   * Default `UPCLOUD_PRIVATE_CIDR_DEFAULT`; the plan refuses one outside the private ranges or over the utility network.
   */
  readonly privateCidr?: string;
  /**
   * The resolvers and NTP servers a node uses, as IPv4 addresses. UpCloud's firewall is stateless and lets in
   * replies to a server's own TCP connections only, so these are the only UDP replies a node firewall admits.
   */
  readonly udpReplySources?: UdpReplySources;
  readonly log?: (line: string) => void;
  readonly baseUrl?: string;
  /** Each request is aborted after this long; the guard's limit is the one the run judges by. */
  readonly requestTimeoutMs?: number;
  /** How often, and how long, a stop is polled for the server's `stopped` state. */
  readonly stopPollMs?: number;
  readonly stopWaitMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The first wait before a GET is asked again after a 429 or 503 (default `GET_RETRY_MS`); each later wait doubles it. */
  readonly getRetryMs?: number;
  /** The clock an S3 request is signed with, in milliseconds (default `Date.now`). */
  readonly now?: () => number;
  /** Items a page asks for; the documented maximum is 100. */
  readonly pageLimit?: number;
}

export const UPCLOUD_API = 'https://api.upcloud.com/1.3';
/** The run's private network when none is configured: inside 172.16.0.0/12, away from the utility network. */
export const UPCLOUD_PRIVATE_CIDR_DEFAULT = '172.16.0.0/22';
/**
 * The utility network every server has an address on: a private network must not overlap it. Its range is not
 * documented (upcloud.com/docs/products/networking/utility-network/ says only that it is "an automatically
 * configured account-wide secure connection between all Cloud Servers under one user account"), so all of
 * 10.0.0.0/8 is held for it until the first owner-approved check reads a server's utility address.
 */
export const UPCLOUD_UTILITY_RANGES: readonly string[] = ['10.0.0.0/8'];
/** Not documented; the cautious figure until the first real call says otherwise (see the wire's open shapes). */
export const UPCLOUD_USER_DATA_MAX_BYTES = 16_384;
/** A month in hours as the price list's items are summed here: 30 days, above the 672 h a server is billed at most, so a month reads high, never low. */
export const UPCLOUD_HOURS_PER_MONTH = 720;
/** Passes over one offset-paged list before it is answered not complete: two in a row must agree. */
export const OFFSET_PASSES_MAX = 4;
/**
 * A GET answered 429 (too many requests) or 503 (unavailable) is asked again at most this many times, after
 * `GET_RETRY_MS`, then twice and four times that: 3.5 s in all, inside the guard's list limit. A create, a
 * change or a removal is never sent twice by the client: the run decides that, by reading what exists.
 */
export const GET_RETRIES_MAX = 3;
export const GET_RETRY_MS = 500;

type Json = Record<string, unknown>;
type Label = { key: string; value: string };

const flat = (labels: Readonly<Record<string, string>> = {}): Label[] => Object.entries(labels).map(([key, value]) => ({ key, value }));
const labelsOf = (raw: unknown): Record<string, string> => {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { label?: unknown } | undefined)?.label) ? (raw as { label: unknown[] }).label : [];
  const out: Record<string, string> = {};
  for (const l of list as Label[]) if (l && typeof l.key === 'string') out[l.key] = typeof l.value === 'string' ? l.value : '';
  return out;
};
/**
 * A listed item's labels: a list that answers an item without them is not read as "not the run's", which
 * would hide what the run made. It throws.
 */
const listedLabels = (raw: unknown): Record<string, string> => {
  if (!Array.isArray(raw) && !Array.isArray((raw as { label?: unknown } | undefined)?.label)) throw new ProviderError('bad-answer');
  return labelsOf(raw);
};
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** A field a listed item cannot be without (its id, its name): absent, the listing is partial and throws. */
const must = (v: unknown): string => {
  const s = str(v);
  if (!s) throw new ProviderError('bad-answer');
  return s;
};
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) ? Number(v) : undefined);

/** `a/b/c` ids address what UpCloud names by its parent and its own name: a bucket, a user, an access key. */
const join = (...parts: string[]) => parts.map(encodeURIComponent).join('/');
const split = (id: string, n: number): string[] => {
  const parts = id.split('/').map(decodeURIComponent);
  if (parts.length !== n || parts.some((p) => p === '')) throw new ProviderError('bad-id');
  return parts;
};

/** A decimal's text moved two places left (cents to the unit), digit by digit: no float arithmetic. */
export function centsToUnits(text: string): string | undefined {
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined;
  const [whole, frac = ''] = text.split('.') as [string, string?];
  const digits = (whole + frac).padStart(frac.length + 3, '0');
  const point = digits.length - frac.length - 2;
  const int = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const dec = digits.slice(point).replace(/0+$/, '');
  return dec ? `${int}.${dec}` : int;
}

/** The first IPv4 address of a CIDR range and the last, as UpCloud's firewall takes a range. */
export function cidrRange(cidr: string): { start: string; end: string } {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr);
  if (!m) throw new ProviderError('bad-cidr');
  const octets = m.slice(1, 5).map(Number);
  const bits = Number(m[5]);
  if (octets.some((o) => o > 255) || bits > 32) throw new ProviderError('bad-cidr');
  const address = octets.reduce((a, o) => a * 256 + o, 0);
  const size = 2 ** (32 - bits);
  const start = address - (address % size);
  const ip = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
  return { start: ip(start), end: ip(start + size - 1) };
}

/** The policy a user's keys reach the bucket through: one per user, named by it. */
export const policyName = (user: string) => `${user}-bucket`;

/**
 * A user's policy, inside `<prefix>/v1/` of one bucket, nothing on any other bucket and nothing on the service:
 * contracts' `fleetBucketPolicies`, the documents the local proof runs its nodes and its deploy under.
 * upcloud.com/docs/products/managed-object-storage/users-and-access-control/: "Custom policies are JSON
 * documents in the AWS IAM policy format", files are "`arn:aws:s3:::<bucket-name>/*`, or a narrower pattern",
 * "Statements can have a `Condition`, for example `s3:prefix` to limit listing to one folder", and "A `Deny`
 * always wins over an `Allow`". No example policy is on the page, so OPEN_SHAPES names what the first
 * owner-approved check proves by refused writes before any node is given a key.
 */
export function bucketPolicy(reach: Reach) {
  const policies = fleetBucketPolicies(reach.bucket, reach.prefix);
  return reach.access === 'deploy' ? policies.deploy : reach.access === 'inspect' ? policies.inspect : policies.node;
}

/** The reach a policy document is exactly, rebuilt and compared byte for byte; undefined for any other document. */
export function reachOfPolicy(doc: unknown): Reach | undefined {
  const statements = (doc as { Statement?: { Resource?: unknown }[] } | undefined)?.Statement;
  if (!Array.isArray(statements)) return undefined;
  const resources = statements.flatMap((st) => (Array.isArray(st.Resource) ? st.Resource : [st.Resource])).map(String);
  const bucket = resources[0]?.replace(/^arn:aws:s3:::/, '').split('/')[0];
  if (!bucket) return undefined;
  const prefixes = resources.map((r) => /^arn:aws:s3:::[^/]+\/(.+)\/\*$/.exec(r)?.[1]).filter((p): p is string => !!p).flatMap((p) => [p, p.replace(/\/v1\/deploy$/, '')]);
  for (const prefix of new Set(prefixes)) {
    for (const access of ['nodes', 'deploy'] as const) {
      if (JSON.stringify(bucketPolicy({ bucket, prefix, access })) === JSON.stringify(doc)) return { bucket, prefix, access };
    }
  }
  // The inspect document names the bucket alone, no prefix: it reads back with the prefix left empty.
  if (JSON.stringify(bucketPolicy({ bucket, prefix: '', access: 'inspect' })) === JSON.stringify(doc)) return { bucket, prefix: '', access: 'inspect' };
  return undefined;
}

/** A removal whose target is already gone (a 404 on its own delete) is done: a retried removal finishes. */
const gone = async (remove: () => Promise<unknown>): Promise<void> => {
  try {
    await remove();
  } catch (error) {
    if (!(error instanceof ProviderError && error.code === 'http-404')) throw error;
  }
};

export function upcloudClient(options: UpcloudOptions): ProviderClient {
  const privateCidr = options.privateCidr ?? UPCLOUD_PRIVATE_CIDR_DEFAULT;
  const base = options.baseUrl ?? UPCLOUD_API;
  const limit = options.pageLimit ?? 100;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = options.requestTimeoutMs ?? 60_000;
  let template: string | undefined;

  const retryMs = options.getRetryMs ?? GET_RETRY_MS;
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(method, path, body);
      } catch (error) {
        const busy = error instanceof ProviderError && (error.code === 'rate-limited' || error.code === 'http-503');
        if (method !== 'GET' || !busy || attempt >= GET_RETRIES_MAX) throw error;
        await sleep(retryMs * 2 ** attempt);
      }
    }
  };
  const once = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    let answer: { status: number; text(): Promise<string> };
    try {
      answer = await options.fetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${options.token}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      options.log?.(`${method} ${path.split('?')[0]} failed`);
      throw new ProviderError(error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'transport');
    }
    options.log?.(`${method} ${path.split('?')[0]} ${answer.status}`);
    if (answer.status === 401) throw new ProviderError('unauthorized');
    if (answer.status === 429) throw new ProviderError('rate-limited');
    if (answer.status >= 400) throw new ProviderError(`http-${answer.status}`);
    const text = await answer.text().catch(() => {
      throw new ProviderError('transport');
    });
    if (text === '') return { status: answer.status, json: undefined };
    try {
      return { status: answer.status, json: JSON.parse(text) as unknown };
    } catch {
      throw new ProviderError('bad-answer');
    }
  };

  /** One pass over a list, by offset to an empty page; `at` finds the items in a page's body. */
  const pass = (path: string, at: (json: unknown) => unknown): Promise<Listing> =>
    walkPages(async (mark) => {
      const offset = Number(mark ?? 0);
      const { json } = await call('GET', `${path}${path.includes('?') ? '&' : '?'}limit=${limit}&offset=${offset}`);
      const items = at(json);
      if (!Array.isArray(items)) throw new ProviderError('bad-answer');
      return { items: items as Resource[], ...(items.length > 0 ? { next: String(offset + items.length) } : {}) };
    }, LIST_PAGES_MAX);

  /**
   * A list read whole. Offsets shift when something is removed between two pages, and a pass can then skip
   * an item and still reach the empty page: so a list is walked again until two passes in a row name the
   * same items. Passes that never agree (`OFFSET_PASSES_MAX`) answer not complete, which the guard refuses.
   */
  const walk = async (path: string, at: (json: unknown) => unknown): Promise<Listing> => {
    const keyOf = (items: readonly Resource[]) => JSON.stringify((items as unknown as Json[]).map((i) => str(i.uuid) || str(i.name) || str(i.username) || str(i.access_key_id)).sort());
    let last = await pass(path, at);
    for (let n = 1; n < OFFSET_PASSES_MAX; n++) {
      if (!last.complete) return last;
      const next = await pass(path, at);
      if (next.complete && keyOf(next.items) === keyOf(last.items)) return next;
      last = next;
    }
    return { items: last.items, complete: false };
  };

  const raw = (json: unknown, ...path: string[]): unknown => path.reduce<unknown>((v, k) => (v as Json | undefined)?.[k], json);
  const labelQuery = (runId: string) => `label=${encodeURIComponent(`${RUN_LABEL}=${runId}`)}`;

  // Each item of a list, read whole or not at all: an item without its id, its name or its labels throws.
  // A create's answer passes the labels it asked for, since that answer may carry none (`labels` given).
  const server = (s: Json, labels = listedLabels(s.labels)): Resource => ({
    kind: 'server', id: must(s.uuid), name: must(str(s.hostname) || str(s.title)), labels,
    ...(str(s.plan) ? { plan: str(s.plan) } : {}),
  });
  const network = (n: Json, labels = listedLabels(n.labels)): Resource => ({ kind: 'network', id: must(n.uuid), name: must(n.name), labels });
  const storageService = (o: Json, labels = listedLabels(o.labels)): Resource => {
    const endpoints = Array.isArray(o.endpoints) ? (o.endpoints as Json[]) : [];
    const domain = str(endpoints.find((e) => e.type === 'public')?.domain_name);
    const region = str(o.region);
    return { kind: 'storage', id: must(o.uuid), name: must(o.name), labels, ...(domain ? { endpoint: `https://${domain}` } : {}), ...(region ? { region } : {}) };
  };
  const disk = async (d: Json, labels = listedLabels(d.labels)): Promise<Resource> => {
    const id = must(d.uuid);
    const { json } = await call('GET', `/storage/${encodeURIComponent(id)}`);
    // Not knowing whether a disk is attached is not "detached": an answer without the list throws.
    const attached = raw(json, 'storage', 'servers', 'server');
    if (!Array.isArray(attached)) throw new ProviderError('bad-answer');
    const parent = attached.length > 0 ? must(attached[0]) : '';
    const size = num(d.size);
    return { kind: 'disk', id, name: must(d.title), labels, ...(parent ? { parent } : {}), ...(size === undefined ? {} : { sizeGb: size }) };
  };

  // One kind's list, kept by `keep`. `query` is the label filter, or '' for the unfiltered walk that finds look-alikes.
  // `absentIsNone`: an item listed without a labels field reads as carrying none (a malformed field still throws).
  // Only the look-alike walk sets it: it judges by name, and one foreign item without the field must not fail it.
  const listKind = async (kind: LabelledKind, query: string, keep: (labels: Record<string, string>, name: string) => boolean, absentIsNone = false): Promise<Listing> => {
    const q = query ? `?${query}` : '';
    const lab = (l: unknown) => (absentIsNone && l === undefined ? {} : listedLabels(l));
    const kept = (r: Resource) => keep(r.labels, r.name);
    if (kind === 'server') {
      const l = await walk(`/server${q}`, (j) => raw(j, 'servers', 'server'));
      return { items: (l.items as unknown as Json[]).map((x) => server(x, lab(x.labels))).filter(kept), complete: l.complete };
    }
    if (kind === 'network') {
      const l = await walk(`/network${q}`, (j) => raw(j, 'networks', 'network'));
      return { items: (l.items as unknown as Json[]).filter((n) => n.type === undefined || n.type === 'private').map((x) => network(x, lab(x.labels))).filter(kept), complete: l.complete };
    }
    if (kind === 'disk') {
      // The account's own storages only: `/storage` lists every public template too, which an unfiltered walk would page through.
      const l = await walk(`/storage/private${q}`, (j) => raw(j, 'storages', 'storage'));
      // A public template (should one be listed) is skipped by its own field before its labels are read strictly.
      const listed = (l.items as unknown as Json[]).filter((d) => d.access !== 'public' && (d.type === undefined || d.type === 'normal') && keep(lab(d.labels), must(d.title)));
      const items: Resource[] = [];
      for (const d of listed) items.push(await disk(d, lab(d.labels)));
      return { items, complete: l.complete };
    }
    const l = await walk('/object-storage-2', (j) => j);
    return { items: (l.items as unknown as Json[]).map((x) => storageService(x, lab(x.labels))).filter(kept), complete: l.complete };
  };
  const labelled = (kind: LabelledKind, runId: string): Promise<Listing> => listKind(kind, labelQuery(runId), (labels) => labels[RUN_LABEL] === runId);
  // Named as the run names its resources, without its label: walked unfiltered, since a label filter would hide exactly these.
  const lookAlikes = (kind: LabelledKind, runId: string): Promise<Listing> =>
    listKind(kind, '', (labels, name) => labels[RUN_LABEL] !== runId && name.startsWith(runNamePrefix(runId)), true);

  const children = async (kind: ChildKind, parent: string): Promise<Listing> => {
    if (kind === 'disk') {
      const { json } = await call('GET', `/server/${encodeURIComponent(parent)}`);
      const devices = raw(json, 'server', 'storage_devices', 'storage_device');
      if (!Array.isArray(devices)) throw new ProviderError('bad-answer');
      const items = (devices as Json[]).filter((d) => d.type === undefined || d.type === 'disk').map((d): Resource => {
        const size = num(d.storage_size);
        // The id is required; the title and labels are read loosely on purpose: a device answered without them
        // is never taken for the run's (the run notes a server's disks by id), so absence fails narrow.
        return { kind: 'disk', id: must(d.storage), name: str(d.storage_title), labels: labelsOf(d.labels), parent, ...(size === undefined ? {} : { sizeGb: size }) };
      });
      return { items, complete: true };
    }
    if (kind === 'access-key') {
      const [svc, user] = split(parent, 2) as [string, string];
      const l = await walk(`/object-storage-2/${encodeURIComponent(svc)}/users/${encodeURIComponent(user)}/access-keys`, (j) => j);
      return { items: (l.items as unknown as Json[]).map((k): Resource => ({ kind: 'access-key', id: join(svc, user, must(k.access_key_id)), name: '', labels: {}, parent })), complete: l.complete };
    }
    if (kind === 'user') {
      const l = await walk(`/object-storage-2/${encodeURIComponent(parent)}/users`, (j) => j);
      return { items: (l.items as unknown as Json[]).map((u): Resource => ({ kind: 'user', id: join(parent, must(u.username)), name: must(u.username), labels: {}, parent })), complete: l.complete };
    }
    const l = await walk(`/object-storage-2/${encodeURIComponent(parent)}/buckets`, (j) => j);
    // A bucket being deleted is still listed, marked: it is gone for the run.
    const items = (l.items as unknown as Json[]).filter((b) => b.deleted !== true).map((b): Resource => ({ kind: 'bucket', id: join(parent, must(b.name)), name: must(b.name), labels: {}, parent }));
    return { items, complete: l.complete };
  };

  const templateId = async (): Promise<string> => {
    if (template) return template;
    if (options.templateUuid) return (template = options.templateUuid);
    const { json } = await call('GET', '/storage/template');
    const list = raw(json, 'storages', 'storage');
    const found = Array.isArray(list) ? (list as Json[]).find((t) => t.title === options.templateTitle && t.access === 'public') : undefined;
    if (!found || !str(found.uuid)) throw new ProviderError('no-template');
    template = str(found.uuid);
    return template;
  };

  const regionOf = async (zone: string): Promise<string> => {
    const { json } = await call('GET', '/object-storage-2/regions');
    const region = Array.isArray(json) ? (json as Json[]).find((r) => Array.isArray(r.zones) && (r.zones as Json[]).some((z) => z.name === zone)) : undefined;
    if (!region) throw new ProviderError('no-storage-region');
    return str(region.name);
  };

  const create = async (spec: ResourceSpec): Promise<Resource & { readonly secret?: string }> => {
    const zone = str(spec.config.zone);
    switch (spec.kind) {
      case 'network': {
        const { json } = await call('POST', '/network', {
          network: {
            name: spec.name, zone, labels: flat(spec.labels),
            ip_networks: { ip_network: [{ address: privateCidr, family: 'IPv4', dhcp: 'yes', dhcp_default_route: 'no' }] },
          },
        });
        const made = raw(json, 'network') as Json | undefined;
        if (!made) throw new ProviderError('bad-answer');
        return network(made, { ...labelsOf(made.labels), ...(spec.labels ?? {}) });
      }
      case 'server': {
        if (!spec.parent) throw new ProviderError('no-network');
        const body = {
          server: {
            zone, title: spec.name, hostname: spec.name, plan: str(spec.config.plan), firewall: 'on',
            labels: { label: flat(spec.labels) },
            // A clone carries the run's labels and a name from the server's: the disk is found by both once the server is gone.
            storage_devices: { storage_device: [{ action: 'clone', storage: await templateId(), title: diskName(spec.name), size: num(spec.config.diskGb), tier: 'maxiops', encrypted: 'yes', labels: flat(spec.labels) }] },
            networking: { interfaces: { interface: [
              { type: 'public', ip_addresses: { ip_address: [{ family: 'IPv4' }] } },
              // developers.upcloud.com/1.3/8-servers/#create-server: a private interface's address may be named, "a valid
              // IP address within the IP space of the network", and the one marked dhcp_provided is the one DHCP offers.
              { type: 'private', network: spec.parent, ip_addresses: { ip_address: [{ family: 'IPv4', ...(str(spec.config.privateAddress) ? { address: str(spec.config.privateAddress), dhcp_provided: 'yes' } : {}) }] } },
            ] } },
            // No password is made: nothing logs in but what the first boot sets up.
            login_user: { create_password: 'no' },
            ...(spec.userData === undefined ? {} : { metadata: 'yes', user_data: spec.userData }),
          },
        };
        const { json } = await call('POST', '/server', body);
        const made = raw(json, 'server') as Json | undefined;
        if (!made || !str(made.uuid)) throw new ProviderError('bad-answer');
        // The create's answer may lack labels (the documented example does): it carries what was asked.
        // The disk the clone made, by id: the run notes it, so an undo removes it with the server. Only a
        // device of type disk, titled as the run named it, and not the template it was cloned from.
        const devices = raw(made, 'storage_devices', 'storage_device');
        const source = await templateId();
        const disks = Array.isArray(devices)
          ? (devices as Json[]).filter((d) => d.type === 'disk' && d.storage_title === diskName(spec.name) && str(d.storage) !== '' && str(d.storage) !== source).map((d) => str(d.storage))
          : [];
        return { ...server(made, { ...labelsOf(made.labels), ...(spec.labels ?? {}) }), plan: str(made.plan) || str(spec.config.plan), disks };
      }
      case 'storage': {
        const { json } = await call('POST', '/object-storage-2', {
          name: spec.name, region: await regionOf(zone), configured_status: 'started',
          networks: [{ name: 'public', type: 'public', family: 'IPv4' }], labels: flat(spec.labels),
        });
        if (!json || typeof json !== 'object') throw new ProviderError('bad-answer');
        return storageService(json as Json, { ...labelsOf((json as Json).labels), ...(spec.labels ?? {}) });
      }
      case 'bucket': {
        if (!spec.parent) throw new ProviderError('no-parent');
        await call('POST', `/object-storage-2/${encodeURIComponent(spec.parent)}/buckets`, { name: spec.name });
        return { kind: 'bucket', id: join(spec.parent, spec.name), name: spec.name, labels: {}, parent: spec.parent };
      }
      case 'user': {
        if (!spec.parent) throw new ProviderError('no-parent');
        // A user is made for one bucket, named by the run: without it the client refuses, before any call,
        // rather than make a user whose keys a wider policy could reach every bucket with.
        const bucket = str(spec.config.bucket);
        const prefix = str(spec.config.prefix);
        if (!bucket || !prefix) throw new ProviderError('no-bucket');
        const access = spec.config.access === 'deploy' ? 'deploy' as const : spec.config.access === 'inspect' ? 'inspect' as const : 'nodes' as const;
        await call('POST', `/object-storage-2/${encodeURIComponent(spec.parent)}/users`, { username: spec.name });
        // A user without a policy reaches nothing: if a call below fails, the user is left narrow, never wide,
        // and the run's next attempt converges it with grantReach.
        await grantReach(join(spec.parent, spec.name), { bucket, prefix, access });
        return { kind: 'user', id: join(spec.parent, spec.name), name: spec.name, labels: {}, parent: spec.parent };
      }
      case 'access-key': {
        if (!spec.parent) throw new ProviderError('no-parent');
        const [svc, user] = split(spec.parent, 2) as [string, string];
        const { json } = await call('POST', `/object-storage-2/${encodeURIComponent(svc)}/users/${encodeURIComponent(user)}/access-keys`, {});
        const id = str(raw(json, 'access_key_id'));
        const secret = str(raw(json, 'secret_access_key'));
        if (!id || !secret) throw new ProviderError('bad-answer');
        return { kind: 'access-key', id: join(svc, user, id), name: '', labels: {}, parent: spec.parent, secret };
      }
    }
  };

  /** A call whose 409 means "it is there already": the caller reads what is there before trusting it. */
  const already = async (run: () => Promise<unknown>): Promise<boolean> => {
    try {
      await run();
      return false;
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'http-409') return true;
      throw error;
    }
  };

  const policyDocument = async (svc: string, name: string): Promise<unknown> => {
    const { json } = await call('GET', `/object-storage-2/${encodeURIComponent(svc)}/policies/${encodeURIComponent(name)}`);
    const document = str(raw(json, 'document'));
    if (!document) throw new ProviderError('bad-answer');
    try {
      return JSON.parse(decodeURIComponent(document)) as unknown;
    } catch {
      throw new ProviderError('bad-answer');
    }
  };

  const grantReach = async (userId: string, reach: Reach): Promise<void> => {
    const [svc, user] = split(userId, 2) as [string, string];
    const name = policyName(user);
    const wanted = bucketPolicy(reach);
    const made = await already(() => call('POST', `/object-storage-2/${encodeURIComponent(svc)}/policies`, {
      name, description: 'one bucket prefix only', document: encodeURIComponent(JSON.stringify(wanted)),
    }));
    // A policy already under the user's name is kept only if it says exactly this: never widened, never trusted unread.
    if (made && JSON.stringify(await policyDocument(svc, name)) !== JSON.stringify(wanted)) throw new ProviderError('policy-differs');
    await already(() => call('POST', `/object-storage-2/${encodeURIComponent(svc)}/users/${encodeURIComponent(user)}/policies`, { name }));
  };

  const reachOf = async (userId: string): Promise<string[]> => {
    const [svc, user] = split(userId, 2) as [string, string];
    const { json } = await call('GET', `/object-storage-2/${encodeURIComponent(svc)}/users/${encodeURIComponent(user)}`);
    const attached = raw(json, 'policies');
    if (!Array.isArray(attached)) throw new ProviderError('bad-answer');
    const out = new Set<string>();
    for (const p of attached as Json[]) {
      const doc = (await policyDocument(svc, must(p.name))) as { Statement?: { Effect?: string; Resource?: unknown }[] };
      if (!Array.isArray(doc.Statement)) throw new ProviderError('bad-answer');
      const exact = reachOfPolicy(doc);
      if (exact) {
        out.add(reachName(exact));
        continue;
      }
      for (const st of doc.Statement) {
        if (st.Effect !== 'Allow') continue;
        for (const r of Array.isArray(st.Resource) ? st.Resource : [st.Resource]) {
          const bucketOf = String(r).replace(/^arn:aws:s3:::/, '').replace(/\/\*$/, '').split('/')[0]!;
          out.add(bucketOf === '' || bucketOf.includes('*') ? '*' : bucketOf);
        }
      }
    }
    return [...out].sort();
  };

  const diskOf = async (id: string): Promise<Resource | undefined> => {
    let json: unknown;
    try {
      ({ json } = await call('GET', `/storage/${encodeURIComponent(id)}`));
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'http-404') return undefined;
      throw error;
    }
    const s = raw(json, 'storage') as Json | undefined;
    const attached = raw(json, 'storage', 'servers', 'server');
    const backups = raw(json, 'storage', 'backups', 'backup');
    if (!s || must(s.uuid) !== id || !Array.isArray(attached)) throw new ProviderError('bad-answer');
    const size = num(s.size);
    return {
      kind: 'disk', id, name: str(s.title), labels: labelsOf(s.labels), usage: s.type === 'normal' ? 'disk' : s.type === 'backup' ? 'backup' : 'other',
      ...(Array.isArray(backups) ? { backups: backups.map((b) => must(b)) } : {}),
      ...(s.encrypted === 'yes' ? { encrypted: true } : s.encrypted === 'no' ? { encrypted: false } : {}),
      ...(attached.length > 0 ? { parent: must(attached[0]) } : {}), ...(size === undefined ? {} : { sizeGb: size }),
    };
  };

  const readById = async (kind: 'server' | 'network' | 'storage', id: string): Promise<Resource | undefined> => {
    const path = { server: `/server/${encodeURIComponent(id)}`, network: `/network/${encodeURIComponent(id)}`, storage: `/object-storage-2/${encodeURIComponent(id)}` }[kind];
    let json: unknown;
    try {
      ({ json } = await call('GET', path));
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'http-404') return undefined;
      throw error;
    }
    const item = kind === 'storage' ? json : raw(json, kind);
    if (!item || typeof item !== 'object') throw new ProviderError('bad-answer');
    const found = kind === 'server' ? server(item as Json) : kind === 'network' ? network(item as Json) : storageService(item as Json);
    if (found.id !== id) throw new ProviderError('bad-answer');
    return found;
  };

  // The API reference lists "Get user details" (GET /object-storage-2/{uuid}/users/{username}); a missing
  // user, or a missing service, answers 404. It has no read of one bucket: a bucket is judged by its storage.
  const userOf = async (storageId: string, name: string): Promise<Resource | undefined> => {
    let json: unknown;
    try {
      ({ json } = await call('GET', `/object-storage-2/${encodeURIComponent(storageId)}/users/${encodeURIComponent(name)}`));
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'http-404') return undefined;
      throw error;
    }
    if (str(raw(json, 'username')) !== name) throw new ProviderError('bad-answer');
    return { kind: 'user', id: join(storageId, name), name, labels: {}, parent: storageId };
  };

  /** A bucket's objects, as its service's bucket list counts them (`total_objects`); `Infinity` when the entry does not say. */
  /**
   * One signed S3 GET on a bucket (path style, `/<bucket>?<query>`), its body as text. S3 is the storage's own
   * endpoint, not the API: it takes an access key, never the token. A refusal (403) or any other failure throws.
   */
  const s3Get = async (storage: Resource, bucket: string, query: [string, string][], key: { id: string; secret: string }): Promise<string> => {
    if (!storage.endpoint || !storage.region) throw new ProviderError('no-endpoint');
    const endpoint = new URL(storage.endpoint);
    if (endpoint.protocol !== 'https:') throw new ProviderError('no-endpoint');
    const [, , keyId] = split(key.id, 3) as [string, string, string];
    const signed = await signSigV4Headers({
      method: 'GET', host: endpoint.host, path: `/${bucket}`, query,
      credentials: { accessKeyId: keyId, secretAccessKey: key.secret }, region: storage.region, service: 's3', now: (options.now ?? Date.now)(),
    }, { payloadHash: SIGV4_EMPTY_PAYLOAD, contentSha256: true });
    let answer: { status: number; text(): Promise<string> };
    try {
      answer = await options.fetch(signed.url, { method: 'GET', headers: signed.headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      options.log?.('GET s3 bucket failed');
      throw new ProviderError(error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'transport');
    }
    options.log?.(`GET s3 bucket ${answer.status}`);
    if (answer.status === 403) throw new ProviderError('s3-refused');
    if (answer.status !== 200) throw new ProviderError(`http-${answer.status}`);
    return answer.text().catch(() => {
      throw new ProviderError('transport');
    });
  };

  /**
   * docs.aws.amazon.com/AmazonS3/latest/API: ListObjectsV2 answers `<ListBucketResult>` with a `<Contents>` per
   * key, ListMultipartUploads `<ListMultipartUploadsResult>` with an `<Upload>` per unfinished upload, and
   * GetBucketVersioning `<VersioningConfiguration>` with no `<Status>` on a bucket where versioning was never
   * turned on. Any other root, or a status not named there, is an answer not understood.
   */
  const bucketHolds = async (storage: Resource, bucket: string, key: { id: string; secret: string }): Promise<BucketHolds> => {
    const listing = await s3Get(storage, bucket, [['list-type', '2'], ['max-keys', '1']], key);
    if (!/<ListBucketResult[\s>]/.test(listing)) throw new ProviderError('bad-answer');
    const keyCount = /<KeyCount>\s*(\d+)\s*<\/KeyCount>/.exec(listing)?.[1];
    const objects = /<Contents[\s>]/.test(listing) || (keyCount !== undefined && Number(keyCount) > 0);
    const uploadsAnswer = await s3Get(storage, bucket, [['uploads', ''], ['max-uploads', '1']], key);
    if (!/<ListMultipartUploadsResult[\s>]/.test(uploadsAnswer)) throw new ProviderError('bad-answer');
    const uploads = /<Upload[\s>]/.test(uploadsAnswer);
    const versioningAnswer = await s3Get(storage, bucket, [['versioning', '']], key);
    if (!/<VersioningConfiguration[\s>/]/.test(versioningAnswer)) throw new ProviderError('bad-answer');
    const status = /<Status>\s*([^<]*?)\s*<\/Status>/.exec(versioningAnswer)?.[1];
    if (status !== undefined && status !== 'Enabled' && status !== 'Suspended') throw new ProviderError('bad-answer');
    return { objects, uploads, versioning: status === 'Enabled' ? 'enabled' : status === 'Suspended' ? 'suspended' : 'off' };
  };

  const objectCount = async (bucketId: string): Promise<number> => {
    const [svc, name] = split(bucketId, 2) as [string, string];
    const l = await walk(`/object-storage-2/${encodeURIComponent(svc)}/buckets`, (j) => j);
    if (!l.complete) throw new ProviderError('incomplete-list');
    const entry = (l.items as unknown as Json[]).find((b) => b.name === name && b.deleted !== true);
    if (!entry) throw new ProviderError('http-404');
    return typeof entry.total_objects === 'number' && Number.isInteger(entry.total_objects) && entry.total_objects >= 0 ? entry.total_objects : Number.POSITIVE_INFINITY;
  };

  const remove = async (kind: ResourceKind, id: string): Promise<void> => {
    const e = encodeURIComponent;
    switch (kind) {
      case 'server':
        await gone(() => call('DELETE', `/server/${e(id)}`)); // its disks stay, detached (storages=0, the default)
        return;
      case 'disk':
        // Its backups stay: a person may have made one to keep a node, and the run made none.
        await gone(() => call('DELETE', `/storage/${e(id)}?backups=keep`));
        return;
      case 'network':
        await gone(() => call('DELETE', `/network/${e(id)}`));
        return;
      case 'storage':
        // Never forced. Whether the provider refuses a service that still holds a bucket or a user is assumed, not
        // documented (the wire's open shapes): the undo removes those first and reads both lists again just before
        // this call. A refusal here is a failure the undo reports, never a reason to force.
        await gone(() => call('DELETE', `/object-storage-2/${e(id)}`));
        return;
      case 'bucket': {
        const [svc, name] = split(id, 2) as [string, string];
        // A bucket that holds an object is refused here, before the provider is asked; whether the provider's own
        // delete refuses one is not documented (see the wire's open shapes), so this read is not the only guard.
        if ((await objectCount(id)) > 0) throw new ProviderError('not-empty');
        await gone(() => call('DELETE', `/object-storage-2/${e(svc)}/buckets/${e(name)}`));
        return;
      }
      case 'user': {
        const [svc, user] = split(id, 2) as [string, string];
        // Whether a user's removal takes its keys is not documented: its keys go first, by their own calls.
        const keys = await children('access-key', id);
        if (!keys.complete) throw new ProviderError('incomplete-list');
        for (const k of keys.items) await remove('access-key', k.id);
        // Its policy is detached, the user removed, then the policy: either may already be gone.
        await gone(() => call('DELETE', `/object-storage-2/${e(svc)}/users/${e(user)}/policies/${e(policyName(user))}`));
        await gone(() => call('DELETE', `/object-storage-2/${e(svc)}/users/${e(user)}`));
        await gone(() => call('DELETE', `/object-storage-2/${e(svc)}/policies/${e(policyName(user))}`));
        return;
      }
      case 'access-key': {
        const [svc, user, key] = split(id, 3) as [string, string, string];
        await gone(() => call('DELETE', `/object-storage-2/${e(svc)}/users/${e(user)}/access-keys/${e(key)}`));
        return;
      }
    }
  };

  const firewallRules = (rules: readonly FirewallRule[]) => {
    const range = cidrRange(privateCidr);
    return {
      firewall_rules: {
        firewall_rule: rules.map((r, i) => {
          const last = i === rules.length - 1;
          // UpCloud's last rule is the default: a direction and an action, nothing else.
          if (last) return { direction: r.direction, action: r.action, position: String(i + 1) };
          return {
            direction: r.direction, action: r.action, position: String(i + 1),
            ...(r.protocol || r.from ? { family: 'IPv4' } : {}),
            ...(r.protocol ? { protocol: r.protocol } : {}),
            ...(r.from === 'private-network' ? { source_address_start: range.start, source_address_end: range.end } : {}),
            ...(typeof r.from === 'object' ? { source_address_start: r.from.address, source_address_end: r.from.address } : {}),
            ...(r.sourcePort === undefined ? {} : { source_port_start: String(r.sourcePort), source_port_end: String(r.sourcePort) }),
            ...(r.toPorts === undefined ? {} : { destination_port_start: String(r.toPorts.start), destination_port_end: String(r.toPorts.end) }),
          };
        }),
      },
    };
  };

  return {
    id: 'upcloud',
    userDataMaxBytes: UPCLOUD_USER_DATA_MAX_BYTES,
    // upcloud.com/docs/products/networking/firewall: "This firewall is stateless, so it doesn't track connections."
    // "Replies to the server's own outgoing TCP connections get through without a rule"; UDP and ICMP replies
    // "need their own incoming rules". The first owner-approved check confirms it.
    firewallReplies: 'tcp-only',
    ...(options.udpReplySources ? { udpReplySources: options.udpReplySources } : {}),
    privateCidr,
    reservedRanges: UPCLOUD_UTILITY_RANGES,
    async prices(zone) {
      const [{ json: priced }, { json: account }] = [await call('GET', '/price'), await call('GET', '/account')];
      const zones = raw(priced, 'prices', 'zone');
      const here = Array.isArray(zones) ? (zones as Json[]).find((z) => z.name === zone) : undefined;
      const currency = str(raw(account, 'account', 'currency'));
      if (!here || !/^[A-Z]{3}$/.test(currency)) throw new ProviderError('bad-answer');
      const items: Record<string, { per: 'hour'; amount: string }> = {};
      const add = (item: string, entry: unknown) => {
        const e = entry as Json | undefined;
        // Only a price per one unit is taken; a price per 256 MB or per million requests is nothing the plan bills.
        if (!e || num(e.amount) !== 1 || typeof e.price !== 'number') return;
        const amount = centsToUnits(String(e.price));
        if (amount !== undefined) items[item] = { per: 'hour', amount };
      };
      for (const [key, entry] of Object.entries(here)) if (key.startsWith('server_plan_')) add(`server:${key.slice('server_plan_'.length)}`, entry);
      add('ipv4', here.ipv4_address);
      add('disk-gb', here.storage_maxiops);
      return { currency, taxIncluded: false, hoursPerMonth: UPCLOUD_HOURS_PER_MONTH, items } satisfies PriceList;
    },
    labelled,
    lookAlikes,
    children,
    create,
    async interfacesOf(id) {
      const { json } = await call('GET', `/server/${encodeURIComponent(id)}`);
      const list = raw(json, 'server', 'networking', 'interfaces', 'interface');
      if (!Array.isArray(list)) throw new ProviderError('bad-answer');
      return (list as Json[]).map((i) => {
        const addresses = raw(i, 'ip_addresses', 'ip_address');
        if (!Array.isArray(addresses)) throw new ProviderError('bad-answer');
        const named = (addresses as Json[]).map((a) => str(a.address)).filter(Boolean);
        return { type: str(i.type), ...(str(i.network) ? { network: str(i.network) } : {}), families: (addresses as Json[]).map((a) => str(a.family)), ...(named.length > 0 ? { addresses: named } : {}) };
      });
    },
    async serversOn(networkId) {
      let json: unknown;
      try {
        ({ json } = await call('GET', `/network/${encodeURIComponent(networkId)}`));
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'http-404') return undefined;
        throw error;
      }
      // An answer without the list is not read as no server attached.
      const list = raw(json, 'network', 'servers', 'server');
      if (!Array.isArray(list)) throw new ProviderError('bad-answer');
      return (list as Json[]).map((s) => must(s.uuid));
    },
    async setFirewall(serverId, rules) {
      await call('PUT', `/server/${encodeURIComponent(serverId)}/firewall_rule`, firewallRules(rules));
    },
    async firewallReads(serverId, rules) {
      // The read lists every documented field, the unused ones empty: compared on the fields the set sends.
      const { json } = await call('GET', `/server/${encodeURIComponent(serverId)}/firewall_rule`);
      const read = raw(json, 'firewall_rules', 'firewall_rule');
      if (!Array.isArray(read)) throw new ProviderError('bad-answer');
      const shown = (read as Json[]).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v !== null && v !== undefined).sort(([x], [y]) => x.localeCompare(y))));
      const sent = firewallRules(rules).firewall_rules.firewall_rule.map((r) => Object.fromEntries(Object.entries(r).sort(([x], [y]) => x.localeCompare(y))));
      return JSON.stringify(shown) === JSON.stringify(sent);
    },
    async stopServer(id) {
      const path = `/server/${encodeURIComponent(id)}`;
      // The state, read; undefined once the server is gone (a 404 on its own read): nothing is left to stop.
      const stateOf = async (): Promise<unknown> => {
        try {
          return raw((await call('GET', path)).json, 'server', 'state');
        } catch (error) {
          if (error instanceof ProviderError && error.code === 'http-404') return undefined;
          throw error;
        }
      };
      const first = await stateOf();
      if (first === undefined || first === 'stopped') return;
      // Only a started server is asked to stop. The provider refuses a stop of a server not started (409), as
      // one an earlier undo stopped, or one still stopping: either way the read below waits for it.
      if (first === 'started') {
        try {
          await call('POST', `${path}/stop`, { stop_server: { stop_type: 'soft', timeout: '60' } });
        } catch (error) {
          if (!(error instanceof ProviderError && error.code === 'http-409')) throw error;
        }
      }
      const until = Date.now() + (options.stopWaitMs ?? 120_000);
      for (;;) {
        const state = await stateOf();
        if (state === undefined || state === 'stopped') return;
        if (Date.now() >= until) throw new ProviderError('stop-timeout');
        await sleep(options.stopPollMs ?? 5_000);
      }
    },
    remove,
    objectCount,
    bucketHolds,
    reachOf,
    grantReach,
    diskOf,
    readById,
    userOf,
    async account() {
      const { json } = await call('GET', '/account');
      const username = str(raw(json, 'account', 'username'));
      if (!username) throw new ProviderError('bad-answer');
      return username;
    },
    async revokeToken() {
      if (!options.tokenId) return 'expires';
      await call('DELETE', `/account/tokens/${encodeURIComponent(options.tokenId)}`);
      return 'revoked';
    },
  };
}
