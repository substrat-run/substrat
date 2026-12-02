/**
 * The event-contract checkpoint (#3488, the contract half of #3367): each vertical's AsyncAPI 3
 * document, rendered from its registered modules into a checked-in `<vertical>/asyncapi.json`. CI
 * re-emits with `--check` and fails on drift, so a changed ordering key, time to live or repeat-safe
 * declaration (K-74) — or an event sent or received — cannot merge without appearing in the PR diff.
 *
 * Discovery is `lint:permissions`'s: every package under demos/ and apps/ whose package.json names
 * `substrat.permissions`, a module exporting `permissions` (a `definePermissions(...)` result). Its
 * `modules` are what the host registers, engines included, so an engine's events are in the contract
 * of every vertical that composes it. The document itself is `deliveryContractOf` in the kernel.
 *
 * Each message's payload (#3651) comes from the registered modules' operation declarations, read back
 * off their bound `operations` and converted by `eventPayloadSchemasOf` — the conversion `model.json`'s
 * exported payloads go through — so the two artifacts cannot disagree. An event a module emits from
 * code states its payload in the registration's `emittedPayloads` (#3367), converted the same way. A
 * message no declaration states says so in the document.
 *
 * Deterministic by construction: the document is a pure function of the manifests. Its version is the
 * vertical's own manifest version, never the package's, so a release does not move it.
 *
 * Exit codes follow boundary-lint's: 0 = fine, 1 = drift, 2 = the tool could not do its job. Needs the
 * build: it imports the verticals, which import the engines' built packages.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from './repo-path.mjs';
import { declaredPayloadsOf, deliveryContractOf, type ContractManifest } from '../packages/kernel/src/delivery-contract.ts';
import type { EmittedPayload } from '../packages/kernel/src/scope-host.ts';

const root = repoRoot(import.meta.url);
const check = process.argv.slice(2).includes('--check');

function cannot(message: string): never {
  console.error(`asyncapi-emit: ${message}\n`);
  process.exit(2);
}

interface Vertical {
  rel: string;
  dir: string;
  entry: string;
  name: string;
}

const verticals: Vertical[] = [];
for (const group of ['demos', 'apps']) {
  const groupDir = join(root, group);
  if (!existsSync(groupDir)) continue;
  for (const n of readdirSync(groupDir).sort()) {
    const dir = join(groupDir, n);
    const pkgPath = join(dir, 'package.json');
    if (!statSync(dir).isDirectory() || !existsSync(pkgPath)) continue;
    let pkg: { name?: string; substrat?: { permissions?: unknown } };
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as typeof pkg;
    } catch (e) {
      cannot(`${group}/${n}/package.json is not valid JSON: ${(e as Error).message}`);
    }
    const entry = pkg.substrat?.permissions;
    if (entry === undefined) continue;
    if (typeof entry !== 'string' || entry.trim() === '') {
      cannot(`${group}/${n} declares \`substrat.permissions\` as ${JSON.stringify(entry)}, not a path (lint:permissions says more).`);
    }
    verticals.push({ rel: `${group}/${n}`, dir, entry, name: pkg.name ?? `${group}/${n}` });
  }
}
if (verticals.length === 0) cannot('no package under demos/ or apps/ declares substrat.permissions.');

const drifted: string[] = [];
for (const v of verticals) {
  const mod = (await import(pathToFileURL(join(v.dir, v.entry)).href)) as {
    permissions?: { modules?: readonly { manifest: ContractManifest; operations?: unknown; emittedPayloads?: readonly EmittedPayload[]; receivedPayloads?: readonly EmittedPayload[] }[] };
  };
  const registered = mod.permissions?.modules;
  if (!Array.isArray(registered)) {
    cannot(`${v.rel}/${v.entry} exports no \`permissions.modules\`, so there is nothing to render its event contract from.`);
  }
  // A surface that registers no module (an issuer, not a vertical) sends and receives nothing.
  if (registered.length === 0) continue;
  const modules = registered.map((m) => m.manifest);
  const own = modules.find((m) => m.id === v.name);
  if (!own) {
    cannot(
      `${v.rel}: no registered module has the package's name (${v.name}), so the contract has no version of its own.\n` +
        `  Remedy: the vertical's own manifest id is its package name, as demos/todo's is.`,
    );
  }
  const payloads = declaredPayloadsOf(registered);
  const text = `${JSON.stringify(deliveryContractOf({ title: v.name, version: own.version, modules, payloads }), null, 2)}\n`;
  const file = join(v.dir, 'asyncapi.json');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (current === text) continue;
  if (check) drifted.push(`${v.rel}/asyncapi.json`);
  else {
    writeFileSync(file, text);
    console.log(`asyncapi-emit: wrote ${v.rel}/asyncapi.json`);
  }
}

if (drifted.length) {
  console.error(
    `asyncapi-emit: out of date — ${drifted.join(', ')}.\n` +
      '  A declared event, its payload or its delivery policy changed. Run `pnpm lint:asyncapi` and commit the result,\n' +
      '  so the change appears in the PR diff.\n',
  );
  process.exit(1);
}
console.log(`asyncapi-emit: the event contracts of ${verticals.length} packages ${check ? 'up to date' : 'rendered'}.`);
