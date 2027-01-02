/**
 * D-84 (docs/rfc/plugin-inside-the-host.md): what a plugin's release carries so that it can run inside its host
 * app. `substrat.plugin: { "inside": true, "roles": { "<host role>": ["<own role>"] } }` in package.json asks for
 * it, and `buildRelease` then adds two Text modules: the scope facet `bundleScopeFacet` packages from the versions
 * the app pins, and its facts. The release is otherwise the one it was, and runs as an app of its own as before.
 *
 * What is refused here is refused for what the packaged module could not do, or would do differently from the app
 * of its own. The release itself is judged by contracts' `pluginInsideProblems`, as the control plane judges it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PLATFORM_FEATURE_PLUGIN_INSIDE,
  PLATFORM_FEATURES_HEADER,
  PLATFORM_PLUGIN_FACET_MODULE,
  PLATFORM_PLUGIN_FACTS_MODULE,
  pluginFactsOf,
  pluginInsideDeclaration,
  pluginInsideProblems,
  type PluginInsideDeclaration,
  type PluginRelease,
} from '@substrat-run/contracts';
import { importBundledAsData, planeSupplies, resolveFromApp } from './push.js';
import { planeFor } from './plane.js';
import { bundleScopeFacet } from './scope-facet.js';

const refusal = (dir: string, problems: readonly string[]) =>
  new Error(`${basename(resolve(dir))} declares substrat.plugin, and its release cannot carry the plugin for inside its host:\n${problems.map((p) => `  - ${p}`).join('\n')}`);

/** `substrat.plugin` of the app at `dir`, or null where it declares none. A declaration it cannot read is refused. */
export function declaredPluginInside(dir: string): PluginInsideDeclaration | null {
  const pkgPath = join(resolve(dir), 'package.json');
  if (!existsSync(pkgPath)) return null;
  const declared = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { plugin?: unknown } }).substrat?.plugin;
  if (declared === undefined) return null;
  const read = pluginInsideDeclaration.safeParse(declared);
  if (read.success) return read.data;
  throw new Error(
    `package.json \`substrat.plugin\` is not a declaration a push can carry:\n` +
      `${read.error.issues.map((i) => `  - ${['substrat.plugin', ...i.path].join('.')}: ${i.message}`).join('\n')}\n` +
      `  Write: "plugin": { "inside": true, "roles": { "<a role of the host>": ["<a role of this app>"] } }`,
  );
}

/** Refuse, before anything is uploaded, a plane that would store the two modules without judging them. */
export async function assertPlaneTakesPluginInside(opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string }): Promise<void> {
  const res = await planeFor(opts.controlPlaneUrl, opts.authHeader).request(`/verticals/${encodeURIComponent(opts.slug)}/versions?limit=1`, { method: 'GET' });
  await res.body?.cancel();
  if (planeSupplies(res.headers, PLATFORM_FEATURE_PLUGIN_INSIDE)) return;
  throw new Error(
    `substrat.plugin asks for a release that can run inside its host app, and the control plane at ${opts.controlPlaneUrl} does not say it takes ` +
      `one (no '${PLATFORM_FEATURE_PLUGIN_INSIDE}' in its ${PLATFORM_FEATURES_HEADER} header).\n\n` +
      '  Remove substrat.plugin and push again, or push once the platform is updated. As an app of its own it runs the same either way.',
  );
}

/**
 * Where the app's own door maps the same roles in code (`rolesFromMaster`, which its generated entry calls), the
 * declared map says the same, or a person would hold one thing here and another inside the host. Asked with each
 * declared role, with all of them, and with none: a role only the code knows is beyond it.
 */
async function roleMapProblems(dir: string, roles: PluginInsideDeclaration['roles']): Promise<string[]> {
  const entry = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { substrat: { permissions: string } }).substrat.permissions;
  const { rolesFromMaster } = await importBundledAsData<{ rolesFromMaster?: unknown }>(dir, 'plugin-roles', `export * from ${JSON.stringify(resolve(dir, entry))};\n`);
  if (typeof rolesFromMaster !== 'function') return [];
  const asked = [[], ...Object.keys(roles).map((r) => [r]), Object.keys(roles)];
  const said = (keys: readonly unknown[]) => JSON.stringify([...new Set(keys)].sort());
  return asked.flatMap((host) => {
    const inCode: unknown = (rolesFromMaster as (roles: readonly string[]) => unknown)(host);
    const declared = host.flatMap((r) => roles[r as keyof typeof roles] ?? []);
    return Array.isArray(inCode) && said(inCode) === said(declared)
      ? []
      : [`for the host's roles [${host.join(', ')}], substrat.plugin.roles gives [${declared.join(', ')}] and ${entry}'s rolesFromMaster gives ${JSON.stringify(inCode)}: make them the same`];
  });
}

/** The protocol the packaged facet speaks: what the contracts beside the app's own adapter-cloudflare say, never this CLI's. */
async function pinnedPluginProtocol(dir: string): Promise<number | null> {
  const adapter = await resolveFromApp(dir, '@substrat-run/adapter-cloudflare');
  const contracts = adapter && (await resolveFromApp(dirname(adapter), '@substrat-run/contracts'));
  if (!contracts) return null;
  const { PLUGIN_FACET_PROTOCOL } = (await import(/* @vite-ignore */ pathToFileURL(contracts).href)) as { PLUGIN_FACET_PROTOCOL?: unknown };
  return typeof PLUGIN_FACET_PROTOCOL === 'number' ? PLUGIN_FACET_PROTOCOL : null;
}

/** What needs no packaging, so `push --check` refuses it too. */
export async function assertPluginInside(dir: string, declared: PluginInsideDeclaration): Promise<number> {
  const problems = await roleMapProblems(resolve(dir), declared.roles);
  const protocol = await pinnedPluginProtocol(resolve(dir));
  if (protocol === null) problems.push('the @substrat-run/adapter-cloudflare it pins predates plugins inside a host app: update it');
  if (protocol === null || problems.length > 0) throw refusal(dir, problems);
  return protocol;
}

/** The release's two modules for the plugin inside its host, or a refusal naming everything wrong. */
export async function pluginInsideModules(
  dirArg: string,
  declared: PluginInsideDeclaration,
  release: PluginRelease,
): Promise<{ name: string; content: Uint8Array; type: string }[]> {
  const dir = resolve(dirArg);
  const facts = pluginFactsOf(release, declared.roles, await assertPluginInside(dir, declared));
  // Less the module the packaging renders, which is no file.
  let own: string[] = [];
  const facet = new TextEncoder().encode(await bundleScopeFacet(dir, (files) => (own = files.filter((f) => existsSync(join(dir, f))))));
  const problems = pluginInsideProblems(release, facts, facet.byteLength);
  // The object in front of a plugin answers no profile read yet, so the call would fail for a person. The app's own
  // files only: a package it composes is not read.
  for (const file of own) {
    if (/\bpersonProfile\b/.test(readFileSync(join(dir, file), 'utf8'))) problems.push(`${file} reads a person's profile (ctx.personProfile), which a plugin inside its host cannot do yet`);
  }
  if (problems.length > 0) throw refusal(dir, problems);
  return [
    { name: PLATFORM_PLUGIN_FACET_MODULE, content: facet, type: 'text/plain' },
    { name: PLATFORM_PLUGIN_FACTS_MODULE, content: new TextEncoder().encode(JSON.stringify(facts)), type: 'text/plain' },
  ];
}
