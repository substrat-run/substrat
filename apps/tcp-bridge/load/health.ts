/** The bridge's /health, read with a time of its own: a node too busy to answer is a miss, not a run that waits out undici's 300 s. */
export interface Health {
  open: number;
  buffered: number;
  bufferEvicted: number;
  notSignedIn: number;
}

export async function readHealth(port: number, timeoutMs = 5000): Promise<Health | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const h = (await r.json()) as Partial<Health> | null;
    return h && typeof h.open === 'number' ? (h as Health) : null;
  } catch {
    return null;
  }
}
