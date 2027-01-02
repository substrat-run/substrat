import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  assetHash,
  EGRESS_GATE_BINDING,
  EGRESS_GATE_ENTRYPOINT,
  SERVED_OUTBOUND_BINDING,
  ISSUER_MAIL_BROKER_BINDING,
  ISSUER_MAIL_BROKER_ENTRYPOINT,
  PASS_PUBLIC_READS_BINDING,
  SCOPE_PROMPTS_BINDING,
  SCOPE_PROMPTS_ENTRYPOINT,
  PASS_PUBLIC_READS_ENTRYPOINT,
  SUPERVISOR_RELAY_BINDING,
  SUPERVISOR_RELAY_ENTRYPOINT,
  LAKE_SEALER_BINDING,
  LAKE_SEALER_ENTRYPOINT,
  OUTBOX_LAKE_BINDING,
  OUTBOX_LAKE_TRACE_ID_BINDING,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_DATA_VERSION,
  PLATFORM_HOST_MODULE,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_MODULE,
  type PlatformHostBuild,
} from '@substrat-run/contracts';
import { createHash } from 'node:crypto';
import { scopeWorkBindings } from '../src/deploy.js';
import { CONTENT_READ_WAIT_MS, ScriptMissingError, createWfpUploader, createWfpModulesFetcher, clip, passBoxApplicationName, restorePassBoxApplication } from '../src/wfp.js';
import { DeployUploadError, upstreamStatusOf } from '../src/deploy.js';
import { type SupervisorSignedApps, type SupervisorSignedEnvironment } from '../src/supervisor-signed-setting.js';
import type { VerticalBundle } from '../src/deploy.js';

/**
 * The WfP uploader's one job worth testing without a real account: the multipart
 * metadata it builds — specifically that platform-owned secrets are injected as
 * `secret_text` bindings (so a pushed vertical can verify inbound platform/router
 * calls) alongside the vertical's own bindings, and that empty ones are skipped.
 */
const bundle: VerticalBundle = {
  entry: 'worker.js',
  compatibilityDate: '2025-01-01',
  compatibilityFlags: ['nodejs_compat'],
  doClasses: ['ScopeDO'],
  bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
  modules: [{ name: 'worker.js', content: new Uint8Array([1, 2, 3]), contentType: 'application/javascript+module' }],
};

afterEach(() => vi.unstubAllGlobals());

async function metadataOf(
  injectSecrets: Record<string, string | undefined>,
  extra: {
    bundle?: VerticalBundle;
    scopeWorkDataset?: string;
    brokerTelemetryDataset?: string;
    brokerDeliveryLakeStream?: string;
    brokerDeliveryLakeApps?: ReadonlySet<string>;
    issuerMailBroker?: { app: string; service: string };
    supervisorRelay?: { service: string };
    lakeWriter?: { stream: string; service: string; apps: ReadonlySet<string>; traceId: boolean };
    purgeDue?: 'event';
    cadenceDue?: 'alarm';
    passRecords?: 'on';
    scopePrompts?: { service: string };
    egressGate?: { service: string };
    platformHostBuilds?: readonly PlatformHostBuild[];
    storeCallPersonApps?: ReadonlySet<string>;
    readSignalsApps?: ReadonlySet<string> | 'all';
    executorFirstDueApps?: ReadonlySet<string> | 'all';
    sweepNet?: { mode: 'compare' | 'on'; apps: ReadonlySet<string> | 'all' };
    scopeFacetMoveApps?: ReadonlySet<string> | 'all';
    facetEgressApps?: ReadonlySet<string> | 'all';
    supervisorSigned?: { apps: SupervisorSignedApps; environment: SupervisorSignedEnvironment };
    inPlace?: { priorDoClasses: string[]; priorMigrationTag: string };
  } = {},
): Promise<Record<string, unknown>> {
  let body: FormData | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init: { body?: FormData }) => {
      body = init.body;
      return new Response('{}', { status: 200 });
    }),
  );
  const upload = createWfpUploader({
    accountId: 'acct',
    namespace: 'ns',
    apiToken: 'tok',
    injectSecrets,
    ...(extra.scopeWorkDataset !== undefined ? { scopeWorkDataset: extra.scopeWorkDataset } : {}),
    ...(extra.brokerTelemetryDataset !== undefined ? { brokerTelemetryDataset: extra.brokerTelemetryDataset } : {}),
    ...(extra.brokerDeliveryLakeStream !== undefined ? { brokerDeliveryLakeStream: extra.brokerDeliveryLakeStream } : {}),
    ...(extra.brokerDeliveryLakeApps !== undefined ? { brokerDeliveryLakeApps: extra.brokerDeliveryLakeApps } : {}),
    ...(extra.issuerMailBroker ? { issuerMailBroker: extra.issuerMailBroker } : {}),
    ...(extra.supervisorRelay ? { supervisorRelay: extra.supervisorRelay } : {}),
    ...(extra.lakeWriter ? { lakeWriter: extra.lakeWriter } : {}),
    ...(extra.purgeDue !== undefined ? { purgeDue: extra.purgeDue } : {}),
    ...(extra.cadenceDue !== undefined ? { cadenceDue: extra.cadenceDue } : {}),
    ...(extra.passRecords !== undefined ? { passRecords: extra.passRecords } : {}),
    ...(extra.scopePrompts ? { scopePrompts: extra.scopePrompts } : {}),
    ...(extra.egressGate ? { egressGate: extra.egressGate } : {}),
    ...(extra.platformHostBuilds ? { platformHostBuilds: extra.platformHostBuilds } : {}),
    ...(extra.storeCallPersonApps !== undefined ? { storeCallPersonApps: extra.storeCallPersonApps } : {}),
    ...(extra.readSignalsApps !== undefined ? { readSignalsApps: extra.readSignalsApps } : {}),
    ...(extra.executorFirstDueApps !== undefined ? { executorFirstDueApps: extra.executorFirstDueApps } : {}),
    ...(extra.sweepNet !== undefined ? { sweepNet: extra.sweepNet } : {}),
    ...(extra.scopeFacetMoveApps !== undefined ? { scopeFacetMoveApps: extra.scopeFacetMoveApps } : {}),
    ...(extra.facetEgressApps !== undefined ? { facetEgressApps: extra.facetEgressApps } : {}),
    ...(extra.supervisorSigned ? { supervisorSigned: extra.supervisorSigned } : {}),
  });
  await upload('callout-01k', extra.bundle ?? bundle, extra.inPlace);
  const meta = await (body!.get('metadata') as File).text();
  return JSON.parse(meta) as Record<string, unknown>;
}

const LOGS = { enabled: true, invocation_logs: false };

describe('createWfpUploader — tracing (#858, #3358)', () => {
  it('declares no traces block for a bundle that carries no rate, so a deploy changes nothing prod emits', async () => {
    const meta = await metadataOf({});
    // `enabled: true` must survive — it is what makes builder logs queryable at all — and
    // invocation logs stay off: the runtime's record carries the platform credential's header.
    expect(meta['observability']).toEqual({ enabled: true, logs: LOGS });
  });

  it('declares traces at the rate the bundle carries, and logs unsampled beside them', async () => {
    const meta = await metadataOf({}, { bundle: { ...bundle, traceSampling: 0.25 } });
    expect(meta['observability']).toEqual({
      enabled: true,
      logs: LOGS,
      traces: { enabled: true, head_sampling_rate: 0.25 },
    });
  });
});

