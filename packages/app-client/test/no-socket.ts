/** No real socket in a test: see vitest.config.ts. */
Reflect.deleteProperty(globalThis, 'WebSocket');
