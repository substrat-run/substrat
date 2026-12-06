/**
 * The network a local run's connector calls reach (#3379): the provider itself, the provider with
 * every exchange recorded, or a recording answering instead of the provider.
 *
 * It sits where the provider's network is, under the hold to the declared hosts: a dev server
 * passes it as `localConnectorCalls({ fetch })`, so a request the vertical does not declare is
 * refused before it reaches a recording, in every mode, as it is hosted.
 *
 * `record` writes the recording raw to the dev server's data directory, which a scaffolded project
 * ignores: it holds the credential the connector sent and the data the provider answered. A
 * recording leaves that directory only through `substrat recording scrub`, and `replay` from any
 * other path refuses one that is not scrubbed (`scrubRecording` in contracts says what a scrub
 * removes, and what it cannot know to).
 *
 * A replay answers a request by its method and URL (a scrubbed recording's URL, scrubbed the same
 * way), the calls for one request in the order they were recorded, the last again once they run
 * out. A request it has no call for fails, naming it. Request bodies are recorded, never matched on.
 *
 * {@link devConnectorProfiles} is the same replay, selected per call: a recording for each exact
 * (tenant, app, environment, scope), for a suite or a local run that exercises several scopes.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import {
  connectorRecording,
  scrubUrl,
  type ConnectorRecording,
  type DevConnectorMode,
  type RecordedBody,
  type RecordedCall,
} from '@substrat-run/contracts';
import { globalFetch, isSizedByteStream, type ConnectorRequestInit, type ConnectorResponse, type FetchLike } from '@substrat-run/kernel';

/** Where `record` writes, under the data directory. */
export const DEV_RECORDING_FILE = join('connector-recordings', 'recording.json');

export interface DevConnectorNetworkOptions {
  /** The dev server's data directory (`.data`). */
  dataDir: string;
  mode: DevConnectorMode;
  /** `replay` from this file instead of the one `record` wrote: a scrubbed recording kept with the code. */
  file?: string;
  /** The provider's network. Default `globalFetch`. */
  fetch?: FetchLike;
}

export interface DevConnectorNetwork {
  readonly mode: DevConnectorMode;
  /** The recording written or answered from; null when live. */
  readonly file: string | null;
  readonly fetch: FetchLike;
}

const NULL_BODY = new Set([101, 204, 205, 304]);
const TEXTUAL = /^(text\/|application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml|x-www-form-urlencoded|javascript))/i;

function bodyOf(bytes: Uint8Array, contentType: string | undefined): RecordedBody {
  if (bytes.length === 0) return null;
  if (contentType === undefined || TEXTUAL.test(contentType)) {
    try {
      return { encoding: 'utf8', data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      // Not text after all: kept as bytes.
    }
  }
  return { encoding: 'base64', data: Buffer.from(bytes).toString('base64') };
}

function requestBodyOf(init: ConnectorRequestInit | undefined): RecordedBody {
  const body = init?.body;
  if (body === undefined) return null;
  if (typeof body === 'string') return body.length === 0 ? null : { encoding: 'utf8', data: body };
  // A sized stream is read once, by the network: recording it would consume it.
  if (isSizedByteStream(body)) return null;
  return bodyOf(body, init?.headers?.['content-type'] ?? init?.headers?.['Content-Type']);
}

function headersOf(response: ConnectorResponse): Record<string, string> {
  const out: Record<string, string> = {};
  (response as unknown as Response).headers?.forEach?.((value, key) => {
    out[key] = value;
  });
  return out;
}

function answerOf(call: RecordedCall['response']): ConnectorResponse {
  const bytes =
    call.body === null || NULL_BODY.has(call.status)
      ? null
      : call.body.encoding === 'utf8'
        ? call.body.data
        : Uint8Array.from(Buffer.from(call.body.data, 'base64'));
  return new Response(bytes, { status: call.status, headers: call.headers }) as unknown as ConnectorResponse;
}

const inside = (dir: string, file: string): boolean => {
  const rel = relative(resolve(dir), resolve(file));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

export function devConnectorNetwork(options: DevConnectorNetworkOptions): DevConnectorNetwork {
  const network = options.fetch ?? globalFetch;
  if (options.mode === 'live') return { mode: 'live', file: null, fetch: network };

  if (options.mode === 'record') {
    const file = join(options.dataDir, DEV_RECORDING_FILE);
    const recording: ConnectorRecording = { version: 1, scrubbed: false, calls: [] };
    const fetch: FetchLike = async (input, init) => {
      const request = { method: (init?.method ?? 'GET').toUpperCase(), url: input, headers: { ...(init?.headers ?? {}) }, body: requestBodyOf(init) };
      const response = await network(input, init);
      const headers = headersOf(response);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const call: RecordedCall = { request, response: { status: response.status, headers, body: bodyOf(bytes, headers['content-type']) } };
      recording.calls.push(call);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(recording, null, 2)}\n`, { mode: 0o600 });
      // The connector reads the answer it would have read: its bytes were consumed recording it.
      return answerOf(call.response);
    };
    return { mode: 'record', file, fetch };
  }

  const file = options.file ?? join(options.dataDir, DEV_RECORDING_FILE);
  const recording = readRecording(file);
  if (!recording.scrubbed && !inside(options.dataDir, file)) {
    throw new Error(
      `connector replay: ${file} is outside the data directory and was not scrubbed. A raw recording holds the ` +
        'credential and the provider\'s data; scrub it with `substrat recording scrub` before keeping it anywhere else.',
    );
  }
  return { mode: 'replay', file, fetch: replayFetch(recording, file) };
}

function readRecording(file: string): ConnectorRecording {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`connector replay: cannot read the recording ${file}: ${e instanceof Error ? e.message : String(e)}. Record one with \`substrat dev --connectors record\`.`);
  }
  const parsed = connectorRecording.safeParse(raw);
  if (!parsed.success) throw new Error(`connector replay: ${file} is not a connector recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  return parsed.data;
}

/** A recording answering instead of the provider: by method and URL, in recorded order, refusing a request it has no call for. */
function replayFetch(recording: ConnectorRecording, label: string): FetchLike {
  const keyOf = (method: string, url: string) => `${method.toUpperCase()} ${recording.scrubbed ? scrubUrl(url) : url}`;
  const byKey = new Map<string, RecordedCall[]>();
  for (const call of recording.calls) {
    const key = `${call.request.method.toUpperCase()} ${call.request.url}`;
    byKey.set(key, [...(byKey.get(key) ?? []), call]);
  }
  const served = new Map<string, number>();
  return async (input, init) => {
    const key = keyOf(init?.method ?? 'GET', input);
    const calls = byKey.get(key);
    if (!calls) throw new Error(`connector replay: ${label} has no recorded answer for ${key}. Record it with \`substrat dev --connectors record\`.`);
    const n = served.get(key) ?? 0;
    served.set(key, n + 1);
    return answerOf(calls[Math.min(n, calls.length - 1)]!.response);
  };
}