describe('createWfpUploader — secret injection', () => {
  it('injects platform secrets as secret_text bindings, keeping the vertical’s own', async () => {
    const meta = await metadataOf({ PLATFORM_SECRET: 'p-val', ROUTER_SECRET: 'r-val' });
    const bindings = meta['bindings'] as { type: string; name: string; text?: string }[];
    expect(bindings).toContainEqual({ type: 'secret_text', name: 'PLATFORM_SECRET', text: 'p-val' });
    expect(bindings).toContainEqual({ type: 'secret_text', name: 'ROUTER_SECRET', text: 'r-val' });
    // The vertical's own binding survives, and the compat flags carry through.
    expect(bindings).toContainEqual({ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' });
    expect(meta['compatibility_flags']).toEqual(['nodejs_compat', 'nodejs_als']);
  });

  it('skips a secret whose value is unset (a half-configured platform)', async () => {
    const meta = await metadataOf({ PLATFORM_SECRET: 'p-val', ROUTER_SECRET: undefined });
    const secrets = (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.type === 'secret_text');
    expect(secrets.map((s) => s.name)).toEqual(['PLATFORM_SECRET']);
  });

  // The consent rounds' key lives on the control plane and the dashboard only. A wiring mistake
  // refuses every upload, sending nothing — and refuses at upload, not when the uploader is made,
  // since the control plane makes one per request and must keep serving its other routes.
  it('never binds the connect-state key, by name or by value', async () => {
    const key = 'connect-state-key-of-its-own-32-chars';
    const sent = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', sent);
    const upload = (injectSecrets: Record<string, string | undefined>) =>
      createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets, withheld: [key, undefined] })(
        'callout-01k',
        bundle,
      );
    await expect(upload({ CONNECT_STATE_KEY: key })).rejects.toThrow(/no pushed script is given/);
    await expect(upload({ CONNECT_STATE_KEY: 'any-value' })).rejects.toThrow(/no pushed script is given/);
    await expect(upload({ PLATFORM_SECRET: 'p-val', SOMETHING_ELSE: key })).rejects.toThrow(/'SOMETHING_ELSE'/);
    expect(sent).not.toHaveBeenCalled();
    await upload({ PLATFORM_SECRET: 'p-val', ROUTER_SECRET: 'r-val' });
    expect(sent).toHaveBeenCalled();
  });
});

