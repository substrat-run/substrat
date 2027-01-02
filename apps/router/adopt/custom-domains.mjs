import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';
import { pathToFileURL } from 'node:url';

// Standalone on the ingress node. Match FLEET_DIRECTORY_TTL_MS in contracts.
const ttl = 45 * 60_000;
const marker = '# Generated regional app sites\n';
const dnsName = name => typeof name === 'string' && name.length <= 253 &&
  name.includes('.') && /[a-z]/.test(name.split('.').at(-1)) &&
  name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));

function backend(address) {
  if (typeof address !== 'string') return false;
  const [ip, port, ...extra] = address.split(':');
  return !extra.length && isIPv4(ip) && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535;
}

export function render({ regionId, protectedZones, upstreams, bindings }, snapshot, now = Date.now()) {
  if (!regionId || typeof regionId !== 'string' || !Array.isArray(protectedZones) ||
      !protectedZones.length || !protectedZones.every(dnsName) || !Array.isArray(upstreams) ||
      !upstreams.length || !upstreams.every(backend) || !Array.isArray(bindings)) {
    throw new Error('Invalid regional ingress configuration');
  }

  // The installed directory is a complete replacement. Only active bindings
  // of placed installations get top-level entries. Never expand sibling names.
  const fresh = snapshot?.regionId === regionId && Number.isSafeInteger(snapshot.startedAt) &&
    snapshot.startedAt <= now && now - snapshot.startedAt < ttl && Array.isArray(snapshot.entries);
  const names = new Set();
  for (const { hostname, tenantId, scopeId, verticalSlug } of bindings) {
    if (!dnsName(hostname) || protectedZones.some(zone => hostname === zone || hostname.endsWith('.' + zone)) ||
        ![tenantId, scopeId, verticalSlug].every(id => typeof id === 'string' && id.length)) {
      throw new Error('Invalid or reserved custom domain binding');
    }
    if (!fresh) continue;
    const matches = snapshot.entries.filter(entry => entry.hostname === hostname);
    if (matches.length !== 1) continue;
    const { target, release } = matches[0];
    if (release && target?.primary === true && target.region === null && target.surface === 'app' &&
        target.deploymentRef && target.tenantId === tenantId && target.scopeId === scopeId &&
        target.verticalSlug === verticalSlug) names.add(hostname);
  }

  return marker + [...names].sort().map(host => `${host} {
	tls {
		issuer acme {
			dir https://acme-v02.api.letsencrypt.org/directory
		}
	}
	respond /internal/* 404
	reverse_proxy ${upstreams.join(' ')} {
		lb_policy round_robin${upstreams.length > 1 ? `
		lb_try_duration 5s
		fail_duration 30s` : ''}
		header_up -X-Substrat-*
		header_up CF-Connecting-IP {remote_host}
	}
}
`).join('');
}

// A single timer owns this import. Run as the Caddy service user.
export function sync(dir, fragment, env = process.env) {
  const file = join(dir, 'regional-apps.caddy');
  if (!/^import regional-apps\.caddy$/m.test(readFileSync(join(dir, 'Caddyfile'), 'utf8'))) {
    throw new Error('Missing regional app import');
  }
  const previous = readFileSync(file, 'utf8');
  if (!previous.startsWith(marker) || !fragment.startsWith(marker)) throw new Error('Unmanaged import');
  const candidate = file + '.next';
  // A stopped run may have left either a partial candidate or an installed
  // file that Caddy never loaded. Only skip the disk write, never the reload.
  rmSync(candidate, { force: true });
  function replace(contents) {
    writeFileSync(candidate, contents, { flag: 'wx', mode: 0o600 });
    renameSync(candidate, file);
  }
  if (previous !== fragment) replace(fragment);
  try {
    for (const command of ['validate', 'reload']) {
      execFileSync('caddy', [command, '--config', 'Caddyfile'], { cwd: dir, env, timeout: 15_000, stdio: 'pipe' });
    }
  } catch (error) {
    if (previous !== fragment) replace(previous);
    throw error;
  }
}

function readDirectory(regionId) {
  return JSON.parse(execFileSync('celld', ['kv', 'get', 'routes', 'directory/v1/' + regionId],
    { timeout: 10_000, maxBuffer: 2 ** 20 + 1, stdio: ['ignore', 'pipe', 'ignore'] }));
}

// Cache the whole replacement, including withdrawals. Only a read failure
// permits fallback. render still checks the original region and startedAt.
export function loadDirectory(regionId, dir, read = readDirectory) {
  const cache = dir && join(dir, '.regional-directory.json');
  let snapshot;
  try {
    snapshot = read(regionId);
  } catch {
    console.error('Regional directory read failed, checking last successful snapshot');
    if (!cache) return;
    try {
      return JSON.parse(readFileSync(cache, 'utf8'));
    } catch {
      return;
    }
  }
  if (cache) {
    const candidate = cache + '.' + crypto.randomUUID();
    writeFileSync(candidate, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    renameSync(candidate, cache);
  }
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const dir = process.argv[3];
  const fragment = render(config, loadDirectory(config.regionId, dir));
  if (dir) sync(dir, fragment);
  else process.stdout.write(fragment);
}
