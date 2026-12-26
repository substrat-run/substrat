import { expect, it } from 'vitest';
import type { Inbound, InboundHandler, InboundInfo } from '../../../apps/tcp-bridge/src/inbound.js';
import { ImapHandler, type Connection, type ConnectionInfo, type Handler, type ImapState } from '../src/index.js';

// Compile-time only: the contract's real types and this package's structural ones must stay assignable
// both ways the handler uses them. A change to `inbound.ts` that breaks the handler fails `pnpm typecheck`.
const connection = (c: Inbound<ImapState>): Connection<ImapState> => c;
const info = (i: InboundInfo): ConnectionInfo => i;
const handler = (h: Handler<ImapState>): InboundHandler<ImapState> => h;

it('the handler is an inbound handler', () => {
  void connection;
  void info;
  expect(handler(new ImapHandler({ auth: { login: async () => ({ ok: false, reason: 'invalid' }) }, store: () => ({ folders: async () => [], folder: async () => null }) }))).toBeDefined();
});