describe('createWfpUploader — version identity (#1242)', () => {
  it('only gives the selected broker-equipped issuer a service binding pinned to its registry app', async () => {
    const config = { app: 'acme/auth-server', service: 'control-plane-test' };
    const issuerBinding = async (slug: string, supplyBroker: boolean, enabled: boolean) => {
      const meta = await metadataOf({}, {
        bundle: { ...bundle, supplyBroker, bindings: [...bundle.bindings, ...scopeWorkBindings(slug, 'live')] },
        ...(enabled ? { issuerMailBroker: config } : {}),
      });
      return (meta.bindings as { name: string }[]).filter((b) => b.name === ISSUER_MAIL_BROKER_BINDING);
    };
    expect(await issuerBinding(config.app, true, true)).toEqual([{
      type: 'service',
      name: ISSUER_MAIL_BROKER_BINDING,
      service: config.service,
      entrypoint: ISSUER_MAIL_BROKER_ENTRYPOINT,
      props: { app: config.app },
    }]);
    expect(await issuerBinding(config.app, true, false)).toEqual([]);
    expect(await issuerBinding(config.app, false, true)).toEqual([]);
    expect(await issuerBinding('other/auth-server', true, true)).toEqual([]);
  });

  it('gives a broker-carrying script the relay transport, its app and declared calls in the props only the upload sets (#3491)', async () => {
    const relay = { service: 'substrat-router-test' };
    const relayBinding = async (b: Partial<VerticalBundle>, enabled = true) => {
      const meta = await metadataOf({}, {
        bundle: { ...bundle, bindings: [...bundle.bindings, ...scopeWorkBindings('acme/shop', 'live')], ...b },
        ...(enabled ? { supervisorRelay: relay } : {}),
      });
      return (meta.bindings as { name: string }[]).filter((x) => x.name === SUPERVISOR_RELAY_BINDING);
    };
    expect(await relayBinding({ supplyBroker: true, calls: ['acme/crm'] })).toEqual([{
      type: 'service',
      name: SUPERVISOR_RELAY_BINDING,
      service: relay.service,
      entrypoint: SUPERVISOR_RELAY_ENTRYPOINT,
      props: { app: 'acme/shop', calls: ['acme/crm'] },
    }]);
    // A version that declares no calls relays no request: the list is empty, never unenforced.
    expect(await relayBinding({ supplyBroker: true })).toMatchObject([{ props: { app: 'acme/shop', calls: [] } }]);
    expect(await relayBinding({ supplyBroker: true }, false)).toEqual([]);
    expect(await relayBinding({ supplyBroker: false, calls: ['acme/crm'] })).toEqual([]);
  });

  it("gives a listed app's broker-carrying script the outbox stream and the sealer, its app in the props only the upload sets (K-74)", async () => {
    const writer = { stream: 'a'.repeat(32), service: 'substrat-control-plane', apps: new Set(['acme/shop']), traceId: true };
    const names = new Set<string>([OUTBOX_LAKE_BINDING, LAKE_SEALER_BINDING, OUTBOX_LAKE_TRACE_ID_BINDING]);
    const writerBindings = async (app: string, supplyBroker: boolean, w: typeof writer | null = writer, issuer?: { app: string; service: string }) => {
      const meta = await metadataOf({}, {
        bundle: { ...bundle, bindings: [...bundle.bindings, ...scopeWorkBindings(app, 'live')], supplyBroker },
        ...(w ? { lakeWriter: w } : {}),
        ...(issuer ? { issuerMailBroker: issuer } : {}),
      });
      return (meta.bindings as { name: string }[]).filter((x) => names.has(x.name));
    };
    expect(await writerBindings('acme/shop', true)).toEqual([
      { type: 'pipelines', name: OUTBOX_LAKE_BINDING, stream: writer.stream },
      { type: 'service', name: LAKE_SEALER_BINDING, service: writer.service, entrypoint: LAKE_SEALER_ENTRYPOINT, props: { app: 'acme/shop' } },
      { type: 'plain_text', name: OUTBOX_LAKE_TRACE_ID_BINDING, text: 'on' },
    ]);
    expect(await writerBindings('acme/shop', true, { ...writer, traceId: false })).toHaveLength(2);
    for (const none of [
      writerBindings('acme/other', true),
      writerBindings('acme/shop', false),
      writerBindings('acme/shop', true, null),
      writerBindings('acme/shop', true, writer, { app: 'acme/shop', service: 'cp' }),
    ]) expect(await none).toEqual([]);
  });

  it("gives a pass-box script the egress worker's public-read budget, its app in the props only the upload sets (D-86)", async () => {
    const egress = { service: 'substrat-vertical-egress-test' };
    const readsBinding = async (supplyPasses: boolean, enabled = true) => {
      let metadata: Record<string, unknown> | undefined;
      // A pass-box upload goes on to create its container application: answered as the namespace's own.
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
          if (init?.method === 'PUT' && init.body instanceof FormData) {
            metadata = JSON.parse(await (init.body.get('metadata') as File).text()) as Record<string, unknown>;
          }
          if (url.endsWith('/bindings')) return Response.json({ result: [{ name: 'SUBSTRAT_PASSES', namespace_id: 'ns-1' }] });
          return Response.json({ result: [] });
        }),
      );
      await createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets: {}, ...(enabled ? { passPublicReads: egress } : {}) })(
        'shop-01k',
        {
          ...bundle,
          // A binding the bundle declares naming another app changes nothing: the app is the upload's own.
          bindings: [...bundle.bindings, ...scopeWorkBindings('acme/shop', 'live'), { type: 'plain_text', name: 'APP', text: 'acme/billing' }],
          supplyPasses,
        },
      );
      return (metadata!.bindings as { name: string }[]).filter((x) => x.name === PASS_PUBLIC_READS_BINDING);
    };
    expect(await readsBinding(true)).toEqual([{
      type: 'service',
      name: PASS_PUBLIC_READS_BINDING,
      service: egress.service,
      entrypoint: PASS_PUBLIC_READS_ENTRYPOINT,
      props: { app: 'acme/shop' },
    }]);
    expect(await readsBinding(true, false)).toEqual([]);
    expect(await readsBinding(false)).toEqual([]);
  });

  it('#3374: gives every script the drain door, naming the upload’s own app, only with the service named', async () => {
    const doorOf = async (options: { scopePrompts?: { service: string } }) => {
      // A binding the bundle declares naming another app changes nothing.
      const bindings = [...bundle.bindings, ...scopeWorkBindings('acme/shop', 'live'), { type: 'plain_text', name: 'APP', text: 'acme/billing' }];
      const meta = await metadataOf({}, { bundle: { ...bundle, bindings }, ...options });
      return (meta['bindings'] as { name: string }[]).filter((b) => b.name === SCOPE_PROMPTS_BINDING);
    };
    expect(await doorOf({ scopePrompts: { service: 'substrat-control-plane-test' } })).toEqual([
      { type: 'service', name: SCOPE_PROMPTS_BINDING, service: 'substrat-control-plane-test', entrypoint: SCOPE_PROMPTS_ENTRYPOINT, props: { app: 'acme/shop' } },
    ]);
    expect(await doorOf({})).toEqual([]);
  });

  it('D-91: binds the egress gate with the upload’s own app, version and hosts carrier, and only with all of them', async () => {
    const gate = { service: 'substrat-egress-gate-test' };
    const gateOf = async (options: { egressGate?: { service: string } }, outbound: string | undefined, versionId: string | null = '01V') => {
      // A binding the bundle declares naming another app changes nothing.
      const bindings = [
        ...bundle.bindings,
        ...scopeWorkBindings('acme/shop', 'live'),
        { type: 'plain_text', name: 'APP', text: 'acme/billing' },
        ...(outbound === undefined ? [] : [{ type: 'plain_text', name: SERVED_OUTBOUND_BINDING, text: outbound }]),
      ];
      const meta = await metadataOf({}, { bundle: { ...bundle, bindings, ...(versionId ? { versionId } : {}) }, ...options });
      return (meta['bindings'] as { name: string }[]).filter((b) => b.name === EGRESS_GATE_BINDING);
    };
    const bound = (hosts: string[] | null) => [
      { type: 'service', name: EGRESS_GATE_BINDING, service: gate.service, entrypoint: EGRESS_GATE_ENTRYPOINT, props: { app: 'acme/shop', version: '01V', hosts } },
    ];
    expect(await gateOf({ egressGate: gate }, '["api.example.com"]')).toEqual(bound(['api.example.com']));
    expect(await gateOf({ egressGate: gate }, 'null')).toEqual(bound(null));
    // No carrier, a carrier the uploader never writes, or no version: no gate, so a facet has no network.
    expect(await gateOf({ egressGate: gate }, undefined)).toEqual([]);
    expect(await gateOf({ egressGate: gate }, '{"hosts":[]}')).toEqual([]);
    expect(await gateOf({ egressGate: gate }, '[]', null)).toEqual([]);
    expect(await gateOf({}, '["api.example.com"]')).toEqual([]);
  });

  it('D-91: marks the gate binding isolated, with the host build’s digest, for a release on a host build this plane trusts alone', async () => {
    const gate = { service: 'substrat-egress-gate-test' };
    const text = (name: string, body: string) => ({ name, content: new TextEncoder().encode(body), contentType: 'text/plain' });
    const HOST = 'export default {}';
    const digest = createHash('sha256').update(HOST).digest('hex');
    const onHost: VerticalBundle = {
      ...bundle,
      entry: PLATFORM_HOST_MODULE,
      versionId: '01V',
      bindings: [...bundle.bindings, ...scopeWorkBindings('acme/shop', 'live'), { type: 'plain_text', name: SERVED_OUTBOUND_BINDING, text: '["api.example.com"]' }],
      modules: [
        { name: PLATFORM_HOST_MODULE, content: new TextEncoder().encode(HOST), contentType: 'application/javascript+module' },
        text(PLATFORM_HOST_DATA_MODULE, JSON.stringify({ v: PLATFORM_HOST_DATA_VERSION, app: 'acme/shop', broker: true })),
        text(PLATFORM_SCOPE_FACET_MODULE, 'export {}'),
        text(PLATFORM_ROUTES_FACET_MODULE, 'export default {}'),
        text(PLATFORM_BROKER_FACET_MODULE, 'export {}'),
      ],
    };
    const propsOf = async (b: VerticalBundle, builds: readonly PlatformHostBuild[]) => {
      const meta = await metadataOf({}, { bundle: b, egressGate: gate, platformHostBuilds: builds });
      return (meta['bindings'] as { name: string; props?: unknown }[]).find((x) => x.name === EGRESS_GATE_BINDING)?.props;
    };
    const plain = { app: 'acme/shop', version: '01V', hosts: ['api.example.com'] };
    const row = { digest, version: '0.1.0' };
    expect(await propsOf(onHost, [{ ...row, state: 'trusted' }])).toEqual({ ...plain, isolated: true, hostDigest: digest });
    // A revoked build, one this plane has no row for, and a release whose entry is the app's own: no mark.
    expect(await propsOf(onHost, [{ ...row, state: 'revoked', revoked: { on: '2026-12-24', reason: 'a hole' } }])).toEqual(plain);
    expect(await propsOf(onHost, [])).toEqual(plain);
    expect(await propsOf({ ...onHost, entry: 'worker.js', modules: [...onHost.modules, bundle.modules[0]!] }, [{ ...row, state: 'trusted' }])).toEqual(plain);
  });

  it('injects the bundle’s version id as the SUBSTRAT_VERSION_ID plain_text binding', async () => {
    const meta = await metadataOf({}, { bundle: { ...bundle, versionId: '01JVERSIONID0000000000TEST' } });
    expect(meta['bindings']).toContainEqual({
      type: 'plain_text',
      name: 'SUBSTRAT_VERSION_ID',
      text: '01JVERSIONID0000000000TEST',
    });
    // plain_text must stay OUT of keep_bindings-style inheritance: it is resent per
    // upload, which is what keeps it naming the version actually being served — so a
    // fresh upload's set simply carries it, no keep semantics involved here.
  });

  it('binds the scope-work dataset only when the platform names one (#3316)', async () => {
    const datasets = async (scopeWorkDataset?: string) =>
      ((await metadataOf({}, { scopeWorkDataset }))['bindings'] as { type: string }[]).filter((b) => b.type === 'analytics_engine');
    expect(await datasets('substrat_scope_work_test')).toEqual([
      { type: 'analytics_engine', name: 'SUBSTRAT_SCOPE_WORK', dataset: 'substrat_scope_work_test' },
    ]);
    expect(await datasets()).toEqual([]);
  });

  it("binds the broker's dataset only when the platform names one (#3628)", async () => {
    const datasets = async (brokerTelemetryDataset?: string) =>
      ((await metadataOf({}, { brokerTelemetryDataset }))['bindings'] as { type: string }[]).filter((b) => b.type === 'analytics_engine');
    expect(await datasets('substrat_broker_test')).toEqual([
      { type: 'analytics_engine', name: 'SUBSTRAT_BROKER_TELEMETRY', dataset: 'substrat_broker_test' },
    ]);
    expect(await datasets()).toEqual([]);
  });

  it("binds the broker's delivery-events stream only when the platform names one, never kept in place (#3472)", async () => {
    const stream = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const pipelines = (meta: Record<string, unknown>) => (meta['bindings'] as { type: string }[]).filter((b) => b.type === 'pipelines');
    expect(pipelines(await metadataOf({}, { brokerDeliveryLakeStream: stream }))).toEqual([
      { type: 'pipelines', name: 'SUBSTRAT_BROKER_DELIVERY_LAKE', stream },
    ]);
    expect(pipelines(await metadataOf({}))).toEqual([]);
    // An in-place serve sends the binding afresh and keeps only secrets, so a setting taken away
    // unbinds the stream at the next serve rather than the old one surviving it.
    const priorScript = { priorDoClasses: [], priorMigrationTag: 'v1' };
    const served = await metadataOf({}, { brokerDeliveryLakeStream: stream, inPlace: priorScript });
    expect(pipelines(served)).toHaveLength(1);
    expect(served['keep_bindings']).toEqual(['secret_text', 'secret_key']);
    expect(pipelines(await metadataOf({}, { inPlace: priorScript }))).toEqual([]);
  });

  it('limits the delivery stream to the exact registry app on new uploads and in-place serves (#3472)', async () => {
    const stream = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const selected = new Set(['acme/todo']);
    const priorScript = { priorDoClasses: [], priorMigrationTag: 'v1' };
    const deliveryBindings = async (slug?: string, inPlace?: typeof priorScript, apps = selected) => {
      const platformBindings = slug ? scopeWorkBindings(slug, inPlace ? 'live' : 'preview') : [];
      const meta = await metadataOf({}, {
        bundle: { ...bundle, bindings: [...bundle.bindings, ...platformBindings] },
        brokerDeliveryLakeStream: stream,
        brokerDeliveryLakeApps: apps,
        inPlace,
      });
      return (meta.bindings as { type: string }[]).filter((binding) => binding.type === 'pipelines');
    };
    const binding = { type: 'pipelines', name: 'SUBSTRAT_BROKER_DELIVERY_LAKE', stream };
    expect(await deliveryBindings('acme/todo')).toEqual([binding]);
    expect(await deliveryBindings('acme/todo', priorScript)).toEqual([binding]);
    expect(await deliveryBindings('other/todo')).toEqual([]);
    expect(await deliveryBindings()).toEqual([]);
    expect(await deliveryBindings('acme/todo', priorScript, new Set(['other/todo']))).toEqual([]);
  });

  it('binds the store-call person switch only on an app the setting names, never fleet-wide (K-67)', async () => {
    const priorScript = { priorDoClasses: [], priorMigrationTag: 'v1' };
    const switched = async (slug?: string, apps?: ReadonlySet<string>, inPlace?: typeof priorScript) => {
      const platformBindings = slug ? scopeWorkBindings(slug, inPlace ? 'live' : 'preview') : [];
      const meta = await metadataOf({}, {
        bundle: { ...bundle, bindings: [...bundle.bindings, ...platformBindings] },
        ...(apps ? { storeCallPersonApps: apps } : {}),
        inPlace,
      });
      return (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.name === 'SUBSTRAT_STORE_CALL_PERSON');
    };
    const selected = new Set(['acme/todo']);
    const on = [{ type: 'plain_text', name: 'SUBSTRAT_STORE_CALL_PERSON', text: 'on' }];
    expect(await switched('acme/todo', selected)).toEqual(on);
    expect(await switched('acme/todo', selected, priorScript)).toEqual(on);
    expect(await switched('other/todo', selected)).toEqual([]);
    expect(await switched(undefined, selected)).toEqual([]);
    expect(await switched('acme/todo')).toEqual([]);
  });

  it('binds the intent-caps switch on every app, and never on the issuer-mail app or a script with no app of its own (B18)', async () => {
    const switched = async (slug: string | undefined) => {
      const platformBindings = slug ? scopeWorkBindings(slug, 'preview') : [];
      const meta = await metadataOf({}, {
        bundle: { ...bundle, bindings: [...bundle.bindings, ...platformBindings] },
        issuerMailBroker: { app: 'acme/auth-server', service: 'control-plane' },
      });
      return (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.name === 'SUBSTRAT_INTENT_CAPS');
    };
    expect(await switched('acme/todo')).toEqual([{ type: 'plain_text', name: 'SUBSTRAT_INTENT_CAPS', text: 'broker' }]);
    expect(await switched('other/todo')).toHaveLength(1);
    expect(await switched(undefined)).toEqual([]);
    expect(await switched('acme/auth-server')).toEqual([]);
  });

  it('binds the read-signals switch on every app by default, and only on an app the setting names when it names some (K-78)', async () => {
    const switched = async (slug: string | undefined, apps?: ReadonlySet<string> | 'all') => {
      const platformBindings = slug ? scopeWorkBindings(slug, 'preview') : [];
      const meta = await metadataOf({}, {
        bundle: { ...bundle, bindings: [...bundle.bindings, ...platformBindings] },
        ...(apps ? { readSignalsApps: apps } : {}),
      });
      return (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.name === 'SUBSTRAT_READ_SIGNALS');
    };
    const on = [{ type: 'plain_text', name: 'SUBSTRAT_READ_SIGNALS', text: 'on' }];
    expect(await switched('acme/todo', new Set(['acme/todo']))).toEqual(on);
    expect(await switched('other/todo', new Set(['acme/todo']))).toEqual([]);
    // Unset is every app; the setting `off` reaches the uploader as an empty set.
    expect(await switched('acme/todo')).toEqual(on);
    expect(await switched('acme/todo', new Set())).toEqual([]);
    expect(await switched('other/todo', 'all')).toEqual(on);
    expect(await switched(undefined, 'all')).toEqual([]);
  });

  it('binds the first-attempt and net switches only on an app their settings name, and unset changes nothing (K-69)', async () => {
    const NAMES = ['SUBSTRAT_EXECUTOR_FIRST_DUE', 'SUBSTRAT_SWEEP_NET'];
    const upload = (slug: string | undefined, opts: { executorFirstDueApps?: ReadonlySet<string> | 'all'; sweepNet?: { mode: 'compare' | 'on'; apps: ReadonlySet<string> | 'all' } }) =>
      metadataOf({}, { bundle: { ...bundle, bindings: [...bundle.bindings, ...(slug ? scopeWorkBindings(slug, 'preview') : [])] }, ...opts });
    const switched = async (...args: Parameters<typeof upload>) =>
      ((await upload(...args))['bindings'] as { type: string; name: string }[]).filter((b) => NAMES.includes(b.name));
    const named = new Set(['acme/todo']);
    expect(await switched('acme/todo', { executorFirstDueApps: named, sweepNet: { mode: 'compare', apps: named } })).toEqual([
      { type: 'plain_text', name: 'SUBSTRAT_EXECUTOR_FIRST_DUE', text: 'alarm' },
      { type: 'plain_text', name: 'SUBSTRAT_SWEEP_NET', text: 'compare' },
    ]);
    expect(await switched('other/todo', { sweepNet: { mode: 'on', apps: 'all' } })).toEqual([{ type: 'plain_text', name: 'SUBSTRAT_SWEEP_NET', text: 'on' }]);
    expect(await switched(undefined, { executorFirstDueApps: 'all', sweepNet: { mode: 'on', apps: 'all' } })).toEqual([]);
    // Unset, or naming only other apps, is the upload these settings did not exist for, to the byte.
    const before = await upload('other/todo', {});
    expect(await upload('other/todo', { executorFirstDueApps: named, sweepNet: { mode: 'on', apps: named } })).toEqual(before);
    expect((before['bindings'] as { name: string }[]).filter((b) => NAMES.includes(b.name))).toEqual([]);
  });

  it('binds the scope-move switch only on a named app that ships the supervisor class and its facet (Track B)', async () => {
    const supervised = { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' } as (typeof bundle.bindings)[number];
    const switched = async (apps: ReadonlySet<string> | 'all' | undefined, shape: { facet?: boolean; both?: boolean } = { facet: true, both: true }) => {
      const meta = await metadataOf({}, {
        bundle: {
          ...bundle,
          bindings: [...bundle.bindings, ...scopeWorkBindings('acme/todo', 'preview'), ...(shape.both ? [supervised] : [])],
          ...(shape.facet ? { supplyScopeFacet: true } : {}),
        },
        ...(apps ? { scopeFacetMoveApps: apps } : {}),
      });
      return (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.name === 'SUBSTRAT_SCOPE_FACET_MOVE');
    };
    const on = [{ type: 'plain_text', name: 'SUBSTRAT_SCOPE_FACET_MOVE', text: 'on' }];
    expect(await switched(new Set(['acme/todo']))).toEqual(on);
    expect(await switched('all')).toEqual(on);
    expect(await switched(new Set(['other/todo']))).toEqual([]);
    expect(await switched(undefined)).toEqual([]);
    // Nowhere to move to: an app that runs one class, or ships no facet.
    expect(await switched('all', { facet: true })).toEqual([]);
    expect(await switched('all', { both: true })).toEqual([]);
  });

  it('uploads nothing that binds SCOPE to the supervisor class, first upload or in place (Track B)', async () => {
    const scope = (class_name: string, name = 'SCOPE') => ({ type: 'durable_object_namespace', name, class_name }) as (typeof bundle.bindings)[number];
    const sent = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('not reached', { status: 500 }));
    try {
      const upload = createWfpUploader({ accountId: 'acct', namespace: 'substrat', apiToken: 'token' });
      for (const inPlace of [undefined, { retainedClasses: ['ScopeDO', 'SupervisedScopeDO'], priorMigrationTag: 'v1' }]) {
        await expect(upload('todo-live', { ...bundle, bindings: [scope('SupervisedScopeDO')] }, inPlace as never)).rejects.toThrow(/SCOPE.*SupervisedScopeDO.*nothing was uploaded/);
      }
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
    }
    // Both forms, and one form under the object's name, upload as they did.
    const bound = async (bindings: (typeof bundle.bindings)[number][]) =>
      ((await metadataOf({}, { bundle: { ...bundle, bindings } }))['bindings'] as { name: string; class_name?: string }[]).filter((b) => b.name.startsWith('SCOPE')).map((b) => b.class_name);
    expect(await bound([scope('ScopeDO'), scope('SupervisedScopeDO', 'SCOPE_SUPERVISED')])).toEqual(['ScopeDO', 'SupervisedScopeDO']);
  });

  it('D-91: points a named app\'s scope facets at the gate, and refuses an upload that would leave them cut off or undeclared', async () => {
    const gate = { service: 'substrat-egress-gate-test' };
    const facetEgress = async (
      apps: ReadonlySet<string> | 'all' | undefined,
      { facet = true, egressGate = gate as { service: string } | null, outbound = '["api.example.com"]' as string | null, entry = 'worker.js' } = {},
    ) => {
      const meta = await metadataOf({}, {
        bundle: {
          ...bundle,
          entry,
          versionId: '01V',
          bindings: [
            ...bundle.bindings,
            ...scopeWorkBindings('acme/todo', 'live'),
            ...(outbound === null ? [] : [{ type: 'plain_text', name: SERVED_OUTBOUND_BINDING, text: outbound }]),
          ],
          ...(facet ? { supplyScopeFacet: true } : {}),
        },
        ...(egressGate ? { egressGate } : {}),
        ...(apps ? { facetEgressApps: apps } : {}),
      });
      return (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.name === 'SUBSTRAT_FACET_EGRESS');
    };
    const on = [{ type: 'plain_text', name: 'SUBSTRAT_FACET_EGRESS', text: 'gate' }];
    expect(await facetEgress(new Set(['acme/todo']))).toEqual(on);
    expect(await facetEgress('all')).toEqual(on);
    // Not named, the default, or a release whose scopes are not facets: nothing is switched.
    expect(await facetEgress(new Set(['other/todo']))).toEqual([]);
    expect(await facetEgress(undefined)).toEqual([]);
    expect(await facetEgress('all', { facet: false })).toEqual([]);
    // Refused, with nothing uploaded, where the facets would have no network or one no declaration narrows.
    for (const [why, shape] of [
      [/names no egress gate/, { egressGate: null }],
      [/no valid declared outbound hosts/, { outbound: null }],
      [/predates declared outbound hosts/, { outbound: 'null' }],
      [/carries no facet exit/, { entry: 'missing.js' }],
    ] as const) {
      await expect(facetEgress('all', shape), String(why)).rejects.toThrow(why);
      expect(fetch).not.toHaveBeenCalled();
      // The same release of an app the setting does not name uploads as before.
      expect(await facetEgress(undefined, shape)).toEqual([]);
    }
  });

  describe('#3466: the signed calls a scope supervisor verifies itself', () => {
    const VERIFIES = "Symbol.for('substrat.supervisor-verifies-signed')";
    const HANDS = "Symbol.for('substrat.door-hands-signed')";
    const QUEUED_PEER = "Symbol.for('substrat.supervisor-admits-queued-peer')";
    // What `wireNonceStoreOf` reads: a registered host, its claim, and the table a claim spends in.
    const NONCES = "Symbol.for('substrat.scope-sweep-host'); class H { claimWireNonceLocal(a, b) { return 1; } } 'CREATE TABLE IF NOT EXISTS _substrat_wire_nonce_ledger (n)'";
    const WIRE = ['SUBSTRAT_WIRE_ROUTER_KEYS', 'SUBSTRAT_WIRE_PLATFORM_KEYS', 'SUBSTRAT_WIRE_AUDIENCE'].map((name) => ({ type: 'plain_text', name, text: 'given' }));
    const BOTH_CLASSES = { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' } as (typeof bundle.bindings)[number];
    const ALL: SupervisorSignedApps = { relay: 'all', peer: 'all', platform: 'all' };
    const RELAY = 'SUBSTRAT_SUPERVISOR_SIGNED_RELAY';
    const PEER = 'SUBSTRAT_SUPERVISOR_SIGNED_PEER';
    const PLATFORM = 'SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM';

    const uploaded = async (
      supervisorSigned: SupervisorSignedApps | undefined,
      { text = [VERIFIES, HANDS, QUEUED_PEER, NONCES].join(';'), wire = WIRE, both = false, facet = true, broker = true, environment = { environmentRelays: false, platformSigns: true } } = {},
    ) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const meta = await metadataOf({}, {
          bundle: {
            ...bundle,
            modules: [{ name: 'worker.js', content: new TextEncoder().encode(text), contentType: 'application/javascript+module' }],
            bindings: [...bundle.bindings, ...scopeWorkBindings('acme/todo', 'live'), ...wire, ...(both ? [BOTH_CLASSES] : [])],
            ...(facet ? { supplyScopeFacet: true } : {}),
            ...(broker ? { supplyBroker: true } : {}),
          },
          ...(supervisorSigned ? { supervisorSigned: { apps: supervisorSigned, environment } } : {}),
        });
        const on = (meta['bindings'] as { type: string; name: string; text?: string }[]).filter((b) => b.name.startsWith('SUBSTRAT_SUPERVISOR_SIGNED_'));
        expect(on.every((b) => b.type === 'plain_text' && b.text === 'on')).toBe(true);
        const refused = warn.mock.calls
          .map(([line]) => JSON.parse(String(line)) as { substrat: string; setting: string; vertical: string; reason: string })
          .filter((line) => line.substrat === 'supervisor-signed-refused');
        return { on: on.map((b) => b.name), refused: Object.fromEntries(refused.map((line) => [line.setting, line.reason])) };
      } finally {
        warn.mockRestore();
      }
    };

    it('switches each path for a named app by its own setting, and none by default', async () => {
      const named = new Set(['acme/todo']);
      expect(await uploaded(undefined)).toEqual({ on: [], refused: {} });
      expect(await uploaded({ relay: named })).toEqual({ on: [RELAY], refused: {} });
      expect(await uploaded({ platform: named })).toEqual({ on: [PLATFORM], refused: {} });
      expect(await uploaded({ peer: named })).toEqual({ on: [PEER], refused: {} });
      const others = new Set(['other/todo']);
      expect(await uploaded({ relay: others, peer: others, platform: others })).toEqual({ on: [], refused: {} });
      expect(await uploaded(ALL)).toEqual({ on: [RELAY, PEER, PLATFORM], refused: {} });
    });

    it.each([
      // A published adapter that carries the older key: its supervisor refuses the control plane's queued call.
      ['a supervisor that refuses the queued call', { text: [VERIFIES, HANDS, NONCES].join(';') }, /predates the supervisor admitting/],
      ['a door from before the switch', { text: [VERIFIES, QUEUED_PEER, NONCES].join(';') }, /vertical-host predates/],
      ['no key list', { wire: WIRE.slice(0, 1) }, /no keys to verify/],
      ['a control plane that does not sign', { environment: { environmentRelays: false, platformSigns: false } }, /WIRE_SIGN is not on/],
    ] as const)('leaves the peer path off with %s, and logs why', async (_what, shape, why) => {
      expect(await uploaded({ peer: 'all' }, shape)).toEqual({ on: [], refused: { SUPERVISOR_SIGNED_PEER_APPS: expect.stringMatching(why) } });
    });

    it.each([
      ['an adapter from before the switch', { text: [HANDS, NONCES].join(';') }, [], /adapter-cloudflare predates/],
      ['a door from before the switch', { text: [VERIFIES, NONCES].join(';') }, [], /vertical-host predates/],
      ['no scope supervisor', { facet: false }, [], /no scope supervisor/],
      ['no key list', { wire: WIRE.slice(1) }, [], /no keys to verify/],
      ['a blank audience', { wire: WIRE.map((b, i) => (i === 2 ? { ...b, text: ' ' } : b)) }, [], /no keys to verify/],
      ['both scope classes', { both: true }, [PLATFORM], /both scope classes/],
      ['no platform broker', { broker: false }, [PLATFORM], /no broker of the platform's/],
      ['a control plane whose environments relay to each other', { environment: { environmentRelays: true, platformSigns: true } }, [PLATFORM], /ENVIRONMENT_BROKER_RELAY is on/],
      ['a control plane that does not sign', { environment: { environmentRelays: false, platformSigns: false } }, [RELAY], /WIRE_SIGN is not on/],
      ['no nonce store', { text: [VERIFIES, HANDS].join(';') }, [RELAY], /keeps no nonces/],
    ] as const)('leaves a path off whole with %s, uploads the release, and logs why', async (_what, shape, on, why) => {
      const answer = await uploaded({ relay: 'all', platform: 'all' }, shape);
      expect(answer.on).toEqual(on);
      const reasons = Object.values(answer.refused);
      expect(reasons).toHaveLength(2 - on.length);
      for (const reason of reasons) expect(reason).toMatch(why);
    });
  });

  it('binds the purge-due switch only when the platform turns it on (#3540)', async () => {
    const plain = async (purgeDue?: 'event') =>
      ((await metadataOf({}, purgeDue ? { purgeDue } : {}))['bindings'] as { type: string; name: string }[]).filter(
        (b) => b.type === 'plain_text',
      );
    expect(await plain('event')).toEqual([{ type: 'plain_text', name: 'SUBSTRAT_PURGE_DUE', text: 'event' }]);
  });

  it.each([
    ['the pass-record switch (D-85)', { passRecords: 'on' as const }, 'SUBSTRAT_PASS_RECORDS'],
    ['the cadence switch (K-69)', { cadenceDue: 'alarm' as const }, 'SUBSTRAT_CADENCE_DUE'],
  ])('binds %s only when the platform turns it on', async (_name, extra, binding) => {
    const plain = (await metadataOf({}, extra))['bindings'] as { type: string; name: string }[];
    expect(plain.filter((b) => b.type === 'plain_text')).toEqual([{ type: 'plain_text', name: binding, text: Object.values(extra)[0] }]);
  });

  it('a bundle that names no version declares no plain_text binding at all', async () => {
    const meta = await metadataOf({});
    const plain = (meta['bindings'] as { type: string; name: string }[]).filter((b) => b.type === 'plain_text');
    expect(plain).toEqual([]);
  });
});

