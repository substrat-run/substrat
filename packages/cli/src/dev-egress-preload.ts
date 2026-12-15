/**
 * Installed by `substrat dev` in the project's process tree: holds the app's own `fetch` to its
 * declared hosts (D-93 Q1). The dev script's tree is mostly tools (the package manager, a bundler, a
 * process runner), whose calls are not the app's, so only a process that runs a file of the project
 * itself is held. An app a tool runs inside its own process is not; `substrat serve` holds that one.
 */
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { DEV_EGRESS_ENV } from './dev-env.js';
import type { LocalOutbound } from './local-egress.js';

/** Whether `entry`, a process's main file, is the project's own code and not a package it installed. */
export function isProjectEntry(entry: string | undefined, project: string): boolean {
  if (entry === undefined || entry.split(sep).includes('node_modules')) return false;
  let path: string;
  try {
    path = relative(realpathSync(project), realpathSync(entry));
  } catch {
    return false;
  }
  return path !== '' && !isAbsolute(path) && !path.split(sep).some((part) => part === '..' || part === 'node_modules');
}

const handed = process.env[DEV_EGRESS_ENV];
if (handed !== undefined) {
  const { project, outbound } = JSON.parse(handed) as { project: string; outbound: LocalOutbound };
  if (isProjectEntry(process.argv[1], project)) {
    const { heldFetch, refusalNotice } = await import('./local-egress.js');
    const held = heldFetch(
      globalThis.fetch.bind(globalThis),
      outbound,
      () => process.env.OIDC_ISSUER,
      refusalNotice((line) => process.stderr.write(`[substrat dev] ${line}\n`)),
    );
    Object.assign(globalThis, { fetch: held });
  }
}
