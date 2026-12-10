import { mkdirSync, writeFileSync } from 'node:fs';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
const d = import.meta.dirname; const c = d + '/wrangler.json';
writeFileSync(c, JSON.stringify({ name: 'p795', main: d + '/worker.ts', compatibility_date: '2026-07-01', compatibility_flags: ['nodejs_compat'],
 durable_objects: { bindings: [{ name: 'SCOPE', class_name: 'ScopeDO' }, { name: 'AUTH', class_name: 'IdentityDO' }, { name: 'SWEEPER', class_name: 'SweeperDO' }, { name: 'SOCK', class_name: 'SockDO' }] },
 migrations: [{ tag: 'v1', new_sqlite_classes: ['ScopeDO', 'IdentityDO', 'SweeperDO', 'SockDO'] }], vars: { PLATFORM_SECRET: 'local-probe', ROUTER_SECRET: 'local-probe' } }));
export default defineConfig({ root: d + '/..', plugins: [cloudflareTest({ wrangler: { configPath: c } })], test: { include: ['.probe795/*.test.ts'], testTimeout: 300000, fsModuleCache: false } as any });