/**
 * The in-place update mode (#286): re-uploading the SERVING script must keep the
 * secrets already on it (keep_bindings) and may only declare DO classes the script
 * does not already have — re-declaring a live class is a Cloudflare upload error,
 * and an unchanged class set sends no migrations block at all.
 */
describe('createWfpUploader — in-place updates (#286)', () => {
  async function inPlaceMetadataOf(
    doClasses: string[],
    inPlace: { priorDoClasses: string[]; priorMigrationTag: string },
  ): Promise<Record<string, unknown>> {
    let body: FormData | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body?: FormData }) => {
        body = init.body;
        return new Response('{}', { status: 200 });
      }),
    );
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    await upload('callout', { ...bundle, doClasses }, inPlace);
    return JSON.parse(await (body!.get('metadata') as File).text()) as Record<string, unknown>;
  }

  it('a fresh upload declares every class under v1 and inherits nothing', async () => {
    let body: FormData | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body?: FormData }) => {
        body = init.body;
        return new Response('{}', { status: 200 });
      }),
    );
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    await upload('callout', bundle);
    const meta = JSON.parse(await (body!.get('metadata') as File).text()) as Record<string, unknown>;
    expect(meta['migrations']).toEqual({ new_tag: 'v1', new_sqlite_classes: ['ScopeDO'] });
    expect(meta['keep_bindings']).toBeUndefined();
  });

  it('an unchanged class set sends NO migrations block and keeps existing secrets', async () => {
    const meta = await inPlaceMetadataOf(['ScopeDO'], { priorDoClasses: ['ScopeDO'], priorMigrationTag: 'v1' });
    expect(meta['migrations']).toBeUndefined();
    expect(meta['keep_bindings']).toEqual(['secret_text', 'secret_key']);
  });

  it('a NEW class rides as the delta under a bumped tag', async () => {
    const meta = await inPlaceMetadataOf(['ScopeDO', 'TimerDO'], { priorDoClasses: ['ScopeDO'], priorMigrationTag: 'v1' });
    expect(meta['migrations']).toEqual({ old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['TimerDO'] });
  });
});

