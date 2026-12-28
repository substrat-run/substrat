/** The values already logged as unknown, so a typo is said once per isolate rather than on every drain. */
const unknownQueuedPeerCallValues = new Set<string>();

/**
 * D-83: whether a named environment's queued peer calls are placed, from `ENVIRONMENT_QUEUED_PEER_CALLS`.
 * On unless stopped: unset, empty or `on` is on, `off` is off, and a value it does not know is off and
 * logged once per value, so a typo stops the calls rather than letting them through unread.
 */
export function environmentQueuedPeerCallsOn(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase() ?? '';
  if (value === '' || value === 'on') return true;
  if (value === 'off') return false;
  if (!unknownQueuedPeerCallValues.has(value)) {
    unknownQueuedPeerCallValues.add(value);
    console.error(`ENVIRONMENT_QUEUED_PEER_CALLS: unknown value ${JSON.stringify(raw)}; a named environment's queued peer calls are stopped (on or off)`);
  }
  return false;
}