/** The environment a local run's calls come from (D-83): a named environment's scopes are previews, which reach no connector locally. */
export const DEV_PROFILE_ENVIRONMENT = 'production';

/** One recording, answering the calls of one exact (tenant, app, environment, scope). */
export interface DevConnectorProfile {
  tenantId: string;
  /** The app's slug: the target's `slug`. */
  app: string;
  /**
   * The environment (D-83). Only {@link DEV_PROFILE_ENVIRONMENT} is selectable: a local run refuses
   * a preview's or a fork's call before it reaches a connector, and a named environment's scope is
   * one. Another name is refused when the profiles are built.
   */
  environment: string;
  /** The scope a scoped call (sweep, dispatch, bind) is for; `null` for a connection-level call (a probe). */
  scopeId: string | null;
  /** In memory, or a fixture file, which must be scrubbed (`substrat recording scrub`). */
  recording: ConnectorRecording | { file: string };
}

/** What a call's target names, of what selects a profile. `localConnectorCalls` hands it over. */
export interface DevConnectorProfileTarget {
  slug: string;
  tenantId?: string;
  scopeId?: string | null;
}

export interface DevConnectorProfiles {
  /**
   * The network one call is answered on: the replay of the profile keyed exactly on the target's
   * (tenant, app, production, scope), or, with none, a network that refuses every request, naming
   * the key. Never the provider: profiles are handed no network to fall back to.
   */
  networkFor(target: DevConnectorProfileTarget): FetchLike;
}

const profileKey = (tenantId: string, app: string, environment: string, scopeId: string | null): string =>
  `tenant ${tenantId}, app '${app}', environment '${environment}', ${scopeId === null ? 'connection level' : `scope ${scopeId}`}`;

/**
 * Recordings selected per call (the mock profiles of connector-scripts.md §4, locally): pass
 * `networkFor` as `localConnectorCalls({ fetchFor })`, under the hold to the declared hosts as any
 * network is. Nothing is recorded or written, and a profile is read once, when this is built.
 */
export function devConnectorProfiles(options: { profiles: readonly DevConnectorProfile[] }): DevConnectorProfiles {
  const byKey = new Map<string, FetchLike>();
  for (const p of options.profiles) {
    const key = profileKey(p.tenantId, p.app, p.environment, p.scopeId);
    if (p.environment !== DEV_PROFILE_ENVIRONMENT) {
      throw new Error(
        `connector mock profile: ${key} names an environment other than '${DEV_PROFILE_ENVIRONMENT}'. A named environment's scopes are ` +
          'previews, which reach no connector in a local run, so it could never be selected.',
      );
    }
    if (byKey.has(key)) throw new Error(`connector mock profile: two recordings for ${key}; one key is one recording`);
    let recording: ConnectorRecording;
    let label: string;
    if ('file' in p.recording) {
      recording = readRecording(p.recording.file);
      label = p.recording.file;
      if (!recording.scrubbed) {
        throw new Error(
          `connector mock profile: ${label} was not scrubbed. A profile is a fixture kept with the code, and a raw recording holds the ` +
            'credential and the provider\'s data; scrub it with `substrat recording scrub` first.',
        );
      }
    } else {
      const parsed = connectorRecording.safeParse(p.recording);
      if (!parsed.success) throw new Error(`connector mock profile: the recording for ${key} is not a connector recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
      recording = parsed.data;
      label = `the recording for ${key}`;
    }
    byKey.set(key, replayFetch(recording, label));
  }
  return {
    networkFor: (target) => {
      const key = target.tenantId === undefined ? null : profileKey(target.tenantId, target.slug, DEV_PROFILE_ENVIRONMENT, target.scopeId ?? null);
      const found = key === null ? undefined : byKey.get(key);
      if (found) return found;
      const why = key === null ? `a call to '${target.slug}' that names no tenant` : key;
      return async (input, init) => {
        throw new Error(`connector mock profile: no recording for ${why}, so ${(init?.method ?? 'GET').toUpperCase()} ${scrubUrl(input)} is not sent anywhere.`);
      };
    },
  };
}
