import {
  SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR,
  SOURCE_PROCESS_CALLS_PER_INSTALL_PERSON_PER_HOUR,
  SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR,
  SOURCE_UPLOAD_STARTS_PER_INSTALL_PER_HOUR,
  SOURCE_UPLOAD_STARTS_PER_INSTALL_PERSON_PER_HOUR,
  SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectionRelayError, type SourceInstallCap } from '@substrat-run/control-plane-api';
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

const quota = (env: SourceReadCapEnv, name: string) => {
  const ns = env.MAIL_QUOTA;
  return ns?.get(ns.idFromName(name));
};

/**
 * A count read or written, or the refusal when it cannot be: as the typed-host count does, what it holds
 * back is a read a person or a job can ask for again.
 */
async function reliably<T>(call: (() => Promise<T>) | undefined): Promise<T> {
  const answer = call && (await call().catch(() => undefined));
  if (answer === undefined) throw new ConnectionRelayError('a read at the storage cannot be counted just now; nothing was read', 503);
  return answer;
}

/**
 * The relay's `installCap` for one path: the install's hour, looked at before the proof is redeemed and
 * counted once the person's share admitted the call (`SourceInstallCap`, which says what calls in flight
 * together can pass the line by).
 */
export function sourceReadInstallCap(env: SourceReadCapEnv, path: Path): SourceInstallCap {
  const at = (install: { tenantId: TenantId; vertical: string }) => quota(env, `source-${path}:${install.tenantId}:${install.vertical}`);
  return {
    hasRoom: async (install) => {
      const count = at(install);
      return (await reliably(count && (() => count.usedInWindow(HOUR_MS)))) < INSTALL_LINES[path];
    },
    count: async (install) => {
      const count = at(install);
      await reliably(count && (() => count.countInWindow(null, HOUR_MS)));
    },
  };
}

/**
 * The relay's `withinPersonCap` for one path: one person's share of the install's hour, whichever of
 * its scopes they read in, so a person in many scopes cannot use up the install's hour alone.
 */
export function sourceReadPersonCap(env: SourceReadCapEnv, path: Path) {
  return async (at: { tenantId: TenantId; vertical: string; person: string }): Promise<boolean> => {
    const count = quota(env, `source-${path}-person:${at.tenantId}:${at.vertical}:${at.person}`);
    return reliably(count && (() => count.countInWindow(PERSON_LINES[path], HOUR_MS)));
  };
}
