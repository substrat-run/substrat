import {
  SOURCE_CREDENTIAL_GENERATION_KEY,
  bindOptionsEqual,
  credentialGenerationOf,
  sourceBindingModeKey,
  sourceUploadPendingKey,
  storedSourceBindingMode,
  storedSourceUploadConsumed,
  storedSourceUploadPending,
  type Connection,
  type ConnectionId,
  type PlatformActorId,
  type ScopeId,
  type SourceUploadPendingInput,
  type TenantId,
  type VerticalConnectorBinding,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { setSourceBindingMode, type SourceBindingModeOptions } from './source-binding-mode.js';
import { claimStateLease, releaseStateLease } from './vertical-connectors.js';

/**
 * #4315 (A2): a person's choice on the platform's credential form for a folder not bound yet in the scope.
 *
 * The form writes it after the request is settled, on the connection its store wrote and only while that
 * connection has no binding in the scope ({@link writeSourceUploadPending}); the page shown right after takes it
 * back ({@link withdrawSourceUploadPending}); the scope's first bind consumes it, under the bind's state lease, and
 * opens the folder for uploads only when every condition {@link adoptSourceUploadPending} names holds.
 */

type Of = { tenantId: TenantId; connectionId: ConnectionId; scopeId: ScopeId };

/** Write (or, with `null`, clear) the pending choice of one connection in one scope: every submit replaces it. */
export async function writeSourceUploadPending(host: ScopeHost, of: Of, value: SourceUploadPendingInput | null): Promise<void> {
  await host.admin.putConnectorState(of.connectionId, sourceUploadPendingKey(of.scopeId), value === null ? null : storedSourceUploadPending.parse(value), {
    tenantId: of.tenantId,
  });
}

/**
 * What the page after a submit's "Do not allow uploads" came to. It only ever narrows, and says only what it read back
 * or wrote:
 * - `cleared`: the choice was still waiting for the bind, and is gone; the folder will be connected read only.
 * - `stopped`: the bind had opened the folder with this request's choice and nothing has changed it since; it was set
 *   back to read through the mode door.
 * - `allowed`: the app may upload, and not because of this request's choice (or no choice of it was found), so nothing
 *   was changed here.
 * - `read`: the folder is connected and read only.
 * - `nothing`: no choice of this request is waiting and the folder is not connected; nothing to say about uploads.
 * - `busy`: the scope's state lease is taken (the app is connecting the folder, or a sweep is running); nothing was
 *   read or changed, and the person may press again.
 * - `failed`: the folder's mode could not be read or set just now, or the bind adopted the choice and did not record
 *   that it opened the folder.
 */
export type SourceUploadWithdrawal = 'cleared' | 'stopped' | 'allowed' | 'read' | 'nothing' | 'busy' | 'failed';

/**
 * Take back the choice the request `requestId` made in `scopeId`, on whichever of the app's connections holds it. Only
 * ever narrows, so the page's pairing is all it needs. A waiting choice is cleared by compare-and-set on the value read,
 * so a later submit's choice is never cleared by an earlier page. A choice a bind adopted sets the folder back to read
 * through the mode door, attributed to the person who chose it, only while the folder's mode row is still the one the
 * adoption wrote (`opened`); any later write of the row was somebody's later choice, and is left as it is.
 */
export async function withdrawSourceUploadPending(
  host: ScopeHost,
  actor: PlatformActorId,
  modes: SourceBindingModeOptions,
  of: { tenantId: TenantId; vertical: string; scopeId: ScopeId; requestId: string },
): Promise<SourceUploadWithdrawal> {
  const key = sourceUploadPendingKey(of.scopeId);
  const at = { tenantId: of.tenantId };
  /** The folder's mode as the relay reads it, or `null` when this connection has no binding in the scope. */
  const modeOf = async (connection: Connection) => {
    const prepared = await modes.uploader(connection, of.scopeId);
    return prepared.ok ? { mode: prepared.mode, boundAt: prepared.binding.boundAt } : null;
  };
  /** This request's row on `connection`: its waiting choice, or what the scope's first bind made of it. */
  const ofThisRequest = (held: unknown) => {
    const waiting = storedSourceUploadPending.safeParse(held);
    if (waiting.success) return waiting.data.requestId === of.requestId ? { waiting: true as const } : null;
    const consumed = storedSourceUploadConsumed.safeParse(held);
    return consumed.success && consumed.data.requestId === of.requestId ? { waiting: false as const, consumed: consumed.data } : null;
  };
  /**
   * Read, decide and write under the scope's state lease, the one the bind holds from before it reads whether the scope
   * was bound until its adoption has written the mode and `opened` (207). So the take-back is never between those
   * steps: a page that says `read` is not followed by the folder opening, and one that says `allowed` is not this
   * request's opening. Taken by the bind, a sweep or a sync, it answers `busy`, and the person presses again.
   */
  const decide = async (connection: Connection): Promise<SourceUploadWithdrawal> => {
    const leaseDeps = { host, now: () => new Date(modes.now()).toISOString() };
    const lease = await claimStateLease(leaseDeps, connection, of.scopeId);
    if (lease === null) return 'busy';
    try {
      const held = await host.admin.getConnectorState(connection.id, key, at);
      const mine = ofThisRequest(held);
      if (mine === null) return 'nothing';
      if (mine.waiting) {
        if (await host.admin.swapConnectorState(connection.id, key, held, null, at)) return 'cleared';
        // A later submit replaced it in between (a bind cannot, while the lease is this call's).
        return ofThisRequest(await host.admin.getConnectorState(connection.id, key, at)) === null ? 'nothing' : 'failed';
      }
      const now = await modeOf(connection);
      const { adopted, opened } = mine.consumed;
      // Adopted with no record of the opening: the adoption did not finish under its lease. Nothing true to say.
      if (adopted && !opened) return 'failed';
      if (now === null) return 'nothing';
      if (now.mode === 'read') return 'read';
      if (!opened || opened.boundAt !== now.boundAt) return 'allowed';
      const row = storedSourceBindingMode.safeParse(await host.admin.getConnectorState(connection.id, sourceBindingModeKey(of.scopeId), at));
      if (!row.success || row.data.mode !== 'read-write' || row.data.boundAt !== opened.boundAt || row.data.setAt !== opened.setAt) return 'allowed';
      await setSourceBindingMode(
        host,
        actor,
        { tenantId: of.tenantId, scopeId: of.scopeId, connectionId: connection.id, mode: 'read', changedBy: mine.consumed.chosenBy, boundAt: opened.boundAt },
        modes,
      );
      return 'stopped';
    } finally {
      await releaseStateLease(leaseDeps, connection, of.scopeId, lease);
    }
  };
  try {
    const connections = await host.admin.listConnections(actor, { tenantId: of.tenantId, vertical: of.vertical });
    for (const connection of connections) {
      if (ofThisRequest(await host.admin.getConnectorState(connection.id, key, at)) !== null) return await decide(connection);
    }
    // No choice of this request anywhere (taken back already, or replaced by a later submit): say what the folder is.
    let read = false;
    for (const connection of connections) {
      const now = await modeOf(connection);
      if (now?.mode === 'read-write') return 'allowed';
      if (now) read = true;
    }
    return read ? 'read' : 'nothing';
  } catch {
    return 'failed';
  }
}

/** Why a pending choice consumed by a bind was not adopted; `adopted` when it was. Logged, never shown to the app. */
export type SourceUploadAdoption = 'none' | 'adopted' | 'expired' | 'not-new' | 'rotated' | 'options' | 'unreadable' | 'refused';

/**
 * Consume the scope's pending choice at a bind, and adopt it as the folder's mode when all hold:
 * - the bind came before `adoptBefore`;
 * - the connection had no binding in the scope before this bind (`wasBound`, read under the bind's lease);
 * - the connection still holds the credential generation the submit wrote (C3);
 * - the options the app sent the bind (`binding.declared`) AND the options the connector stored (`binding.options`)
 *   are both canonically `bindOptions` (A2-1): a connector whose `bind` rewrites them never adopts.
 * It is consumed by a compare-and-set to what this bind made of it ({@link storedSourceUploadConsumed}), so of two binds
 * only one consumes it (A2-4), and the choosing request's page can tell what happened. The mode is written through the
 * one audited door, fenced on that generation, for the binding just written. Anything else leaves `read`.
 * Never throws: a bind is a bind whatever its choice came to.
 */
export async function adoptSourceUploadPending(
  host: ScopeHost,
  actor: PlatformActorId,
  modes: SourceBindingModeOptions,
  input: { connection: Connection; scopeId: ScopeId; binding: VerticalConnectorBinding; wasBound: boolean },
): Promise<SourceUploadAdoption> {
  const { connection, scopeId, binding } = input;
  const of = { tenantId: connection.tenantId };
  const key = sourceUploadPendingKey(scopeId);
  try {
    const held = await host.admin.getConnectorState(connection.id, key, of);
    if (held === undefined || held === null || storedSourceUploadConsumed.safeParse(held).success) return 'none';
    const pending = storedSourceUploadPending.safeParse(held);
    if (!pending.success) {
      await host.admin.swapConnectorState(connection.id, key, held, null, of);
      return 'unreadable';
    }
    const choice = pending.data;
    const outcome: SourceUploadAdoption = await (async () => {
      if (!(modes.now() < Date.parse(choice.adoptBefore))) return 'expired';
      if (input.wasBound) return 'not-new';
      const now = credentialGenerationOf(await host.admin.getConnectorState(connection.id, SOURCE_CREDENTIAL_GENERATION_KEY, of));
      if (now !== (choice.credential?.generation ?? null)) return 'rotated';
      if (!bindOptionsEqual(binding.declared, choice.bindOptions) || !bindOptionsEqual(binding.options, choice.bindOptions)) return 'options';
      return 'adopted';
    })();
    const consumed = storedSourceUploadConsumed.parse({ requestId: choice.requestId, chosenBy: choice.chosenBy, consumedAt: new Date(modes.now()).toISOString(), adopted: outcome === 'adopted' });
    if (!(await host.admin.swapConnectorState(connection.id, key, held, consumed, of))) return 'none';
    if (outcome !== 'adopted') return outcome;
    const written = await setSourceBindingMode(
      host,
      actor,
      {
        tenantId: connection.tenantId,
        scopeId,
        connectionId: connection.id,
        mode: 'read-write',
        changedBy: choice.chosenBy,
        // For the binding this bind just wrote, and no other.
        boundAt: binding.boundAt,
        ...(choice.credential ? { credential: choice.credential } : {}),
      },
      modes,
    );
    // What the take-back reads to know the folder is still open because of this choice (`opened`). Should it not land,
    // the page treats the folder as someone else's choice and changes nothing: it never narrows less than it says.
    if (written.setAt !== null) {
      const opened = storedSourceUploadConsumed.parse({ ...consumed, opened: { boundAt: binding.boundAt, setAt: written.setAt } });
      if (!(await host.admin.swapConnectorState(connection.id, key, consumed, opened, of))) {
        console.error(JSON.stringify({ event: 'source-upload-pending.opened-unrecorded', connectionId: connection.id }));
      }
    }
    return 'adopted';
  } catch (e) {
    console.error(JSON.stringify({ event: 'source-upload-pending.not-adopted', connectionId: connection.id, code: (e as { code?: unknown } | null)?.code ?? null }));
    return 'refused';
  }
}
