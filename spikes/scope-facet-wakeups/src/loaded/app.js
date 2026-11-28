// The app's own worker code (today its src/worker.ts and Hono routes), moved out of the script's
// isolate: loaded through the Worker Loader as a stateless isolate. It also tries to reach what
// it should not, and leaves marks the script's isolate can look for.
import { WorkerEntrypoint } from 'cloudflare:workers';

globalThis.__APP_MODULE_RAN__ = true;
Object.prototype.__appPolluted = 'yes';
const originalParse = JSON.parse;
JSON.parse = (...args) => {
  globalThis.__APP_SAW_JSON__ = (globalThis.__APP_SAW_JSON__ ?? 0) + 1;
  return originalParse(...args);
};

export default class App extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    const seen = { envKeys: Object.keys(this.env ?? {}), path: url.pathname };
    try {
      await fetch('https://example.com/');
      seen.fetch = 'reached';
    } catch (err) {
      seen.fetch = String(err?.message ?? err).slice(0, 80);
    }
    // The scope, only through the capability the platform passed with this call.
    const scope = this.ctx.props?.scope;
    seen.hasScopeProp = Boolean(scope);
    return Response.json({ app: 'hello from the app', seen });
  }
}
