import { useEffect, useState } from 'react';
import { FLEET_DIRECTORY_TTL_MS, fleetRegionSubmission, type FleetRegionHealth, type FleetRegistry, type Scope, type Tenant, type TenantId } from '@substrat-run/contracts';
import { Badge, Button, Card, Input, Select, Table } from '../components';
import type { Api } from '../lib/api';

const fields = [
  ['id', 'Region ID', 'eu-west'],
  ['provider', 'Provider', 'example'],
  ['zone', 'Zone', 'eu-1'],
  ['baseDomain', 'Base domain', 'eu.example.test'],
  ['bucket', 'Fleet bucket', 'fleet-eu'],
  ['bucketRegion', 'Bucket region', 'europe-1'],
  ['endpoint', 'Storage endpoint', 'https://storage.example.test'],
  ['nodes', 'Node IDs (optional, comma-separated)', 'node-a, node-b'],
] as const;
const credentialFields = [
  ['keyId', 'Storage access key ID', 'password'],
  ['secret', 'Storage secret access key', 'password'],
  ['platformSecret', 'Regional platform secret (at least 32 characters)', 'password'],
  ['publicKey', 'Ed25519 public key (JWK x)', 'text'],
  ['fleetPrefix', 'Fleet prefix (optional)', 'text'],
] as const;
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, marginBottom: 16 };

export const healthLabels = {
  ready: ['success', 'Ready'],
  missing: ['warning', 'No directory'],
  expired: ['danger', 'Directory expired'],
  incomplete: ['warning', 'The node does not know the other nodes’ addresses yet'],
  'egress-closed': ['warning', 'The node’s network allows an address that must stay shut, so its apps have no way out'],
  unconfigured: ['warning', 'Secret missing'],
  unreachable: ['danger', 'No verified response'],
  failed: ['danger', 'Check failed'],
} as const;

/** What the region last said its build runs, and which nodes hold it back: the cause when a release is held and the region is meant to run it. */
function RegionBuild({ report }: { report: FleetRegistry['regions'][number]['report'] }) {
  if (!report) return <span>Not heard from yet</span>;
  const { build, acceptedPassAt } = report;
  return (
    <>
      {build ? <>Version {build.version}, {build.nodes} node{build.nodes === 1 ? '' : 's'}<br />Runs: {build.runs.length ? build.runs.join(', ') : 'nothing yet'}</> : <>Says nothing about its build (an older region)</>}
      {report.nodeDifference?.missing.length ? <div>Not registered: {report.nodeDifference.missing.join(', ')} (until it is, the region is credited with running nothing)</div> : null}
      {report.nodeDifference?.unexpected.length ? <div>Recorded but not expected: holds back what it lacks: {report.nodeDifference.unexpected.join(', ')}</div> : null}
      {build?.held.map(h => <div key={h.node}>Held back by {h.node} ({h.version}), which runs {h.runs.length ? h.runs.join(', ') : 'nothing yet'}</div>)}
      <br />Last accepted directory: {acceptedPassAt ?? 'never'}
    </>
  );
}

