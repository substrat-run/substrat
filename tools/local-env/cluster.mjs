/**
 * The bucket two workerd nodes share (`ClusterConfig` in workerd.capnp): a local MinIO on 127.0.0.1,
 * started from the `minio` on PATH (or LOCAL_ENV_MINIO), its data under the environment's own folder,
 * and the bucket made with one signed request. Nothing is installed here: with no `minio` this stops
 * and says so.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { childEnv } from './safety.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const BUCKET = 'substrat-local-cluster';
const ACCESS = 'substrat-local';
/** The sha256 of the one MinIO release this environment runs (minio/minio RELEASE.2025-09-07T16-13-09Z, darwin-arm64). */
export const MINIO_SHA256 = '7c3b3039b76e55a1b80935848ed83998d5e8d317374f87851f46a019ff5c0aa4';

const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
const sha = (d) => createHash('sha256').update(d).digest('hex');

/** `PUT /<bucket>` with AWS Signature V4, for a store that has no bucket yet. */
async function makeBucket(port, secretKey, retries = 20) {
  const host = `127.0.0.1:${port}`;
  const now = new Date();
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amz.slice(0, 8);
  const payload = sha('');
  const headers = `host:${host}\nx-amz-content-sha256:${payload}\nx-amz-date:${amz}\n`;
  const signed = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = `PUT\n/${BUCKET}\n\n${headers}\n${signed}\n${payload}`;
  const scope = `${day}/us-east-1/s3/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${amz}\n${scope}\n${sha(canonical)}`;
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), 'us-east-1'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const res = await fetch(`http://${host}/${BUCKET}`, {
    method: 'PUT',
    headers: {
      'x-amz-date': amz,
      'x-amz-content-sha256': payload,
      authorization: `AWS4-HMAC-SHA256 Credential=${ACCESS}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
    },
  });
  // A store answering its health check may still be starting its backend: 503 `XMinioServerNotInitialized`.
  if (res.status === 503 && retries > 0) {
    await new Promise((r) => setTimeout(r, 500));
    return makeBucket(port, secretKey, retries - 1);
  }
  if (!res.ok && res.status !== 409) throw new Error(`making the bucket answered ${res.status}: ${await res.text()}`);
}

/** Starts the store and answers the environment the nodes read it from, and how to stop it. */
export async function clusterEnv(CONFIG, P, log, saveState, onStarted) {
  const local = join(homedir(), '.substrat-local', 'bin', 'minio');
  const minio = process.env.LOCAL_ENV_MINIO ?? (existsSync(local) ? local : spawnSync('which', ['minio'], { encoding: 'utf8' }).stdout.trim());
  if (!minio || !existsSync(minio)) throw new Error('no minio on PATH (or LOCAL_ENV_MINIO): the cluster needs an S3-compatible store');
  if (createHash('sha256').update(readFileSync(minio)).digest('hex') !== MINIO_SHA256 && process.env.LOCAL_ENV_MINIO_UNVERIFIED !== '1') {
    throw new Error(`${minio} is not the pinned MinIO release (sha256 ${MINIO_SHA256}); LOCAL_ENV_MINIO_UNVERIFIED=1 to run another build`);
  }
  const dir = join(CONFIG.home, 's3');
  mkdirSync(join(dir, 'data'), { recursive: true });
  const credFile = join(dir, 'credentials.json');
  if (!existsSync(credFile)) writeFileSync(credFile, JSON.stringify({ secret: randomBytes(24).toString('hex'), key: randomBytes(32).toString('hex') }), { mode: 0o600 });
  const { secret, key } = JSON.parse(readFileSync(credFile, 'utf8'));
  const child = spawn(minio, ['server', join(dir, 'data'), '--address', `127.0.0.1:${CONFIG.s3Port}`, '--console-address', `127.0.0.1:${CONFIG.s3Port + 1}`, '--quiet'], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: childEnv({ MINIO_ROOT_USER: ACCESS, MINIO_ROOT_PASSWORD: secret }),
  });
  log(`bucket store started, pid ${child.pid}`);
  const exited = new Promise((r) => child.once('exit', r));
  /** SIGTERM, a bounded wait for it to go, then SIGKILL. */
  const stopStore = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const done = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 8000))]);
    if (!done) child.kill('SIGKILL');
  };
  // Known to the keeper's shutdown, and to `stop`'s fallback, before the first wait.
  saveState({ s3: { pid: child.pid } });
  onStarted?.(stopStore);
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CONFIG.s3Port}/minio/health/live`);
        if (r.ok) break;
      } catch {
        // not yet
      }
      if (Date.now() > deadline) throw new Error('the bucket store did not come up in 30 s');
      await new Promise((r) => setTimeout(r, 300));
    }
    await makeBucket(CONFIG.s3Port, secret);
  } catch (e) {
    child.kill('SIGKILL');
    throw e;
  }
  return {
    env: {
      WORKERD_CLUSTER_BUCKET: `s3://${BUCKET}/cluster`,
      WORKERD_CLUSTER_KEY: key,
      AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${CONFIG.s3Port}`,
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: ACCESS,
      AWS_SECRET_ACCESS_KEY: secret,
    },
    stop: stopStore,
  };
}
