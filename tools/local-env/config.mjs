/** Ports, folders and ceilings of the local environment, in one place; every one can be set by variable. */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { positive } from './safety.mjs';

const num = (name, fallback) => positive(name, fallback);
export const CONFIG = {
  home: process.env.LOCAL_ENV_DIR?.trim() || join(homedir(), '.substrat-local', 'workerd-env'),
  // A private block next to the demos' (CLAUDE.md): 8940-8949, none of them a demo's.
  issuerPort: num('LOCAL_ENV_ISSUER_PORT', 8940),
  nodes: {
    a: { public: num('LOCAL_ENV_PORT_A', 8941), inner: num('LOCAL_ENV_INNER_A', 8943), cluster: num('LOCAL_ENV_CLUSTER_A', 8945) },
    b: { public: num('LOCAL_ENV_PORT_B', 8942), inner: num('LOCAL_ENV_INNER_B', 8944), cluster: num('LOCAL_ENV_CLUSTER_B', 8946) },
  },
  // The router, with `start --apps`: one public port, every app a name under `.localhost` (no DNS, no certificate).
  routerPort: num('LOCAL_ENV_ROUTER_PORT', 8949),
  s3Port: num('LOCAL_ENV_S3_PORT', 8947),
  // Ceilings: a workerd node over its memory is killed, the whole environment over its disk is stopped.
  memMb: num('LOCAL_ENV_MEM_MB', 1536),
  diskMb: num('LOCAL_ENV_DISK_MB', 4096),
  idleMin: num('LOCAL_ENV_IDLE_MIN', 60),
};
export const ISSUER = `http://localhost:${CONFIG.issuerPort}`;
