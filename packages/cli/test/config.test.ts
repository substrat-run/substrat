import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  formatStoredLogins,
  loadConfig,
  resolveAuth,
  saveConfig,
  withEnvironment,
  withoutEnvironment,
} from '../src/config.js';

/**
 * Auth-precedence transparency (#387): SUBSTRAT_SERVICE_TOKEN outranks a stored browser
 * session, and used to do so SILENTLY — a leftover env var (even a copy-paste
 * placeholder) turned a fresh `substrat login` into inexplicable 401s. The precedence
 * itself must not change (CI relies on the env var winning); what changes is that the
 * CLI says which credential is in use and flags an obvious placeholder.
 */
describe('resolveAuth', () => {
  let home: string;
  let warned: string[];
  const ENV_KEYS = ['SUBSTRAT_SERVICE_TOKEN', 'SUBSTRAT_CP_URL', 'SUBSTRAT_TENANT', 'HOME', 'USERPROFILE'] as const;
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    home = mkdtempSync(join(tmpdir(), 'cli-auth-'));
    // os.homedir() reads $HOME on POSIX and %USERPROFILE% on Windows — the config lives under it,
    // and without both a Windows run reads (and its warnings follow) the real user's session.
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    delete process.env.SUBSTRAT_SERVICE_TOKEN;
    delete process.env.SUBSTRAT_CP_URL;
    delete process.env.SUBSTRAT_TENANT;
    warned = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      warned.push(args.join(' '));
    });
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  const storeConfig = (cfg: Record<string, string>) => {
    mkdirSync(join(home, '.substrat'), { recursive: true });
    writeFileSync(join(home, '.substrat', 'config.json'), JSON.stringify(cfg));
  };

  const PROD = 'https://prod.example/api';
  const TEST = 'https://test.example/api';
  const configPath = () => join(home, '.substrat', 'config.json');
  const onDisk = () => JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, unknown>;

  // One login per control plane. A file from before held ONE login at the top level; it is read
  // as one environment, and a write keeps it beside the new one rather than overwriting it.
  it('reads a single-login file as one environment and keeps it when a second one is stored (0600)', () => {
    storeConfig({ controlPlaneUrl: PROD, bearerToken: 'prod-sess', defaultTenant: 'prod-team' });
    const legacy = loadConfig();
    expect(legacy).toEqual({
      current: 'https://prod.example',
      environments: { 'https://prod.example': { controlPlaneUrl: PROD, bearerToken: 'prod-sess', defaultTenant: 'prod-team' } },
    });

    saveConfig(withEnvironment(legacy, { controlPlaneUrl: TEST, bearerToken: 'test-sess', defaultTenant: 'test-team' }));
    expect(Object.keys(loadConfig().environments).sort()).toEqual(['https://prod.example', 'https://test.example']);
    // The current login stays at the top level too, for a CLI from before environments.
    expect(onDisk()).toMatchObject({ controlPlaneUrl: TEST, bearerToken: 'test-sess', current: 'https://test.example' });
    if (process.platform !== 'win32') expect(statSync(configPath()).mode & 0o777).toBe(0o600);

    // Such a CLI's login rewrites the top level and keeps the rest: it lands in its environment.
    writeFileSync(configPath(), JSON.stringify({ ...onDisk(), controlPlaneUrl: PROD, bearerToken: 'prod-sess-2' }));
    const folded = loadConfig();
    expect(folded.current).toBe('https://prod.example');
    expect(folded.environments['https://prod.example']).toMatchObject({ bearerToken: 'prod-sess-2' });
    expect(folded.environments['https://test.example']).toMatchObject({ bearerToken: 'test-sess' });
  });

  it('picks the login and default workspace of the control plane it resolves to, and sends no other', () => {
    const both = withEnvironment(
      withEnvironment({ environments: {} }, { controlPlaneUrl: PROD, bearerToken: 'prod-sess', defaultTenant: 'prod-team' }),
      { controlPlaneUrl: TEST, bearerToken: 'test-sess', defaultTenant: 'test-team' },
    );
    saveConfig(both);

    const current = resolveAuth({});
    expect(current).toMatchObject({ controlPlaneUrl: TEST, kind: 'session', tenant: 'test-team' });
    expect(current.header.authorization).toBe('Bearer test-sess');

    // --cp picks by origin, whatever the path or trailing slash; SUBSTRAT_CP_URL the same way.
    const byFlag = resolveAuth({ cp: 'https://PROD.example/api/' });
    expect(byFlag.header).toEqual({ authorization: 'Bearer prod-sess', 'x-substrat-tenant': 'prod-team' });
    process.env.SUBSTRAT_CP_URL = PROD;
    expect(resolveAuth({}).header.authorization).toBe('Bearer prod-sess');
    delete process.env.SUBSTRAT_CP_URL;

    // A control plane with no stored login is refused, never handed another one's session.
    expect(() => resolveAuth({ cp: 'https://other.example/api' })).toThrow(/not signed in to https:\/\/other\.example\/api.*substrat login --cp/s);

    // The listing names each environment and the current one, and prints no token.
    const listed = formatStoredLogins(both).join('\n');
    expect(listed).toMatch(/^\* https:\/\/test\.example\/api +browser session +workspace test-team$/m);
    expect(listed).toMatch(/^ {2}https:\/\/prod\.example\/api/m);
    expect(listed).not.toMatch(/(prod|test)-sess/);

    // Logging out of the current one leaves the other, and no default to fall back to.
    saveConfig(withoutEnvironment(both, 'https://test.example'));
    expect(Object.keys(loadConfig().environments)).toEqual(['https://prod.example']);
    expect(() => resolveAuth({})).toThrow(/substrat login --use/);
  });

  it('an explicit token still wins over the resolved environment\'s session', () => {
    saveConfig(withEnvironment({ environments: {} }, { controlPlaneUrl: PROD, bearerToken: 'prod-sess', defaultTenant: 'prod-team' }));
    const auth = resolveAuth({ cp: PROD, token: 'svc-explicit' });
    expect(auth).toMatchObject({ kind: 'service', tenant: 'prod-team' });
    expect(auth.header['x-service-token']).toBe('svc-explicit');
    expect(auth.header).not.toHaveProperty('authorization');
  });

  // #387 shadowed-auth warnings.
  it('says when SUBSTRAT_SERVICE_TOKEN shadows a stored login session — precedence unchanged', () => {
    storeConfig({ controlPlaneUrl: 'https://cp/api', bearerToken: 'sess-123' });
    process.env.SUBSTRAT_SERVICE_TOKEN = 'svc-abcdef';
    const auth = resolveAuth({});
    // The env token still wins (CI behavior), but no longer silently.
    expect(auth.kind).toBe('service');
    expect(auth.header['x-service-token']).toBe('svc-abcdef');
    expect(warned.join('\n')).toMatch(/SUBSTRAT_SERVICE_TOKEN.*session is ignored/s);
  });

  it('flags an obvious copy-paste placeholder token', () => {
    storeConfig({ controlPlaneUrl: 'https://cp/api' });
    process.env.SUBSTRAT_SERVICE_TOKEN = 'sk_live_…';
    const auth = resolveAuth({});
    expect(auth.kind).toBe('service');
    expect(warned.join('\n')).toMatch(/looks like a placeholder/);
  });

  it('stays quiet for an explicit --token and for a plain env token with no stored session', () => {
    storeConfig({ controlPlaneUrl: 'https://cp/api', bearerToken: 'sess-123' });
    resolveAuth({ token: 'svc-explicit' }); // typed intent — no nagging
    expect(warned).toEqual([]);

    storeConfig({ controlPlaneUrl: 'https://cp/api' }); // CI shape: env token, no session
    process.env.SUBSTRAT_SERVICE_TOKEN = 'svc-ci';
    resolveAuth({});
    expect(warned).toEqual([]);
  });

  it('sends the workspace header with a service token too (#417)', () => {
    storeConfig({ controlPlaneUrl: 'https://cp/api' });
    process.env.SUBSTRAT_SERVICE_TOKEN = 'svc-ci';
    const auth = resolveAuth({ tenant: 'acme-co' });
    expect(auth.header['x-substrat-tenant']).toBe('acme-co');
    expect(auth.as).toContain('acme-co');
  });
});
