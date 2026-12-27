import { describe, expect, it } from 'vitest';
import { diskName } from '../src/region-provision/plan.js';
import {
  reachName,
  guardedProvider, LIST_PAGES_MAX, ProviderError, RUN_LABEL,
  type Listing, type Page, type PriceList, type ProviderClient, type Resource, type ResourceKind, type ResourceSpec,
} from '../src/region-provision/provider.js';

/** A provider's list as pages by the mark that asks for each: '' is the first page, 'fails' a page the provider fails. */
export type ScriptedPages = Readonly<Record<string, Page | 'fails'>>;

export interface ClientUnderTest {
  /**
   * How the provider pages a list: by a mark each page names for the next (`marks`), or by an offset the
   * client counts itself, a list ending at an empty page (`offsets`). The adapter serves scripted pages in
   * that style: for `offsets`, page n answers the offset where page n-1 ended, and the last page is followed
   * by an empty one. An empty page with a mark cannot be served by offsets, and a mark seen before has no
   * offset form (the guard refuses the repeated ids that follow), so those two cases are the marks style's only.
   */
  readonly paging?: 'marks' | 'offsets';
  /**
   * One list of the client under test, made against a provider that serves `pages` in the provider's own
   * wire format: the adapter renders each page as the provider would, marks included, and fails a 'fails'
   * page the way the provider fails one.
   */
  list(pages: ScriptedPages): Promise<Listing>;
}

const item = (id: string): Resource => ({ kind: 'server', id, name: id, labels: {} });

/**
 * What every provider client's lists do: end only at a page with no mark, go on past an empty page that has
 * one, throw on a mark seen before and on a page that fails, and answer what they read, not complete, past
 * `LIST_PAGES_MAX` pages. The guard can see none of this: a client that stops early and says complete reads
 * to the run as an absence.
 */
export function pagingContractSuite(name: string, client: ClientUnderTest): void {
  const marks = (client.paging ?? 'marks') === 'marks';
  describe(`${name}: the paging contract`, () => {
    it('walks every page, to the one with no mark', async () => {
      const pages = { '': { items: [item('a')], next: 'p2' }, p2: { items: [item('b')], next: 'p3' }, p3: { items: [item('c')] } };
      expect(await client.list(pages)).toEqual({ items: [item('a'), item('b'), item('c')], complete: true });
    });

    it.runIf(marks)('walks on past an empty page that carries a mark', async () => {
      const pages = { '': { items: [], next: 'p2' }, p2: { items: [item('a')] } };
      expect(await client.list(pages)).toEqual({ items: [item('a')], complete: true });
    });

    it('throws on a mark seen before, and on a page that fails', async () => {
      if (marks) await expect(client.list({ '': { items: [item('a')], next: 'p2' }, p2: { items: [item('b')], next: 'p2' } })).rejects.toThrow();
      await expect(client.list({ '': { items: [item('a')], next: 'p2' }, p2: 'fails' })).rejects.toThrow();
    });

    it(`answers what it read, not complete, past ${LIST_PAGES_MAX} pages`, async () => {
      const pages: Record<string, Page> = {};
      for (let n = 0; n <= LIST_PAGES_MAX; n++) pages[n === 0 ? '' : `p${n}`] = { items: [item(`i${n}`)], next: `p${n + 1}` };
      const listed = await client.list(pages);
      expect(listed.complete).toBe(false);
      expect(listed.items).toHaveLength(LIST_PAGES_MAX);
    });
  });
}

/** What the provider does to one call, on the wire. */
export type WireFault =
  /** Refused before anything happens: HTTP 429. */
  | 'rate-limited'
  /** Refused before anything happens: HTTP 503. */
  | 'server-error'
  /** A create that is made, and whose answer is a 5xx or a dropped connection. */
  | 'lost-answer'
  /** A create that is made, and whose answer never comes. */
  | 'hang-after-made';

/** `policy`: what makes a user reach its bucket (a policy made, attached), apart from the user's own create. */
export type WireOperation = 'create' | 'list' | 'remove' | 'stop' | 'firewall' | 'prices' | 'revoke' | 'policy';

