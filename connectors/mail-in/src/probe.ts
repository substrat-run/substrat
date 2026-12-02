import type { ConnectionProbe } from '@substrat-run/contracts';
import type { ConnectionContext } from '@substrat-run/kernel';
import { messageEntries, readBinding, readStats } from './address.js';

/**
 * **Test connection** for an address: there is no provider to ask, so the answer is what the
 * platform knows — the address is live and bound, and what it has received.
 */
export async function probeMailInConnection(state: ConnectionContext['state']): Promise<ConnectionProbe> {
  const binding = await readBinding(state);
  if (!binding) {
    return { ok: false, refused: true, accountRef: null, accountLabel: null, facts: [], error: 'this connection holds no mail-in address' };
  }
  const [stats, entries] = await Promise.all([readStats(state), messageEntries(state)]);
  return {
    ok: true,
    refused: false,
    accountRef: binding.address.split('@')[0]!,
    accountLabel: binding.address,
    facts: [
      { label: 'Delivers to', value: binding.operation },
      { label: 'Senders', value: binding.allowlist.length ? binding.allowlist.join(', ').slice(0, 400) : 'anyone mail authentication passes' },
      { label: 'Received', value: String(stats.received) },
      { label: 'Delivered', value: String(stats.delivered) },
      { label: 'Waiting', value: String(entries.filter((e) => e.entry.status === 'pending').length) },
      { label: 'Dead-lettered', value: String(stats.deadLettered) },
      { label: 'Refused', value: String(stats.rejected) },
    ],
    error: null,
  };
}

/** A mail-in address is minted by the platform, never pasted: every candidate is refused. */
export async function probeMailInSecret(): Promise<ConnectionProbe> {
  return {
    ok: false,
    refused: true,
    accountRef: null,
    accountLabel: null,
    facts: [],
    error: 'a mail-in address is minted by the platform — request one for the scope instead of pasting a credential',
  };
}