/**
 * The archive script is the platform's bundle store (#286): promote and backout read
 * the built modules back through /content. Cloudflare answers multipart for a
 * multi-module script and a bare body (entrypoint in `cf-entrypoint`) for a single
 * module — both must parse with web-standard APIs only.
 */
describe('createWfpModulesFetcher', () => {
  it('parses a multipart multi-module response', async () => {
    const form = new FormData();
    form.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    form.set('lib.js', new Blob(['export const x = 1'], { type: 'application/javascript+module' }), 'lib.js');
    // Round-trip through Response so the boundary lands in the content-type header.
    const req = new Response(form);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(req.body, { headers: { 'content-type': req.headers.get('content-type')! } })));
    const fetchModules = createWfpModulesFetcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    const modules = await fetchModules('callout-01k');
    expect(modules.map((m) => m.name).sort()).toEqual(['lib.js', 'worker.js']);
    expect(new TextDecoder().decode(modules.find((m) => m.name === 'worker.js')!.content)).toBe('export default {}');
  });

  it('parses multipart parts that carry no filename (Cloudflare read-back shape, #308)', async () => {
    // Cloudflare's GET /content is not an echo of the PUT: a module part may arrive with
    // `Content-Disposition: form-data; name="worker.js"` and NO `filename=`, which the
    // web-standard FormData parser exposes as a string, not a File. Build the body by hand
    // (FormData's third arg would force a filename) to reproduce that exact wire shape.
    const boundary = '----wfp-test';
    const body =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="worker.js"\r\n` +
      `Content-Type: application/javascript+module\r\n\r\n` +
      `export default {}\r\n` +
      `--${boundary}--\r\n`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } })),
    );
    const fetchModules = createWfpModulesFetcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    const modules = await fetchModules('callout-01k');
    expect(modules).toHaveLength(1);
    expect(modules[0]!.name).toBe('worker.js');
    expect(new TextDecoder().decode(modules[0]!.content)).toBe('export default {}');
  });

  it('parses a single-module response via cf-entrypoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('export default {}', {
          headers: { 'content-type': 'application/javascript+module', 'cf-entrypoint': 'worker.js' },
        }),
      ),
    );
    const fetchModules = createWfpModulesFetcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    const modules = await fetchModules('callout-01k');
    expect(modules).toHaveLength(1);
    expect(modules[0]!.name).toBe('worker.js');
  });

  // Cloudflare answers /content 404 for about a minute after the upload that wrote the script, and a
  // promote made right after its push reads inside that minute (TEST, 2026-12-11).
  const missing = () => new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: 'This Worker does not exist on your account.' }] }), { status: 404 });
  const found = () => new Response('export default {}', { headers: { 'content-type': 'application/javascript+module', 'cf-entrypoint': 'worker.js' } });
  const recorded = () => {
    const waits: number[] = [];
    return { waits, sleep: async (ms: number) => void waits.push(ms) };
  };

  it('reads a 404 again while a fresh upload settles, and fails as before once the window is waited', async () => {
    const settling = recorded();
    const sent = vi.fn().mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing()).mockResolvedValueOnce(found());
    vi.stubGlobal('fetch', sent);
    const modules = await createWfpModulesFetcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', sleep: settling.sleep })('callout-01k');
    expect([modules.map((m) => m.name), sent.mock.calls.length, settling.waits]).toEqual([['worker.js'], 3, [1_000, 2_000]]);

    // Missing for good: read again until the default window is waited, then the failure it always was.
    const gone = recorded();
    vi.stubGlobal('fetch', vi.fn(async () => missing()));
    const failed: unknown = await createWfpModulesFetcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', sleep: gone.sleep })('callout-01k').catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ScriptMissingError);
    expect((failed as Error).message).toMatch(/WfP content read failed \(404\) for 'callout-01k'/);
    expect(gone.waits).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000, 15_000]);
    expect(gone.waits.reduce((a, b) => a + b, 0)).toBe(CONTENT_READ_WAIT_MS);
  });

  it('fails any status but 404 at once, without waiting', async () => {
    const none = recorded();
    const sent = vi.fn(async () => new Response('upstream', { status: 500 }));
    vi.stubGlobal('fetch', sent);
    await expect(createWfpModulesFetcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', sleep: none.sleep })('callout-01k'))
      .rejects.toThrow(/WfP content read failed \(500\)/);
    expect([sent.mock.calls.length, none.waits]).toEqual([1, []]);
  });
});

/**
 * A failed upload must reach the caller diagnosable (#307): the upstream CF error body is
 * carried through — clipped only WITH a marker, never mid-token — and the throw carries the
 * upstream CF status so the deploy handler can answer a bad bundle as a client error, not a
 * blanket 502 that reads as a platform outage.
 */
describe('createWfpUploader — upload failure', () => {
  async function uploadWith(status: number, body: string): Promise<unknown> {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    return upload('callout-01k', bundle).then(
      () => undefined,
      (e) => e,
    );
  }

  it('carries the upstream CF status so the caller can tell a bad bundle from a platform fault', async () => {
    const badBundle = await uploadWith(400, '{"errors":[{"code":10021,"message":"Uncaught Error"}]}');
    expect(upstreamStatusOf(badBundle)).toBe(400);
    const platform = await uploadWith(503, 'upstream unavailable');
    expect(upstreamStatusOf(platform)).toBe(503);
  });

  it('marks a script Cloudflare refused for its slow start, however long the answer is', async () => {
    const padded = { errors: [{ code: 10021, message: 'Error: Script startup exceeded CPU time limit.\n' }], messages: ['x'.repeat(3000)] };
    expect(await uploadWith(400, JSON.stringify(padded))).toMatchObject({ upstreamStatus: 400, startupTooSlow: true });
    expect(await uploadWith(400, '{"errors":[{"code":10021,"message":"Uncaught Error"}]}')).toMatchObject({ startupTooSlow: false });
  });

  it('marks a clipped body explicitly instead of ending mid-token', async () => {
    // A 3000-char CF error list (the shape that ended '…eka/set-budg' with no marker).
    const long = 'op/' + 'x'.repeat(3000);
    const e = (await uploadWith(400, long)) as Error;
    expect(e.message).toContain('… [truncated, ');
    expect(e.message).toMatch(/\[truncated, \d+ chars omitted\]$/);
    // The default 2000-char cap, applied to the body (not the whole message).
    expect(e.message).toContain(`[truncated, ${long.length - 2000} chars omitted]`);
  });

  it('leaves a short body whole', async () => {
    const e = (await uploadWith(400, 'compatibility flag nodejs_compat required')) as Error;
    expect(e.message).toContain('compatibility flag nodejs_compat required');
    expect(e.message).not.toContain('truncated');
  });
});

/**
 * Static assets (#340). Assets are not a binding — they ride their own three-step upload
 * session before the script PUT, which then names only the completion token. What is worth
 * pinning: the session runs at all (and only when there is something to upload), the bytes
 * go up base64 keyed by hash and typed with what they'll be SERVED as, and the promote case
 * — a re-serve carrying no bytes — either rides dedup or refuses loudly.
 */
describe('createWfpUploader — static assets (#340)', () => {
  const html = new TextEncoder().encode('<!doctype html>');
  const withAssets = (files: VerticalBundle['assets']): VerticalBundle => ({ ...bundle, assets: files });

  /** Drive an upload against a scripted sequence of CF responses; return every request made. */
  async function driveUpload(
    b: VerticalBundle,
    responses: (url: string) => Response,
  ): Promise<{ url: string; init: { body?: FormData | string; headers?: Record<string, string> } }[]> {
    const calls: { url: string; init: { body?: FormData | string; headers?: Record<string, string> } }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init: { body?: FormData | string; headers?: Record<string, string> }) => {
        calls.push({ url: String(url), init });
        return responses(String(url));
      }),
    );
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    await upload('callout-01k', b);
    return calls;
  }

  const sessionWith = (buckets: string[][]) =>
    new Response(JSON.stringify({ result: { jwt: 'session-jwt', buckets } }), { status: 200 });

  it('runs session → bucket upload → script PUT, and names the completion jwt', async () => {
    const calls = await driveUpload(
      withAssets({
        notFoundHandling: 'single-page-application',
        runWorkerFirst: ['/api/*'],
        files: [{ path: '/index.html', hash: 'a'.repeat(32), size: html.byteLength, contentType: 'text/html', content: html }],
      }),
      (url) =>
        url.includes('assets-upload-session')
          ? sessionWith([['a'.repeat(32)]])
          : url.includes('/workers/assets/upload')
            ? new Response(JSON.stringify({ result: { jwt: 'completion-jwt' } }), { status: 200 })
            : new Response('{}', { status: 200 }),
    );

    // 1. the session carries the path → {hash,size} manifest…
    expect(calls[0]!.url).toContain('/scripts/callout-01k/assets-upload-session');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      manifest: { '/index.html': { hash: 'a'.repeat(32), size: html.byteLength } },
    });
    // 2. …the bucket goes up base64, keyed by hash, authorised with the SESSION jwt, and
    //    typed with what the file will be served as (CF replays that Content-Type).
    expect(calls[1]!.url).toContain('/workers/assets/upload?base64=true');
    expect(calls[1]!.init.headers).toMatchObject({ authorization: 'Bearer session-jwt' });
    const part = (calls[1]!.init.body as FormData).get('a'.repeat(32)) as File;
    expect(part.type).toBe('text/html');
    expect(await part.text()).toBe(Buffer.from('<!doctype html>').toString('base64'));
    // 3. …and the script PUT names the COMPLETION token plus the routing config.
    const meta = JSON.parse(await ((calls[2]!.init.body as FormData).get('metadata') as File).text());
    expect(meta.assets).toEqual({
      jwt: 'completion-jwt',
      config: {
        not_found_handling: 'single-page-application',
        // The vertical's list, plus the platform's own — see the next case for why.
        run_worker_first: ['/api/*', '/.well-known/*'],
      },
    });
  });

  /**
   * The bug this exists to stop recurring (#1182 in production).
   *
   * `mountOperations` mounts `/.well-known/oauth-protected-resource/*` because RFC 9728
   * requires the document at the origin root. ticket0's manifest listed `/api/*` and not
   * that, so Cloudflare's asset layer answered it from the edge with `index.html` and the
   * worker was never invoked — a correctly registered route, unreachable, with no lint or
   * test able to see it because it fails one layer below the code.
   *
   * So the platform routes `.well-known` worker-first whatever the vertical declared. A
   * vertical that mounts nothing there is unaffected: its own catch-all answers 404,
   * which is what the asset layer would have said.
   */
  it('routes .well-known worker-first even when the vertical did not ask', async () => {
    const calls = await driveUpload(
      withAssets({
        notFoundHandling: 'single-page-application',
        runWorkerFirst: ['/api/*'],
        files: [{ path: '/index.html', hash: 'b'.repeat(32), size: 15, contentType: 'text/html' }],
      }),
      (url) => (url.includes('assets-upload-session') ? sessionWith([]) : new Response('{}', { status: 200 })),
    );
    const meta = JSON.parse(await ((calls.at(-1)!.init.body as FormData).get('metadata') as File).text());
    expect(meta.assets.config.run_worker_first).toContain('/.well-known/*');
  });

  it('adds it once when the vertical already listed it', async () => {
    const calls = await driveUpload(
      withAssets({
        notFoundHandling: 'single-page-application',
        runWorkerFirst: ['/.well-known/*', '/api/*'],
        files: [{ path: '/index.html', hash: 'b'.repeat(32), size: 15, contentType: 'text/html' }],
      }),
      (url) => (url.includes('assets-upload-session') ? sessionWith([]) : new Response('{}', { status: 200 })),
    );
    const meta = JSON.parse(await ((calls.at(-1)!.init.body as FormData).get('metadata') as File).text());
    // Deduplicated, and the vertical's own order kept — a manifest that already named it
    // produces byte-identical config rather than a second entry.
    expect(meta.assets.config.run_worker_first).toEqual(['/.well-known/*', '/api/*']);
  });

  /** `true` already routes everything worker-first; there is nothing to add. */
  it('leaves a blanket worker-first declaration alone', async () => {
    const calls = await driveUpload(
      withAssets({
        runWorkerFirst: true,
        files: [{ path: '/index.html', hash: 'b'.repeat(32), size: 15, contentType: 'text/html' }],
      }),
      (url) => (url.includes('assets-upload-session') ? sessionWith([]) : new Response('{}', { status: 200 })),
    );
    const meta = JSON.parse(await ((calls.at(-1)!.init.body as FormData).get('metadata') as File).text());
    expect(meta.assets.config.run_worker_first).toBe(true);
  });

  it('empty buckets means every byte is already stored — the session jwt completes it', async () => {
    // This is the promote path (#286): a re-serve declares the retained manifest and carries
    // no bytes, and content-addressed dedup is what makes that work.
    const calls = await driveUpload(
      withAssets({ files: [{ path: '/index.html', hash: 'b'.repeat(32), size: 15, contentType: 'text/html' }] }),
      (url) => (url.includes('assets-upload-session') ? sessionWith([]) : new Response('{}', { status: 200 })),
    );
    expect(calls).toHaveLength(2); // session, then the script PUT — no bucket upload
    const meta = JSON.parse(await ((calls[1]!.init.body as FormData).get('metadata') as File).text());
    expect(meta.assets.jwt).toBe('session-jwt');
  });

  it('REFUSES a re-serve whose bytes the runtime no longer holds, naming the remedy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) =>
        String(url).includes('assets-upload-session') ? sessionWith([['c'.repeat(32)]]) : new Response('{}', { status: 200 }),
      ),
    );
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    // A version deployed with an incomplete asset set would look successful and serve a
    // half-broken page; the refusal is the point.
    await expect(
      upload('callout-01k', withAssets({ files: [{ path: '/app.js', hash: 'c'.repeat(32), size: 9, contentType: 'text/javascript' }] })),
    ).rejects.toThrow(/push the version again/);
  });

  it('recovers a missing asset’s bytes on demand and uploads them (#578)', async () => {
    // The dedupe a byteless re-serve rides is per SCRIPT, not namespace-wide: the stable
    // script's first serve of new content always reports the hash missing, even though the
    // push uploaded those exact bytes to the version's archive script moments earlier. The
    // recovery hook turns that refusal into a read-back + upload.
    const content = new TextEncoder().encode('<!doctype html>');
    const hash = await assetHash(content, '/index.html');
    const recover = vi.fn(async () => content);
    const calls = await driveUpload(
      withAssets({
        files: [{ path: '/index.html', hash, size: content.byteLength, contentType: 'text/html' }],
        recoverContent: recover,
      }),
      (url) =>
        url.includes('assets-upload-session')
          ? sessionWith([[hash]])
          : url.includes('/workers/assets/upload')
            ? new Response(JSON.stringify({ result: { jwt: 'completion-jwt' } }), { status: 200 })
            : new Response('{}', { status: 200 }),
    );
    expect(recover).toHaveBeenCalledWith({ path: '/index.html', hash });
    const part = (calls[1]!.init.body as FormData).get(hash) as File;
    expect(await part.text()).toBe(Buffer.from('<!doctype html>').toString('base64'));
    const meta = JSON.parse(await ((calls[2]!.init.body as FormData).get('metadata') as File).text());
    expect(meta.assets.jwt).toBe('completion-jwt');
  });

  it('REFUSES recovered bytes that do not hash to the manifest’s content-address', async () => {
    // The asset store is shared and content-addressed: bytes stored under a key they do
    // not have could decide what a DIFFERENT vertical's identical-hash asset serves (D-44).
    const hash = await assetHash(new TextEncoder().encode('the real bytes'), '/app.js');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) =>
        String(url).includes('assets-upload-session') ? sessionWith([[hash]]) : new Response('{}', { status: 200 }),
      ),
    );
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    await expect(
      upload(
        'callout-01k',
        withAssets({
          files: [{ path: '/app.js', hash, size: 14, contentType: 'text/javascript' }],
          recoverContent: async () => new TextEncoder().encode('tampered bytes'),
        }),
      ),
    ).rejects.toThrow(/content-address they do not have/);
  });

  it('refuses honestly when the archive script gives no bytes back either', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) =>
        String(url).includes('assets-upload-session') ? sessionWith([['e'.repeat(32)]]) : new Response('{}', { status: 200 }),
      ),
    );
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    await expect(
      upload(
        'callout-01k',
        withAssets({
          files: [{ path: '/gone.js', hash: 'e'.repeat(32), size: 1, contentType: 'text/javascript' }],
          recoverContent: async () => undefined,
        }),
      ),
    ).rejects.toThrow(/archive script gave none back/);
  });

  it('a bundle with no assets runs no session and sends no assets block', async () => {
    const calls = await driveUpload(bundle, () => new Response('{}', { status: 200 }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('/scripts/callout-01k');
    const meta = JSON.parse(await ((calls[0]!.init.body as FormData).get('metadata') as File).text());
    expect(meta.assets).toBeUndefined();
  });

  it('carries the upstream status when the session itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad manifest', { status: 400 })));
    const upload = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    const e = await upload('callout-01k', withAssets({ files: [{ path: '/a.js', hash: 'd'.repeat(32), size: 1, contentType: 'text/javascript', content: new Uint8Array([1]) }] })).catch((err) => err);
    expect(upstreamStatusOf(e)).toBe(400);
  });
});