/**
 * A provider account the suite controls, with the client under test made against it. A real client's double
 * serves the provider's recorded wire format; the in-memory fake is its own double. Every read here is made
 * on the provider's side, never through the client.
 */
export interface ProviderDouble {
  /** The client under test, made with `token`, writing its log lines where `logged` reads them. */
  client(token: string): ProviderClient;
  /** The next call of `operation` meets `fault`, once (a create: the next create of any name). */
  fault(operation: WireOperation, fault: WireFault): void;
  /** Lists are served in pages of `size` items from now on. */
  pageSize(size: number): void;
  /** The provider stops accepting `token` from now on, as it does an expired one (HTTP 401). */
  expire(token: string): void;
  /** What the provider answers when asked to revoke a token. */
  revokeAnswers(answer: 'revoked' | 'expires' | 'fails'): void;
  /** Each `user_data` the provider received for the server named `name`, in order. */
  userDataOf(name: string): readonly string[];
  /** The buckets the keys of the user named `user` reach, as the provider would enforce it: '*' for every bucket. */
  reach(user: string): readonly string[];
  /** The bucket named `bucket` holds `count` objects, as a node writing to it would leave it ('unknown': the provider gives no count). */
  putObjects(bucket: string, count: number | 'unknown'): void;
  /** What the bucket named `bucket` holds beyond its count, as its own S3 listing shows it, from now on: an object the count misses, an unfinished upload, versioning turned on. */
  bucketListing(bucket: string, state: { objects?: boolean; uploads?: boolean; versioning?: 'enabled' | 'suspended' }): void;
  /** How many resources of `kind` named `name` the account holds, whether any list shows them yet or not. */
  held(kind: ResourceKind, name: string): number;
  /** The zone the suite creates in, and a server plan the provider sells there. */
  readonly zone: string;
  readonly serverPlan: string;
  /** The prices for `zone` as the client must answer them: the provider's own statement, converted to `PriceList`'s units. */
  expectedPrices(zone: string): PriceList;
  /** Every line the client wrote to its log. */
  logged(): readonly string[];
  /** The provider repeats the token wherever it can: in error bodies and in what it lists. A double that cannot do this says so with false. */
  echoToken(): boolean;
}

const SAFE_CODE = /^[a-z0-9-]{1,40}$/;
const RUN = 'run-contract';
const OTHER_RUN = 'run-contract-other';
const TOKEN = 'contract-token-5f1c9a2e7d';
const name = (step: string, run = RUN) => `sr-${run}-${step}`;
const labels = (run = RUN) => ({ [RUN_LABEL]: run });

/** How the error a client throws must look: a `ProviderError` with a short code, and nothing else of the provider's. */
async function failure(call: Promise<unknown>): Promise<ProviderError> {
  const error = await call.then(() => undefined, (e: unknown) => e);
  expect(error, 'the call should have failed').toBeInstanceOf(ProviderError);
  expect((error as ProviderError).code).toMatch(SAFE_CODE);
  return error as ProviderError;
}

/** Each form a token can be sent in: as is, either case, and base64 at every byte alignment (a Basic credential). */
function tokenForms(token: string): string[] {
  const forms = [token, token.toUpperCase(), token.toLowerCase()];
  for (let pad = 0; pad < 3; pad++) {
    const encoded = btoa('x'.repeat(pad) + token);
    const bits = 8 * (pad + token.length);
    forms.push(encoded.slice(Math.ceil((8 * pad) / 6), Math.floor((bits - 6) / 6) + 1));
  }
  return forms;
}

const textOf = (value: unknown): string =>
  value instanceof Error ? `${value.name} ${value.message} ${value.stack ?? ''} ${JSON.stringify(value)} ${String((value as { cause?: unknown }).cause ?? '')}` : JSON.stringify(value) ?? '';

/**
 * What every provider client passes before it is wired in, against a double of its provider. Each case says
 * in its name what the client must answer. The run relies on these answers for one thing above all: a name a
 * complete list does not show is gone, so a client must never answer a list it did not read whole, and never
 * send a create twice.
 */
