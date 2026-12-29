// A Vite plugin: serves and emits `appearance-boot.js` and puts a blocking
// `<script src>` for it first in <head>. A file, not inline script, because the pages'
// content security policy allows none.
import { readFileSync } from 'node:fs';

const FILE = 'appearance-boot.js';

export function appearanceBoot() {
  const source = () => readFileSync(new URL('./appearance-boot.js', import.meta.url), 'utf8');
  return {
    name: 'substrat-appearance-boot',
    configureServer(server) {
      server.middlewares.use(`/${FILE}`, (_req, res) => {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(source());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: FILE, source: source() });
    },
    transformIndexHtml: () => [{ tag: 'script', attrs: { src: `/${FILE}` }, injectTo: 'head-prepend' }],
  };
}
