import {
  SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR,
  SOURCE_PROCESS_CALLS_PER_INSTALL_PERSON_PER_HOUR,
  SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR,
  SOURCE_UPLOAD_STARTS_PER_INSTALL_PER_HOUR,
  SOURCE_UPLOAD_STARTS_PER_INSTALL_PERSON_PER_HOUR,
  SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectionRelayError } from '@substrat-run/control-plane-api';
import type { MailQuotaDO } from './mail-quota.js';

/**
 * #4315 §4.14: the hourly caps on reads at a customer's own storage, per install (tenant, app) and per
 * person in it: read links on `/internal/connections/presign`, `process` calls on
 * `/internal/connections/process`, and upload starts on `/internal/connections/upload/start`. Each is its own count, on the quota object the typed-host count
 * also uses, under a name of its own.
 */
const HOUR_MS = 60 * 60_000;

export interface SourceReadCapEnv {
  MAIL_QUOTA?: DurableObjectNamespace<MailQuotaDO>;
}

type Path = 'link' | 'process' | 'upload';
const INSTALL_LINES = { link: SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR, process: SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR, upload: SOURCE_UPLOAD_STARTS_PER_INSTALL_PER_HOUR } as const;
const PERSON_LINES = {
  link: SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR,
  process: SOURCE_PROCESS_CALLS_PER_INSTALL_PERSON_PER_HOUR,
  upload: SOURCE_UPLOAD_STARTS_PER_INSTALL_PERSON_PER_HOUR,
} as const;

/**
 * One call counted on the named fixed window. A count that cannot be read refuses, as the typed-host
 * count does: what it holds back is a read a person or a job can ask for again.
 */
async function counted(env: SourceReadCapEnv, name: string, line: number): Promise<boolean> {
  const ns = env.MAIL_QUOTA;
  const within =
    ns &&
    (await ns
      .get(ns.idFromName(name))
      .countInWindow(line, HOUR_MS)
      .catch(() => undefined));
  if (within === undefined) throw new ConnectionRelayError('a read at the storage cannot be counted just now; nothing was read', 503);
  return within;
}

/** The relay's `withinInstallCap` for one path: the install's hour. */
export function sourceReadInstallCap(env: SourceReadCapEnv, path: Path) {
  return (install: { tenantId: TenantId; vertical: string }): Promise<boolean> =>
    counted(env, `source-${path}:${install.tenantId}:${install.vertical}`, INSTALL_LINES[path]);
}

/**
 * The relay's `withinPersonCap` for one path: one person's share of the install's hour, whichever of
 * its scopes they read in, so a person in many scopes cannot use up the install's hour alone.
 */
export function sourceReadPersonCap(env: SourceReadCapEnv, path: Path) {
  return (at: { tenantId: TenantId; vertical: string; person: string }): Promise<boolean> =>
    counted(env, `source-${path}-person:${at.tenantId}:${at.vertical}:${at.person}`, PERSON_LINES[path]);
}
