/** One way out, tried by app code: what it got, in a word. `tcp:` is a raw socket, anything else a `fetch`. */
export async function attempt(url: string, init?: RequestInit, via: (url: string, init: RequestInit) => Promise<Response> = (u, i) => fetch(u, i)): Promise<string> {
  try {
    if (url.startsWith('tcp:')) {
      const sockets = 'cloudflare:sockets';
      const { connect } = (await import(sockets)) as { connect(address: string): { opened: Promise<unknown> } };
      await connect(url.slice(4)).opened;
      return 'open';
    }
    const res = await via(url, { redirect: 'manual', ...init });
    const body = await res.text();
    if (res.ok) return `${res.status} ${body}`;
    const problem = JSON.parse(body) as { code?: string; verdict?: string };
    return `${res.status} ${problem.verdict ?? problem.code}`;
  } catch {
    return 'no network';
  }
}
