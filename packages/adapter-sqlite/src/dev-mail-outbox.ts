/**
 * The local stand-in for the platform's `send-email` drain: every mail a dev server's scopes
 * queue is written to a folder as an `.eml` file, and one line names the file.
 *
 * A vertical sends mail as a platform intent (`requestEmail`, #2102): a row its operation writes,
 * which the platform's drain delivers once the operation has committed. A hosted worker raises a
 * flag when an invoke requested something (`kickFlags`) and the router has the drain act within
 * seconds. A local dev server has no platform behind it, so the row sat `pending` forever: an
 * invitation queued by an admin went nowhere, said so nowhere, and could not be read by the person
 * testing it. Five of five CRM-shaped eval builds hit it (#3017).
 *
 * The same two moves, locally. `kick(node)` is the stub options a dev server spreads into
 * `getScope`, as the worker spreads `kickFlags`: after an invoke that requested something
 * commits, that scope is drained. `drain()` reads every scope's queue, for what a previous run
 * left pending. Each `send-email` is written, then settled `done` with the `email.sent` event the
 * platform's handler writes, so the vertical's timeline reads as it would hosted; any other kind
 * of intent is left for a platform this process does not have.
 *
 * Not a mail server and not a sender: nothing leaves the machine. It does not ask whether the
 * vertical holds the `emailSender` grant, which a hosted send needs (`sendsEmail` in
 * package.json), so a send that works here can still be refused when hosted.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SEND_EMAIL_KIND,
  isPlatformRequest,
  outboxMailFileName,
  outboxMailOf,
  outboxMailSettlement,
  sendEmailRequest,
  type PlatformActorId,
  type PlatformRequest,
  type ScopeId,
  type SendEmailRequest,
  type TenantId,
} from '@substrat-run/contracts';
import type { HostAdmin, ScopeHost, ScopeStubOptions } from '@substrat-run/kernel';

/** The environment variable that moves the outbox; unset, it is `<dataDir>/outbox`. */
export const MAIL_OUTBOX_ENV = 'MAIL_OUTBOX_DIR';

export interface DevMailOutboxOptions {
  /** The dev server's data directory. The outbox is `$MAIL_OUTBOX_DIR`, else `<dataDir>/outbox`. */
  dataDir: string;
  /** The local platform actor `drain()` lists scopes as. */
  actor: PlatformActorId;
  /** Overrides both the variable and the default. */
  dir?: string;
  /** Where the one line per mail goes. Default `console.log`. */
  log?: (line: string) => void;
}

/** A scope, as a dev server's caller resolves one. */
export interface OutboxNode {
  tenantId: TenantId;
  scopeId: ScopeId;
}

export interface DevMailOutbox {
  /** The folder mail is written to. */
  readonly dir: string;
  /**
   * Stub options for `getScope`: drain `node` once an invoke that requested something commits.
   * Spread them beside the caller's own, as a worker spreads `kickFlags`.
   */
  kick(node: OutboxNode): Pick<ScopeStubOptions, 'onPlatformRequests'>;
  /** Write every pending mail in `node`, or in every active scope; resolves to the files written. */
  drain(node?: OutboxNode): Promise<string[]>;
}

type OutboxHost = Pick<ScopeHost, 'listPlatformRequests' | 'settlePlatformRequest'> & {
  readonly admin: Pick<HostAdmin, 'listScopes'>;
};

export function devMailOutbox(host: OutboxHost, options: DevMailOutboxOptions): DevMailOutbox {
  const dir = options.dir ?? process.env[MAIL_OUTBOX_ENV] ?? join(options.dataDir, 'outbox');
  const log = options.log ?? ((line: string) => console.log(line));

  /** Write one mail and settle it; the file name. A rewrite of the same request is the same file. */
  const deliver = async (node: OutboxNode, entry: PlatformRequest, mail: SendEmailRequest): Promise<string> => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, outboxMailFileName(entry));
    writeFileSync(file, outboxMailOf(entry, mail, node));
    await host.settlePlatformRequest(node.tenantId, node.scopeId, entry.id, outboxMailSettlement(entry, mail, file));
    log(`mail to ${mail.to}, "${mail.subject}": ${file}`);
    return file;
  };

  const drainScope = async (node: OutboxNode): Promise<string[]> => {
    const written: string[] = [];
    const failed: string[] = [];
    for (const entry of await host.listPlatformRequests(node.tenantId, node.scopeId)) {
      // A row that did not decode is the platform drain's to refuse; nothing here acts on it.
      if (!isPlatformRequest(entry) || entry.kind !== SEND_EMAIL_KIND || entry.decodeError !== undefined) continue;
      const parsed = sendEmailRequest.safeParse(entry.payload);
      if (!parsed.success) continue;
      // One mail that cannot be written or settled stays queued for the next drain, and does not
      // hold back the mail behind it.
      try {
        written.push(await deliver(node, entry, parsed.data));
      } catch (err) {
        failed.push(entry.id);
        log(`mail outbox: could not write ${entry.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failed.length > 0) throw new Error(`mail outbox: ${failed.length} mail(s) left queued: ${failed.join(', ')}`);
    return written;
  };

  // One drain per scope at a time: a kick that lands while one runs waits for it, and is not lost.
  const running = new Map<string, Promise<string[]>>();
  const serialised = (node: OutboxNode): Promise<string[]> => {
    const key = `${node.tenantId}/${node.scopeId}`;
    const next = (running.get(key) ?? Promise.resolve([])).catch(() => []).then(() => drainScope(node));
    running.set(key, next);
    const settled = () => {
      if (running.get(key) === next) running.delete(key);
    };
    next.then(settled, settled);
    return next;
  };

  return {
    dir,
    kick: (node) => ({
      onPlatformRequests: () => {
        serialised(node).catch((err: unknown) =>
          log(`mail outbox: could not drain ${node.tenantId}/${node.scopeId}: ${err instanceof Error ? err.message : String(err)}`),
        );
      },
    }),
    async drain(node) {
      if (node) return serialised(node);
      const scopes = await host.admin.listScopes(options.actor, { status: ['active'] });
      const written: string[] = [];
      for (const scope of scopes) written.push(...(await serialised({ tenantId: scope.tenantId, scopeId: scope.id })));
      return written;
    },
  };
}