export function DeploymentDetails({ deployment, encrypted }: Pick<FleetRegistry['regions'][number], 'deployment' | 'encrypted'>) {
  if (!deployment) return <span>{encrypted ? 'Unable to decrypt' : 'Unavailable'}</span>;
  return (
    <div style={{ maxWidth: '26ch', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
      {deployment.fleetPrefix === null ? 'Bucket root' : <code>{deployment.fleetPrefix}</code>}
      <br />
      <code>{deployment.publicKey}</code>
    </div>
  );
}

function RegionHealth({ api, id }: { api: Api; id: string }) {
  const [reading, setReading] = useState<{ state: FleetRegionHealth | 'failed'; at: Date }>();
  useEffect(() => {
    let current = true;
    let timer: number;
    const poll = async () => {
      const state = await api.regionHealth(id).then(result => result.state).catch(() => 'failed' as const);
      if (!current) return;
      setReading({ state, at: new Date() });
      timer = window.setTimeout(poll, 30_000);
    };
    void poll();
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, id]);
  if (!reading) return <>Checking…</>;
  const [status, label] = healthLabels[reading.state] ?? healthLabels.failed;
  return <><Badge status={status}>{label}</Badge><br /><small>Checked {reading.at.toLocaleTimeString()}</small></>;
}

export function Regions({ api, scopes, tenants, onToast }: {
  api: Api;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
  scopes: Scope[];
  tenants: Map<TenantId, Tenant>;
}) {
  const [registry, setRegistry] = useState<FleetRegistry>();
  const [error, setError] = useState('');
  const [registrationError, setRegistrationError] = useState('');
  const [placementError, setPlacementError] = useState('');
  const [destination, setDestination] = useState('');
  const [build, setBuild] = useState<File>();
  const [deployError, setDeployError] = useState('');
  const [deployed, setDeployed] = useState('');
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [form, setForm] = useState<Record<string, string>>({});
  const [scopeId, setScopeId] = useState('');
  const [regionId, setRegionId] = useState('');
  // The region a pause was refused for, what the refusal said, and the count typed back.
  const [refused, setRefused] = useState<{ id: string; message: string; count: string }>();
  const [resumeError, setResumeError] = useState('');
  useEffect(() => {
    let current = true;
    api.listRegions().then(value => {
      if (current) setRegistry(value);
    }, reason => {
      if (current) setError(String(reason));
    });
    return () => { current = false; };
  }, [api]);

  if (!registry) return <Card title="Regions">{error || 'Loading regions…'}</Card>;

  const save = async (
    write: () => Promise<FleetRegistry>, message: string, reset: () => void, setFailure: (message: string) => void,
  ) => {
    if (busy) return;
    setFailure('');
    setBusy(true);
    try {
      const written = await write();
      setRegistry(written);
      reset();
      onToast(message, written.notice);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const pause = (id: string, count?: number) => {
    setResumeError('');
    void save(() => api.pauseRegion(id, count), `Paused ${id}`, () => setRefused(undefined),
      message => setRefused(message ? { id, message, count: '' } : undefined));
  };
  const resume = (id: string) => {
    setRefused(undefined);
    void save(() => api.resumeRegion(id), `Resumed ${id}`, () => {}, setResumeError);
  };
  const input = fleetRegionSubmission.safeParse({
    ...form, credentials: { ...credentials, fleetPrefix: credentials.fleetPrefix || undefined },
    nodes: (form.nodes ?? '').split(',').map(s => s.trim()).filter(Boolean),
  });
  const available = scopes.filter(s => s.vertical && s.status === 'active' && !s.forkedFrom && s.kind !== 'preview' &&
    !registry.placements.some(p => p.tenantId === s.tenantId && p.vertical === s.vertical));
  const scope = available.find(s => s.id === scopeId);
  const pinned = registry.placements.find(p => p.tenantId === scope?.tenantId)?.regionId;
  const target = pinned ?? regionId;

  return (
    <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
      <Card title="Registered regions" description="Verify the fleet prefix and signing public key before placement. Storage credentials and the platform secret remain write-only.">
        <Table rows={registry.regions} columns={[
          { header: 'Region', render: r => <><strong>{r.id}</strong><br />{r.baseDomain}</> },
          { header: 'Provider / zone', render: r => <>{r.provider} / {r.zone}<br />{r.nodes.join(', ')}</> },
          { header: 'Bucket', render: r => <>{r.bucket} ({r.bucketRegion})<br />{r.endpoint}</> },
          { header: 'Fleet prefix / Ed25519 public key', render: r => <DeploymentDetails deployment={r.deployment} encrypted={r.encrypted} /> },
          { header: 'Credentials', render: r => r.encrypted ? 'Encrypted' : <code>{r.bucketKeyRef}<br />{r.platformSecretRef}</code> },
          { header: 'Router health', render: r => r.status === 'paused' ? 'Not checked while paused' : <RegionHealth key={r.id} api={api} id={r.id} /> },
          { header: 'Build', render: r => <RegionBuild report={r.report} /> },
          { header: 'Registration', render: r => <>
            <Badge status={r.status === 'paused' ? 'warning' : 'neutral'}>{r.status}</Badge><br />
            {r.status === 'paused'
              ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => resume(r.id)}>Resume</Button>
              : <Button variant="secondary" size="sm" disabled={busy} onClick={() => pause(r.id)}>Pause</Button>}
          </> },
        ]} />
        <p>Pause stops everything the scheduled pass sends to a region, so suspensions, hostname changes and releases stop reaching it at once. Its router keeps the last directory it accepted for up to {FLEET_DIRECTORY_TTL_MS / 60_000} minutes, then stops serving the apps placed there, and configuration changes for them fail.</p>
        {resumeError && <p role="alert" style={{ color: 'var(--status-danger-fg)' }}>{resumeError}</p>}
        {refused && <form onSubmit={event => { event.preventDefault(); pause(refused.id, Number(refused.count)); }}>
          <p role="alert" style={{ color: 'var(--status-danger-fg)' }}>{refused.id}: {refused.message}</p>
          <Input label="Live scopes placed there" disabled={busy} value={refused.count}
            onChange={e => setRefused({ ...refused, count: e.target.value })} />
          <Button type="submit" variant="danger" disabled={busy || !/^\d+$/.test(refused.count)}>Pause {refused.id}</Button>
        </form>}
      </Card>
      <Card title="Deploy a regional build" description="Replace the router and app releases for the whole region. A successful upload updates the fleet pointer. Nodes adopt it on their next poll.">
        <form onSubmit={async event => {
          event.preventDefault();
          if (!destination || !build || busy) return;
          const owner = event.currentTarget;
          setBusy(true);
          setDeployError('');
          setDeployed('');
          try {
            if (build.size > 20 * 1024 * 1024) throw new Error('Choose a build up to 20 MiB.');
            const { proof, source } = JSON.parse(await build.text());
            if (typeof proof !== 'string' || typeof source !== 'string') throw new Error('Choose a signed regional build.');
            const { version } = await api.deployRegion(destination, { proof, source });
            setDeployed(`Published ${version} to ${destination}.`);
            setDestination('');
            setBuild(undefined);
            owner.reset();
          } catch (reason) {
            setDeployError(reason instanceof SyntaxError ? 'Choose a signed JSON build.' : String(reason));
          } finally {
            setBusy(false);
          }
        }}>
          <div style={grid}>
            <Select label="Destination region" value={destination} disabled={busy} options={['', ...registry.regions.map(r => r.id)]}
              onChange={e => { setDestination(e.target.value); setDeployError(''); setDeployed(''); }} />
            <label>Signed build (JSON)
              <input type="file" accept=".json" disabled={busy} onChange={e => {
                setBuild(e.target.files?.[0]); setDeployError(''); setDeployed('');
              }} />
            </label>
          </div>
          {deployError && <p role="alert" style={{ color: 'var(--status-danger-fg)' }}>{deployError}</p>}
          {deployed && <p role="status">{deployed}</p>}
          <Button type="submit" disabled={busy || !destination || !build}>Deploy region</Button>
        </form>
      </Card>
      <Card title="Register a region" description="Use a deployment-only storage key. Keep the signing private key offline. Masked fields clear on submission.">
        <form onSubmit={event => {
          event.preventDefault();
          if (!input.success || busy) return;
          setCredentials({ publicKey: credentials.publicKey ?? '', fleetPrefix: credentials.fleetPrefix ?? '' });
          void save(() => api.registerRegion(input.data), 'Region registered', () => { setForm({}); setCredentials({}); }, setRegistrationError);
        }}>
          <div style={grid}>
            {fields.map(([key, label, placeholder]) => (
              <Input key={key} label={label} placeholder={placeholder} value={form[key] ?? ''} disabled={busy}
                error={form[key] && input.error?.issues.some(i => i.path[0] === key) ? 'Check this value' : undefined}
                onChange={e => {
                  setRegistrationError('');
                  setForm({ ...form, [key]: e.target.value.trim() });
                }} />
            ))}
          </div>
          <div style={grid}>
            {credentialFields.map(([key, label, type]) => (
              <Input key={key} type={type} label={label} disabled={busy} spellCheck={false}
                value={credentials[key] ?? ''}
                error={credentials[key] && input.error?.issues.some(i => i.path[1] === key) ? 'Check this value' : undefined}
                onChange={e => {
                  setRegistrationError('');
                  setCredentials({ ...credentials, [key]: e.target.value });
                }} />
            ))}
          </div>
          {registrationError && <p role="alert" style={{ color: 'var(--status-danger-fg)' }}>{registrationError}</p>}
          <Button type="submit" disabled={busy || !input.success}>Register region</Button>
        </form>
      </Card>
      <Card title="App placements" description="The first placement fixes the tenant’s region. Each placement covers every scope of that app for the tenant. Unplaced apps stay on Cloudflare. Recording placement leaves traffic and data in place.">
        <div style={grid}>
          <Select label="Installation" disabled={busy} value={scopeId} options={['', ...available.map(s => ({
            value: s.id, label: [tenants.get(s.tenantId)?.slug ?? s.tenantId, s.vertical, s.slug].join(' / '),
          }))]} onChange={e => { setPlacementError(''); setScopeId(e.target.value); setRegionId(''); }} />
          <Select label="Region" value={target} disabled={busy || !!pinned}
            options={['', ...registry.regions.filter(r => r.status !== 'paused' || r.id === pinned).map(r => r.id)]}
            onChange={e => { setPlacementError(''); setRegionId(e.target.value); }} />
        </div>
        {placementError && <p role="alert" style={{ color: 'var(--status-danger-fg)' }}>{placementError}</p>}
        <Button disabled={busy || !scope || !target} onClick={() => {
          if (!scope?.vertical || !target) return;
          const placement = { regionId: target, tenantId: scope.tenantId, scopeId: scope.id, vertical: scope.vertical };
          void save(() => api.placeApp(placement), 'Placement recorded', () => { setScopeId(''); setRegionId(''); }, setPlacementError);
        }}>Record placement</Button>
        <Table rows={registry.placements} columns={[
          { header: 'Tenant', render: p => tenants.get(p.tenantId)?.slug ?? p.tenantId },
          { header: 'App', render: p => p.vertical },
          { header: 'Region', render: p => p.regionId },
          { header: 'Release held back', render: p => p.held?.length
            ? <>{p.held.map(h => <div key={h.scopeId}>{h.serving
              ? 'This release is serving, and the next one that uses the same will not go out'
              : 'A newer release is not going out, and the release already there keeps serving'}: not supported in regions yet ({h.reasons.join('; ')}). Since {h.since}.</div>)}</>
            : '' },
        ]} />
      </Card>
    </div>
  );
}