export function providerClientContractSuite(clientName: string, make: () => ProviderDouble & ClientUnderTest): void {
  const paging = make().paging;
  pagingContractSuite(clientName, { ...(paging ? { paging } : {}), list: (pages) => make().list(pages) });

  describe(`${clientName}: the provider client contract`, () => {
    let zone = '';
    const world = () => {
      const double = make();
      zone = double.zone;
      return { double, client: double.client(TOKEN) };
    };
    const network = (client: ProviderClient, run = RUN, step = 'network') =>
      client.create({ kind: 'network', name: name(step, run), labels: labels(run), config: { zone } });

    it('creates, lists by label and removes a network and a server with its disk: a create answers the id, the name and the labels; a list shows only the run\'s label, complete; a running server is refused removal; a removed server leaves its disk, detached, until the disk is removed', async () => {
      const { double, client } = world();
      const net = await client.create({ kind: 'network', name: name('network'), labels: labels(), config: { zone: double.zone } });
      expect(net).toMatchObject({ kind: 'network', name: name('network'), labels: expect.objectContaining(labels()) });
      expect(net.id).not.toBe('');
      await client.create({ kind: 'network', name: name('network', OTHER_RUN), labels: labels(OTHER_RUN), config: { zone: double.zone } });
      expect(await client.labelled('network', RUN)).toEqual({ items: [expect.objectContaining({ id: net.id, name: name('network') })], complete: true });

      const spec: ResourceSpec = { kind: 'server', name: name('server-1'), labels: labels(), parent: net.id, config: { zone: double.zone, plan: double.serverPlan, diskGb: 25 } };
      const server = await client.create(spec);
      expect(server).toMatchObject({ kind: 'server', name: spec.name, plan: double.serverPlan, labels: expect.objectContaining(labels()) });
      const disk = { kind: 'disk', name: diskName(spec.name), parent: server.id, sizeGb: 25, labels: expect.objectContaining(labels()) };
      expect((await client.labelled('server', RUN)).items).toEqual([expect.objectContaining({ id: server.id, name: spec.name })]);
      expect((await client.labelled('disk', RUN)).items).toEqual([expect.objectContaining(disk)]);
      const attached = (await client.children('disk', server.id)).items;
      expect(attached).toEqual([expect.objectContaining(disk)]);
      // The create's answer names the disks made with it: the run notes them, and its undo removes them with the server whatever their labels read.
      expect(server.disks).toEqual(attached.map((d) => d.id));

      await failure(client.remove('server', server.id));
      expect(double.held('server', spec.name)).toBe(1);
      await client.stopServer(server.id);
      await client.remove('server', server.id);
      expect(await client.labelled('server', RUN)).toEqual({ items: [], complete: true });
      const [left] = (await client.labelled('disk', RUN)).items;
      expect(left).toMatchObject({ name: diskName(spec.name) });
      expect(left!.parent).toBeUndefined();
      await client.remove('disk', left!.id);
      await client.remove('network', net.id);
      expect(await client.labelled('disk', RUN)).toEqual({ items: [], complete: true });
      expect(await client.labelled('network', RUN)).toEqual({ items: [], complete: true });
    });

    it('stops a server that is already stopped, or gone, without an error, so an undo that stopped a server and failed to remove it finishes on its next try; a removal of something already gone is done', async () => {
      const { double, client } = world();
      const net = await network(client);
      const server = await client.create({ kind: 'server', name: name('server-1'), labels: labels(), parent: net.id, config: { zone: double.zone, plan: double.serverPlan, diskGb: 25 } });
      await client.stopServer(server.id);
      await client.stopServer(server.id); // the provider refuses a second stop: the client answers it as stopped
      await client.remove('server', server.id);
      await client.stopServer(server.id); // gone: nothing to stop
      await client.remove('server', server.id); // gone: done
      expect(await client.labelled('server', RUN)).toEqual({ items: [], complete: true });
      const [disk] = (await client.labelled('disk', RUN)).items;
      await client.remove('disk', disk!.id);
      await client.remove('disk', disk!.id);
      await client.remove('network', net.id);
      await client.remove('network', net.id);
      expect(await client.labelled('network', RUN)).toEqual({ items: [], complete: true });
    });

    it('creates, lists and removes object storage, a bucket, a user and its access key: a key\'s secret is in its create\'s answer and in no list; a user reaches only the bucket its create named and is refused without one; removing a user takes its keys; nothing that holds data is removed by force (a bucket with objects, or a storage holding a bucket or user, is refused), and an object count not known is never zero; a list inside something removed throws, never an empty list', async () => {
      const { double, client } = world();
      const storage = await client.create({ kind: 'storage', name: name('storage'), labels: labels(), config: { zone: double.zone } });
      expect(storage).toMatchObject({ kind: 'storage', name: name('storage'), endpoint: expect.stringMatching(/^https:\/\//), labels: expect.objectContaining(labels()) });
      expect((await client.labelled('storage', RUN)).items).toEqual([expect.objectContaining({ id: storage.id })]);

      const bucket = await client.create({ kind: 'bucket', name: name('bucket'), parent: storage.id, config: {} });
      // A user is made for one bucket, named by the run: without it the client refuses before anything is made.
      await failure(client.create({ kind: 'user', name: name('user-wide'), parent: storage.id, config: { access: 'nodes' } }));
      expect(double.held('user', name('user-wide'))).toBe(0);
      const user = await client.create({ kind: 'user', name: name('user-nodes'), parent: storage.id, config: { access: 'nodes', bucket: name('bucket'), prefix: 'fleet' } });
      expect(double.reach(name('user-nodes'))).toEqual([name('bucket')]);
      expect(await client.children('bucket', storage.id)).toEqual({ items: [expect.objectContaining({ id: bucket.id, name: name('bucket') })], complete: true });
      expect(await client.children('user', storage.id)).toEqual({ items: [expect.objectContaining({ id: user.id, name: name('user-nodes') })], complete: true });

      const key = await client.create({ kind: 'access-key', name: '', parent: user.id, config: {} });
      expect(key.secret).toEqual(expect.any(String));
      expect(key.secret!.length).toBeGreaterThan(0);
      const keys = await client.children('access-key', user.id);
      expect(keys).toEqual({ items: [expect.objectContaining({ id: key.id })], complete: true });
      expect(JSON.stringify(keys)).not.toContain(key.secret!);
      expect(keys.items[0]).not.toHaveProperty('secret');

      await client.remove('user', user.id);
      await failure(client.children('access-key', user.id));
      expect(await client.children('user', storage.id)).toEqual({ items: [], complete: true });
      // Never forced: the storage still holds the bucket, so its removal is refused and the bucket stays.
      await failure(client.remove('storage', storage.id));
      expect(double.held('bucket', name('bucket'))).toBe(1);
      expect(await client.objectCount(bucket.id)).toBe(0);
      double.putObjects(name('bucket'), 3);
      expect(await client.objectCount(bucket.id)).toBe(3);
      expect((await failure(client.remove('bucket', bucket.id))).code).toBe('not-empty');
      expect(double.held('bucket', name('bucket'))).toBe(1);
      double.putObjects(name('bucket'), 'unknown');
      expect(await client.objectCount(bucket.id)).toBe(Number.POSITIVE_INFINITY);
      double.putObjects(name('bucket'), 0);
      await client.remove('bucket', bucket.id);
      expect(double.held('bucket', name('bucket'))).toBe(0);
      await client.remove('storage', storage.id);
      expect(await client.labelled('storage', RUN)).toEqual({ items: [], complete: true });
      await failure(client.children('bucket', storage.id));
    });

    it('reads what a bucket holds with its own listing, under a key of an inspect user only (never the deploy user\'s, never a node\'s): an object (one the count misses too), an unfinished upload and versioning each read as the provider holds them; a node user\'s key, or a wrong secret, is refused, and the secret is in no log line', async () => {
      const { double, client } = world();
      const storage = await client.create({ kind: 'storage', name: name('storage'), labels: labels(), config: { zone: double.zone } });
      expect(storage).toMatchObject({ endpoint: expect.stringMatching(/^https:\/\//), region: expect.any(String) });
      await client.create({ kind: 'bucket', name: name('bucket'), parent: storage.id, config: {} });
      const user = (key: 'nodes' | 'deploy' | 'inspect') => client.create({ kind: 'user', name: name(`user-${key}`), parent: storage.id, config: { access: key, bucket: name('bucket'), prefix: 'fleet' } });
      const [inspect, nodes, deploy] = [await user('inspect'), await user('nodes'), await user('deploy')];
      const key = await client.create({ kind: 'access-key', name: '', parent: inspect.id, config: {} });
      const deployKey = await client.create({ kind: 'access-key', name: '', parent: deploy.id, config: {} });
      const nodeKey = await client.create({ kind: 'access-key', name: '', parent: nodes.id, config: {} });
      const read = () => client.bucketHolds(storage, name('bucket'), { id: key.id, secret: key.secret! });
      expect(await read()).toEqual({ objects: false, uploads: false, versioning: 'off' });
      double.putObjects(name('bucket'), 2);
      expect(await read()).toEqual({ objects: true, uploads: false, versioning: 'off' });
      double.putObjects(name('bucket'), 0);
      double.bucketListing(name('bucket'), { objects: true });
      expect(await read()).toEqual({ objects: true, uploads: false, versioning: 'off' });
      double.bucketListing(name('bucket'), { uploads: true, versioning: 'suspended' });
      expect(await read()).toEqual({ objects: false, uploads: true, versioning: 'suspended' });
      double.bucketListing(name('bucket'), { versioning: 'enabled' });
      expect(await read()).toEqual({ objects: false, uploads: false, versioning: 'enabled' });
      await failure(client.bucketHolds(storage, name('bucket'), { id: nodeKey.id, secret: nodeKey.secret! }));
      await failure(client.bucketHolds(storage, name('bucket'), { id: deployKey.id, secret: deployKey.secret! }));
      await failure(client.bucketHolds(storage, name('bucket'), { id: key.id, secret: `${key.secret!}-not` }));
      expect(double.logged().join('\n')).not.toContain(key.secret!);
    });

    it('converges a user whose policy call failed: the create rejects, the user reaches nothing, and grantReach makes it reach its bucket only, as often as it is asked; reachOf is a read that says so', async () => {
      const { double, client } = world();
      const storage = await client.create({ kind: 'storage', name: name('storage'), labels: labels(), config: { zone: double.zone } });
      double.fault('policy', 'server-error');
      await failure(client.create({ kind: 'user', name: name('user-nodes'), parent: storage.id, config: { access: 'nodes', bucket: name('bucket'), prefix: 'fleet' } }));
      const [user] = (await client.children('user', storage.id)).items;
      expect(user).toMatchObject({ name: name('user-nodes') });
      expect(await client.reachOf(user!.id)).toEqual([]);
      const reach = { bucket: name('bucket'), prefix: 'fleet', access: 'nodes' } as const;
      for (let n = 0; n < 2; n++) {
        await client.grantReach(user!.id, reach);
        expect(await client.reachOf(user!.id)).toEqual([reachName(reach)]);
      }
      expect(double.reach(name('user-nodes'))).toEqual([name('bucket')]);
      // A user already reaching another bucket is never widened to two: the call refuses.
      await failure(client.grantReach(user!.id, { ...reach, bucket: name('bucket-other') }));
      await failure(client.grantReach(user!.id, { ...reach, access: 'deploy' }));
      expect(await client.reachOf(user!.id)).toEqual([reachName(reach)]);
    });

    it('lists a look-alike, named as the run names its own but without its label, apart from the run\'s own: never among the labelled, never hidden by the label filter', async () => {
      const { double, client } = world();
      const own = await client.create({ kind: 'network', name: name('network'), labels: labels(), config: { zone: double.zone } });
      const alike = await client.create({ kind: 'network', name: name('network-alike'), labels: {}, config: { zone: double.zone } });
      const server = await client.create({ kind: 'server', name: name('server-alike'), labels: {}, parent: alike.id, config: { zone: double.zone, plan: double.serverPlan, diskGb: 50 } });
      expect((await client.labelled('network', RUN)).items.map((r) => r.id)).toEqual([own.id]);
      expect(await client.lookAlikes('network', RUN)).toEqual({ items: [expect.objectContaining({ id: alike.id, name: name('network-alike') })], complete: true });
      expect((await client.lookAlikes('server', RUN)).items.map((r) => r.id)).toEqual([server.id]);
      expect((await client.labelled('server', RUN)).items).toEqual([]);
      // Another run's name prefix sees neither.
      expect(await client.lookAlikes('network', 'run-zzz')).toEqual({ items: [], complete: true });
    });

    it('gives the nodes user and the deploy user each its own reach in one bucket, read back apart: never one policy for both', async () => {
      const { client, double } = world();
      const storage = await client.create({ kind: 'storage', name: name('storage'), labels: labels(), config: { zone: double.zone } });
      await client.create({ kind: 'bucket', name: name('bucket'), parent: storage.id, config: {} });
      const reach = (access: 'nodes' | 'deploy') => ({ bucket: name('bucket'), prefix: 'fleet', access }) as const;
      const nodes = await client.create({ kind: 'user', name: name('user-nodes'), parent: storage.id, config: { access: 'nodes', bucket: name('bucket'), prefix: 'fleet' } });
      const deploy = await client.create({ kind: 'user', name: name('user-deploy'), parent: storage.id, config: { access: 'deploy', bucket: name('bucket'), prefix: 'fleet' } });
      expect(await client.reachOf(nodes.id)).toEqual([reachName(reach('nodes'))]);
      expect(await client.reachOf(deploy.id)).toEqual([reachName(reach('deploy'))]);
      expect(reachName(reach('nodes'))).not.toEqual(reachName(reach('deploy')));
    });

    it('rejects a create whose answer never comes once the guard\'s time limit passes, and never answers a success it did not see; what was made is listed under the run\'s label and name, where the run looks before it creates again', async () => {
      const { double, client } = world();
      double.fault('create', 'hang-after-made');
      const guarded = guardedProvider(client, TOKEN, { createTimeoutMs: 20 });
      expect(await failure(guarded.create({ kind: 'network', name: name('network'), labels: labels(), config: { zone: double.zone } }))).toMatchObject({ code: 'timeout' });
      expect(double.held('network', name('network'))).toBe(1);
      expect((await client.labelled('network', RUN)).items).toEqual([expect.objectContaining({ name: name('network') })]);
    });

    it.each([
      { fault: 'lost-answer' as const, held: 1 },
      { fault: 'server-error' as const, held: 0 },
      { fault: 'rate-limited' as const, held: 0, code: 'rate-limited' },
    ])('sends a create once, whatever the provider answers ($fault): it rejects with a code and never repeats the create itself', async ({ fault, held, code }) => {
      const { double, client } = world();
      double.fault('create', fault);
      const error = await failure(network(client));
      if (code) expect(error.code).toBe(code);
      await new Promise((r) => setTimeout(r, 30)); // a retry in the background would land here
      expect(double.held('network', name('network'))).toBe(held);
      if (held) expect((await client.labelled('network', RUN)).items).toEqual([expect.objectContaining({ name: name('network') })]);
    });

    it('walks a list of many pages to its end: every item once, complete', async () => {
      const { double, client } = world();
      for (const step of ['a', 'b', 'c', 'd', 'e']) await network(client, RUN, step);
      double.pageSize(2);
      const listed = await client.labelled('network', RUN);
      expect(listed.complete).toBe(true);
      expect(listed.items.map((r) => r.name).sort()).toEqual(['a', 'b', 'c', 'd', 'e'].map((s) => name(s)));
    });

    it.each(['rate-limited', 'server-error'] as const)('meets a %s on a read or a repeatable write with the whole answer or a rejection, never a part: a list is complete or a throw, a removal it says is done is done', async (fault) => {
      const { double, client } = world();
      const net = await network(client);
      const answered = <T>(call: Promise<T>) => call.then((value) => ({ value }), (error: unknown) => ({ error }));

      double.fault('list', fault);
      const list = await answered(client.labelled('network', RUN));
      if ('error' in list) expect(list.error).toBeInstanceOf(ProviderError);
      else expect(list.value).toEqual({ items: [expect.objectContaining({ id: net.id })], complete: true });

      double.fault('prices', fault);
      const prices = await answered(client.prices(double.zone));
      if ('error' in prices) expect(prices.error).toBeInstanceOf(ProviderError);
      else expect(prices.value).toEqual(double.expectedPrices(double.zone));

      double.fault('remove', fault);
      const removed = await answered(client.remove('network', net.id));
      if ('error' in removed) {
        expect(removed.error).toBeInstanceOf(ProviderError);
        expect((removed.error as ProviderError).code).toEqual(fault === 'rate-limited' ? 'rate-limited' : expect.stringMatching(/^http-5\d\d$/));
      } else expect(double.held('network', name('network'))).toBe(0);
    });

    it('answers every call after its token expired with `unauthorized`: a list throws rather than answering empty, and a create makes nothing', async () => {
      const { double, client } = world();
      const net = await network(client);
      double.expire(TOKEN);
      for (const call of [
        client.labelled('network', RUN), client.children('disk', net.id), client.prices(double.zone),
        network(client, RUN, 'late'), client.remove('network', net.id), client.stopServer(net.id), client.setFirewall(net.id, []),
      ]) {
        expect(await failure(call)).toMatchObject({ code: 'unauthorized' });
      }
      expect(double.held('network', name('late'))).toBe(0);
      expect(double.held('network', name('network'))).toBe(1);
    });

    it('answers a revoke as the provider did: `revoked`, and the token works no more; `expires` where the token cannot be revoked, and it still works; a failed revoke rejects, and the token still works', async () => {
      for (const answer of ['revoked', 'expires', 'fails'] as const) {
        const { double, client } = world();
        double.revokeAnswers(answer);
        if (answer === 'fails') await failure(client.revokeToken());
        else expect(await client.revokeToken()).toBe(answer);
        const after = client.labelled('network', RUN);
        if (answer === 'revoked') expect(await failure(after)).toMatchObject({ code: 'unauthorized' });
        else expect(await after).toEqual({ items: [], complete: true });
      }
    });

    // Private networking and object storage are not in the provider's price API: the plan's own table
    // (PRICES_NOT_IN_THE_API in plan.ts) prices them, so a client answers only what the API states.
    it('answers prices as PriceList states them: the currency as its ISO code, whether tax is in, the provider\'s month in hours, and each item the API prices (a server plan, ipv4, disk per GB) per hour or per month as a decimal string of at most six places', async () => {
      const { double, client } = world();
      const prices = await client.prices(double.zone);
      expect(prices).toEqual(double.expectedPrices(double.zone));
      expect(prices.currency).toMatch(/^[A-Z]{3}$/);
      expect(typeof prices.taxIncluded).toBe('boolean');
      expect(Number.isInteger(prices.hoursPerMonth) && prices.hoursPerMonth > 0).toBe(true);
      for (const item of ['ipv4', 'disk-gb', `server:${double.serverPlan}`]) {
        expect(prices.items[item], item).toEqual({ per: expect.stringMatching(/^(hour|month)$/), amount: expect.stringMatching(/^\d+(\.\d{1,6})?$/) });
      }
    });

    it('names the account its token belongs to, the same on every read', async () => {
      const { client } = world();
      const first = await client.account();
      expect(first).toMatch(/\S/);
      expect(await client.account()).toBe(first);
    });

    it('reads which servers a network holds from the network itself, a server that is not the run\'s included; a network that is gone reads as undefined', async () => {
      const { double, client } = world();
      const net = await network(client);
      const config = { zone, plan: double.serverPlan, diskGb: 25 };
      const ours = await client.create({ kind: 'server', name: name('server-1'), labels: labels(), parent: net.id, config });
      const theirs = await client.create({ kind: 'server', name: 'their-db', labels: {}, parent: net.id, config });
      expect([...(await client.serversOn(net.id))!].sort()).toEqual([ours.id, theirs.id].sort());
      expect(await client.serversOn('03ffffff-0000-4000-8000-000000000000')).toBeUndefined();
    });

    it('hands a server\'s user_data to the provider exactly once, even when the answer is lost, and keeps it out of every answer and log line; the guard refuses it on another kind or above the client\'s limit, asking nothing', async () => {
      const { double, client } = world();
      const guarded = guardedProvider(client, TOKEN);
      const net = await network(client);
      const marker = 'one-time-7c2e9b41d8a3';
      const userData = `#cloud-config\nwrite_files:\n  - path: /etc/node/join\n    content: ${marker}\n`;
      const server = (step: string, data: string) =>
        guarded.create({ kind: 'server', name: name(step), labels: labels(), parent: net.id, config: { zone, plan: double.serverPlan, diskGb: 25 }, userData: data });
      const made = await server('server-1', userData);
      expect(double.userDataOf(name('server-1'))).toEqual([userData]);
      double.fault('create', 'lost-answer');
      await failure(server('server-2', userData));
      await new Promise((r) => setTimeout(r, 30)); // a retry in the background would land here
      expect(double.userDataOf(name('server-2'))).toEqual([userData]);
      const answers = [made, await client.labelled('server', RUN), await client.labelled('disk', RUN), await client.children('disk', made.id)];
      for (const text of [...answers.map(textOf), ...double.logged()]) expect(text).not.toContain(marker);

      expect(await failure(guarded.create({ kind: 'network', name: name('net-2'), labels: labels(), config: { zone }, userData }))).toMatchObject({ code: 'user-data-not-a-server' });
      expect(await failure(server('server-3', 'x'.repeat(client.userDataMaxBytes + 1)))).toMatchObject({ code: 'user-data-too-large' });
      expect(await failure(server('server-4', 'é'.repeat(client.userDataMaxBytes / 2 + 1)))).toMatchObject({ code: 'user-data-too-large' }); // bytes, not characters
      expect(double.held('network', name('net-2')) + double.held('server', name('server-3')) + double.held('server', name('server-4'))).toBe(0);
      await server('server-5', 'x'.repeat(client.userDataMaxBytes));
      expect(double.userDataOf(name('server-5'))).toHaveLength(1);
    });

    it('keeps the token out of every error it throws, every answer and every log line, the provider repeating it or not; an error carries a short code and none of the provider\'s words', async () => {
      const { double, client } = world();
      const forms = tokenForms(TOKEN);
      const seen: unknown[] = [];
      const record = <T>(call: Promise<T>) => call.then((v) => (seen.push(v), v), (e: unknown) => (seen.push(e), undefined));
      const net = await record(network(client));
      await record(client.labelled('network', RUN));
      await record(client.prices(double.zone));
      for (const operation of ['create', 'list', 'remove', 'prices', 'revoke'] as const) double.fault(operation, 'server-error');
      double.fault('create', 'lost-answer');
      await record(network(client, RUN, 'second'));
      await record(network(client, RUN, 'third'));
      await record(client.labelled('network', RUN));
      await record(client.remove('network', net!.id));
      await record(client.prices(double.zone));
      await record(client.revokeToken());
      double.expire(TOKEN);
      await record(client.labelled('network', RUN));
      for (const value of seen) {
        if (value instanceof Error) {
          expect(value).toBeInstanceOf(ProviderError);
          expect((value as ProviderError).code).toMatch(SAFE_CODE);
        }
        const text = textOf(value);
        for (const form of forms) expect(text.includes(form), `${double.echoToken() ? 'an echoed ' : ''}token in ${text.slice(0, 80)}`).toBe(false);
      }
      for (const line of double.logged()) for (const form of forms) expect(line.includes(form)).toBe(false);
    });
  });
}
