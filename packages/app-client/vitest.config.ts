import { defineConfig } from 'vitest/config';

export default defineConfig({
  // jsdom has a WebSocket of its own, which would open a real socket to localhost. A test that wants a
  // socket hands the connection one (`openSocket`).
  test: { setupFiles: ['test/no-socket.ts'] },
});
