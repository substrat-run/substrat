/**
 * The signal socket on the node host (#4591): the shared suite, over a host with `readSignals` on and
 * one without. The node host hands back the socket for the runtime to attach (`AcceptedReadSignals`);
 * here the page's end is a pair of callbacks, each delivery a turn later, as a socket's would be.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { LIVE_MODE_HEADER } from '@substrat-run/contracts';
import { isAcceptedReadSignals, type ReadSignalSession } from '@substrat-run/kernel';
import { READ_SIGNALS_SUITE_LIMITS, readSignalsContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

/** What the suite reaches inside a scope: its runtime as the host keeps it. */
interface Inside {
  db: Database.Database;
  signals?: { session: ReadSignalSession; raw: Database.Database };
}

const upgrade = { headers: new Headers({ upgrade: 'websocket' }) };
const later = (fn: () => void) => setTimeout(fn, 0);

readSignalsContractSuite('adapter-sqlite', async () => {
  const dirs = [mkdtempSync(join(tmpdir(), 'substrat-signals-')), mkdtempSync(join(tmpdir(), 'substrat-signals-off-'))];
  const on = new SqliteScopeHost({ dir: dirs[0]!, readSignals: true, readSignalLimits: READ_SIGNALS_SUITE_LIMITS });
  const off = new SqliteScopeHost({ dir: dirs[1]! });
  return {
    on,
    // A scope's checks read its own tables and the directory, and this host watches both.
    local: on,
    off,
    grantsOutside: false,
    open: async (stub, table, listener) => {
      const accepted = await stub.watchReads!(upgrade, table);
      if (!isAcceptedReadSignals(accepted)) {
        const refused = accepted as Response;
        return { status: refused.status, mode: refused.headers.get(LIVE_MODE_HEADER) };
      }
      const channel = accepted.attach({
        send: (text) => later(() => listener.message(text)),
        close: (code) => later(() => listener.close(code)),
      });
      return {
        send: (text) => later(() => channel.message(text)),
        close: () => channel.closed(),
      };
    },
    inside: async (host, scopeId, fn) => {
      const rt = (host as unknown as { scopesById: Map<string, Inside> }).scopesById.get(scopeId);
      if (!rt?.signals) throw new Error(`no scope ${scopeId} with signals on this host`);
      const { signals } = rt;
      fn({
        signals: signals.session,
        write: (sql) => void rt.db.exec(sql),
        writeBehindNotes: (sql) => void signals.raw.exec(sql),
      });
    },
    cleanup: async () => {
      await on.close();
      await off.close();
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    },
  };
});
