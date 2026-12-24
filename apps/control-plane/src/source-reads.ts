import { SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR, SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR, type TenantId } from '@substrat-run/contracts';
import { ConnectionRelayError } from '@substrat-run/control-plane-api';
import type { MailQuotaDO } from './mail-quota.js';

/**
 * #4315 §4.14: the hourly caps on reads at a customer's own storage, per install (tenant, app): read
 * links on `/internal/connections/presign`, `process` calls on `/internal/connections/process`. Each is
 * its own count, on the quota object the typed-host count also uses, under a name of its own.
 */
const HOUR_MS = 60 * 60_000;

export interface SourceReadCapEnv {
  MAIL_QUOTA?: DurableObjectNamespace<MailQuotaDO>;
}

const LINES = { link: SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR, process: SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR } as const;

/**
 * The relay's `withinInstallCap` for one path. A count that cannot be read refuses, as the typed-host
 * count does: what it holds back is a read a person or a job can ask for again.
 */
export function sourceReadInstallCap(env: SourceReadCapEnv, path: keyof typeof LINES) {
  return async (install: { tenantId: TenantId; vertical: string }): Promise<boolean> => {
    const ns = env.MAIL_QUOTA;
    const counted =
      ns &&
      (await ns
        .get(ns.idFromName(`source-${path}:${install.tenantId}:${install.vertical}`))
        .countInWindow(LINES[path], HOUR_MS)
        .catch(() => undefined));
    if (counted === undefined) throw new ConnectionRelayError('a read at the storage cannot be counted just now; nothing was read', 503);
    return counted;
  };
}
