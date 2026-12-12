#!/usr/bin/env tsx
/**
 * The wire envelope's Ed25519 keys (RFC wire-signing §6, K-58): the store-keys commands over the
 * wire's two issuers. Runbook: secrets/wire-keys.md.
 *
 *   pnpm wire-keys generate --issuer router|platform --out <path outside the work tree>
 *   pnpm wire-keys generate --issuer router|platform --stdout [--yes-print-to-terminal]
 *   pnpm wire-keys doctor [--env prod|test|dev] [--file <env file>] [--key-file <path>]...
 *   pnpm wire-keys rotate --issuer router|platform [--env …] [--file …] [--key-file <path>]... [--drop <kid>]
 *   pnpm wire-keys version2-preflight [--mcp-line] <page.json>...
 *
 * The router signs issuer `router` with WIRE_ROUTER_KEY and the control plane issuer `platform`
 * with WIRE_PLATFORM_KEY. A deployment holds only the public lists (WIRE_ROUTER_PUBLIC_KEYS,
 * WIRE_PLATFORM_PUBLIC_KEYS), each the key in use and a standby. Every judgement, and every rule
 * about where a private key may be written, is `tools/store-keys.mts`'s.
 *
 * `version2-preflight` is the wire's alone (K-66, #3372): the readiness report's pages, saved one file
 * each in the order they were read, folded by `wireVersion2Preflight` into one fail-closed answer to
 * whether a router and control plane that sign only version 2 (W9) may be deployed. It reads only the
 * files it is named: no network, no setting, no key. Exit 0 recommends the deploy, 1 holds (each reason
 * printed), 2 is a misuse. With `--mcp-line` it answers for the MCP line's caller row instead (#4159),
 * which such a router names on every line delivery: the same fold over the report's `mcpLineCaller`
 * blockers, which hold every version 2 blocker too.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wireReadinessPageOf, wireVersion2Preflight, type WirePageFailure, type WirePreflightGate } from '../packages/control-plane-api/src/wire-version2-preflight.ts';
import { main, WIRE_FAMILY, type GenerateIo } from './store-keys.mts';

/** The pages in `paths`, in order; a file that cannot be read or parsed is a page that failed. */
function pagesFrom(paths: readonly string[], gate: WirePreflightGate) {
  return paths.map((path) => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      return { failed: `${path}: cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})` } satisfies WirePageFailure;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return { failed: `${path}: not JSON` } satisfies WirePageFailure;
    }
    const page = wireReadinessPageOf(value, gate);
    return 'failed' in page ? { failed: `${path}: ${page.failed}` } : page;
  });
}

/** `version2-preflight`: fold the named pages; print the answer and every reason to hold. */
export function version2Preflight(args: readonly string[], io: GenerateIo): number {
  const gate: WirePreflightGate = args[0] === '--mcp-line' ? 'mcpLineCaller' : 'version2';
  const paths = gate === 'mcpLineCaller' ? args.slice(1) : args;
  if (paths.length === 0 || paths.some((p) => p.startsWith('--'))) {
    io.stderr.write('usage: pnpm wire-keys version2-preflight [--mcp-line] <page.json>... (every page of one readiness walk, in order)\n');
    return 2;
  }
  const pages = pagesFrom(paths, gate);
  for (const page of pages) if ('failed' in page) io.stderr.write(`  ✗ ${page.failed}\n`);
  const answer = wireVersion2Preflight(pages, gate);
  if (answer.recommend === 'activate') {
    io.stdout.write(
      gate === 'mcpLineCaller'
        ? `activate: ${answer.pages} page(s), ${answer.scripts} script(s), every one admitting the MCP line's caller row, confirmed by the walk begun ${answer.confirmedAt}.\n` +
            'As of the records: deploy a router that names the MCP line caller (W9) only right after this.\n'
        : `activate: ${answer.pages} page(s), ${answer.scripts} script(s), every one verifying version 2, confirmed by the walk begun ${answer.confirmedAt}.\n` +
            'As of the records: deploy a router and control plane that sign only version 2 (W9) only right after this.\n',
    );
    return 0;
  }
  io.stdout.write(`hold: ${answer.reasons.length} reason(s)\n${answer.reasons.map((r) => `  ✗ ${r}`).join('\n')}\n`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const io = { stdout: process.stdout, stderr: process.stderr };
  const [command, ...rest] = process.argv.slice(2);
  process.exitCode = command === 'version2-preflight' ? version2Preflight(rest, io) : await main(process.argv.slice(2), io, WIRE_FAMILY);
}
