/** A request that could not be built never left: a fault in this worker, not a region that cannot be reached. */
export class RegionRequestNotSent extends Error {
  constructor() { super('not sent'); }
}

/**
 * Builds the request before handing it on, so an option the runtime refuses (`redirect: 'error'` in workerd) is told apart
 * from a failed connection, and a test with a fake `send` meets it too. The runtime's own error is dropped: it can quote
 * the address or a header.
 */
export async function sendToRegion(send: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    new Request(url, init);
  } catch {
    throw new RegionRequestNotSent();
  }
  return send(url, init);
}