describe('createWfpUploader — the pass box container application (D-85, #3752)', () => {
  const NS_ID = 'a'.repeat(32);
  // A builder slug's stem plus a version ulid: past the 63 characters a name truncated from it kept.
  const LONG = `${'tenant-with-a-long-name'}-${'app-with-a-long-name-too'}-01KBXZ7Q4M8N2P5R7T9V1X3Z5B`;
  const passes: VerticalBundle = { ...bundle, supplyPasses: true };

  function stub(conflict: { pages: { name: string; namespace_id: string }[][] } | null) {
    const posted: { name: string; durable_objects: { namespace_id: string } }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        if (url.endsWith('/bindings')) return Response.json({ result: [{ name: 'SUBSTRAT_PASSES', namespace_id: NS_ID }] });
        if (url.endsWith('/containers/applications') && init?.method === 'POST') {
          posted.push(JSON.parse(init.body!));
          return new Response('{}', { status: conflict ? 409 : 200 });
        }
        if (url.includes('/containers/applications?page=')) {
          const page = Number(new URL(url).searchParams.get('page'));
          const apps = conflict?.pages[page - 1] ?? [];
          return Response.json({ result: apps.map((a) => ({ name: a.name, durable_objects: { namespace_id: a.namespace_id } })) });
        }
        return new Response('{}', { status: 200 });
      }),
    );
    return posted;
  }
  const upload = () => createWfpUploader({ accountId: 'acct', namespace: 'substrat-verticals', apiToken: 'tok', injectSecrets: {} })(LONG, passes);
  const filler = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `other-${i}`, namespace_id: `x${i}` }));

  it("names the application after the namespace id, whatever the script's name, so versions never share one", async () => {
    const posted = stub(null);
    await upload();
    expect(posted).toEqual([{ name: passBoxApplicationName(NS_ID), scheduling_policy: 'durable_object', durable_objects: { namespace_id: NS_ID } }]);
    expect(passBoxApplicationName(NS_ID).length).toBeLessThanOrEqual(63);
    expect(passBoxApplicationName(NS_ID)).not.toBe(passBoxApplicationName('b'.repeat(32)));
  });

  it('admits a conflict only when the application holding the name is bound to this namespace, read across pages', async () => {
    stub({ pages: [filler(100), [{ name: passBoxApplicationName(NS_ID), namespace_id: NS_ID }]] });
    await expect(upload()).resolves.not.toThrow();

    stub({ pages: [[{ name: passBoxApplicationName(NS_ID), namespace_id: 'f'.repeat(32) }]] });
    await expect(upload()).rejects.toThrow(/bound to another namespace/);

    stub({ pages: [filler(3)] });
    await expect(upload()).rejects.toThrow(/no application of that name was found/);
  });

  it('restores a reaped application on a bind, admits one still there, and makes none for a script with no pass box (#4107)', async () => {
    const opts = { accountId: 'acct', namespace: 'substrat-verticals', apiToken: 'tok' };
    const made = stub(null);
    await expect(restorePassBoxApplication(opts, LONG)).resolves.toBe('created');
    expect(made).toEqual([{ name: passBoxApplicationName(NS_ID), scheduling_policy: 'durable_object', durable_objects: { namespace_id: NS_ID } }]);

    stub({ pages: [[{ name: passBoxApplicationName(NS_ID), namespace_id: NS_ID }]] });
    await expect(restorePassBoxApplication(opts, LONG)).resolves.toBe('present');

    const fetched = vi.fn(async (url: string) =>
      url.endsWith('/bindings') ? Response.json({ result: [{ name: 'SCOPE', namespace_id: 'b'.repeat(32) }] }) : new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetched);
    await expect(restorePassBoxApplication(opts, LONG)).resolves.toBe('none');
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('names the missing Containers permission when the API refuses the token, keeping the status and the body', async () => {
    const refusal = '{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}';
    for (const at of ['create', 'list'] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: { method?: string }) => {
          if (url.endsWith('/bindings')) return Response.json({ result: [{ name: 'SUBSTRAT_PASSES', namespace_id: NS_ID }] });
          if (url.endsWith('/containers/applications') && init?.method === 'POST') {
            return new Response(at === 'create' ? refusal : '{}', { status: at === 'create' ? 403 : 409 });
          }
          if (url.includes('/containers/applications?page=')) return new Response(refusal, { status: 403 });
          return new Response('{}', { status: 200 });
        }),
      );
      const err = await upload().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DeployUploadError);
      expect((err as DeployUploadError).message).toContain('(403)');
      expect((err as DeployUploadError).message).toContain('CF_API_TOKEN lacks Account → Containers → Edit (needed by D-85 container passes)');
      expect((err as DeployUploadError).message).toContain('Authentication error');
    }
  });
});

describe('clip', () => {
  it('returns a within-cap body unchanged', () => {
    expect(clip('short', 100)).toBe('short');
    expect(clip('x'.repeat(100), 100)).toBe('x'.repeat(100));
  });

  it('appends an explicit marker with the omitted count when over the cap', () => {
    expect(clip('x'.repeat(105), 100)).toBe(`${'x'.repeat(100)} … [truncated, 5 chars omitted]`);
  });
});
