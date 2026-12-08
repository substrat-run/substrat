#!/usr/bin/env node
/**
 * Run the dev issuer as its own process — the entrypoint a vertical's `dev` script starts
 * alongside its API and web servers.
 *
 *   tsx src/cli.ts --personas ../../demos/todo/src/personas.ts --port 8879
 *
 * `--personas` names a module exporting `PERSONAS: DevPersona[]`. Pointing it at the
 * vertical's own file is deliberate: the issuer's cast and the identity links the vertical
 * seeds are then the same array, and cannot drift.
 *
 * `--delegations` (optional, #3161) names a module exporting `DELEGATIONS: DevDelegation[]`,
 * the grants the peer token exchange reads — for a master app that calls its plugin as the
 * signed-in person. Without it the issuer is started exactly as before, and every exchange is
 * refused. The same module may export `MCP_RESOURCES: DevMcpResource[]`, which app each MCP
 * resource is, for the person exchange (#3360) that `--person-exchange` switches on; without the
 * flag that exchange is refused, as the hosted one is with its setting off.
 */
import { serve } from '@hono/node-server';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createDevIssuer, type DevDelegation, type DevMcpResource } from './issuer.js';
import type { DevPersona } from './personas.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith(`--${name}=`));
  return inline?.slice(name.length + 3);
}

const personasArg = arg('personas');
if (!personasArg) {
  console.error('substrat-dev-issuer: --personas <module exporting PERSONAS> is required');
  process.exit(1);
}

const modUrl = pathToFileURL(resolve(process.cwd(), personasArg)).href;
const mod = (await import(modUrl)) as { PERSONAS?: DevPersona[]; default?: DevPersona[] };
const personas = mod.PERSONAS ?? mod.default;
if (!Array.isArray(personas) || personas.length === 0) {
  console.error(`substrat-dev-issuer: ${personasArg} exports no non-empty PERSONAS array`);
  process.exit(1);
}

const delegationsArg = arg('delegations');
let delegations: DevDelegation[] | undefined;
let mcpResources: DevMcpResource[] | undefined;
if (delegationsArg) {
  const url = pathToFileURL(resolve(process.cwd(), delegationsArg)).href;
  const mod = (await import(url)) as { DELEGATIONS?: unknown; MCP_RESOURCES?: unknown };
  if (!Array.isArray(mod.DELEGATIONS)) {
    console.error(`substrat-dev-issuer: ${delegationsArg} exports no DELEGATIONS array`);
    process.exit(1);
  }
  delegations = mod.DELEGATIONS as DevDelegation[];
  if (mod.MCP_RESOURCES !== undefined) {
    if (!Array.isArray(mod.MCP_RESOURCES)) {
      console.error(`substrat-dev-issuer: ${delegationsArg} exports MCP_RESOURCES that is not an array`);
      process.exit(1);
    }
    mcpResources = mod.MCP_RESOURCES as DevMcpResource[];
  }
}
const personExchange = process.argv.includes('--person-exchange');

const port = Number(arg('port') ?? process.env.ISSUER_PORT ?? 8879);
serve({
  fetch: createDevIssuer({
    personas,
    ...(delegations ? { delegations } : {}),
    ...(mcpResources ? { mcpResources } : {}),
    ...(personExchange ? { personExchange } : {}),
  }).fetch,
  port,
});

console.log(
  [
    '',
    '  substrat · dev issuer — OIDC, no passwords',
    '  ' + '─'.repeat(52),
    `      issuer                http://localhost:${port}`,
    `      discovery             http://localhost:${port}/.well-known/openid-configuration`,
    '  ' + '─'.repeat(52),
    `    cast   ${personas.map((p) => p.sub).join(', ')}`,
    ...(delegations ? [`    grants ${delegations.map((d) => `${d.actor} → ${d.host}`).join(', ') || 'none'}`] : []),
    ...(personExchange ? ['    person exchange on (#3360)'] : []),
    '    note   dev only — the signing key is checked in and public',
    '',
  ].join('\n'),
);
