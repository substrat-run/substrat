import {
  builderTurnDetail,
  builderTurnsPage,
  type BuilderTurnDetail,
  type BuilderTurnsPage,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { z } from '@substrat-run/contracts';

/**
 * What the builder answers for an erasure of one person's studio messages (#4379): per project,
 * what a dry run found or an erasure took, the messages nobody can be named for, and whether some
 * are left for another run. Counts and ids only.
 */
export const builderSenderErasure = z.object({
  dryRun: z.boolean(),
  runId: z.string().nullable(),
  projects: z.array(
    z.object({
      projectId: z.string().nullable(),
      tenantId: z.string().nullable(),
      threads: z.number().int(),
      messages: z.number().int(),
      historyEntries: z.number().int(),
      titles: z.number().int(),
    }),
  ),
  unattributed: z.object({ messages: z.number().int(), historyEntries: z.number().int(), titles: z.number().int() }),
  erased: z.object({ threads: z.number().int(), messages: z.number().int(), historyEntries: z.number().int(), titles: z.number().int() }),
  agents: z.object({ visited: z.number().int(), busy: z.number().int(), failed: z.number().int() }),
  agentsNext: z.string().nullable(),
  more: z.boolean(),
});
export type BuilderSenderErasure = z.infer<typeof builderSenderErasure>;

/**
 * Who to erase, by their subject at the studio's issuer; a dry run unless `apply`. `agentsAfter` goes
 * on from the team agents a previous run left (its `agentsNext`).
 */
export const builderSenderErasureInput = z.object({
  subject: z.string().min(1).max(512),
  apply: z.boolean().default(false),
  agentsAfter: z.string().regex(/^[0-9a-f]{1,128}$/).optional(),
});
export type BuilderSenderErasureInput = z.input<typeof builderSenderErasureInput>;

/**
 * The builder studio's turn summaries, read across every team (the builder's
 * `GET /internal/turns`). Staff-only: a summary names the team and the project,
 * and the turn behind it carries what a builder typed.
 */
export interface BuilderTurnsService {
  list(query: URLSearchParams): Promise<BuilderTurnsPage>;
  /** Null when the builder holds no turn with that id. */
  get(turnId: string): Promise<BuilderTurnDetail | null>;
  /** Count, or erase, one person's messages in the studio's record, as the staff actor `actor`. */
  eraseSender(input: z.output<typeof builderSenderErasureInput>, actor: string): Promise<BuilderSenderErasure>;
}

/** The service over the builder's binding, behind the platform service token. */
export function builderTurnsService(
  service: { fetch(request: Request): Promise<Response> } | undefined,
  token: string | undefined,
): BuilderTurnsService {
  const read = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> => {
    if (!service || !token) throw new ControlPlaneError(503, 'the builder studio is not configured');
    let response: Response;
    try {
      response = await service.fetch(
        new Request(`https://builder/internal/${path}`, { ...init, headers: { ...init.headers, 'x-service-token': token } }),
      );
    } catch (e) {
      console.error('builder-turns.connection-failed', { detail: e instanceof Error ? e.message : String(e) });
      throw new ControlPlaneError(502, 'the builder studio connection failed before it answered');
    }
    return response;
  };
  // Parse, don't trust: what the builder answers is held to the shape the console renders.
  const body = async <T>(response: Response, schema: { parse(value: unknown): T }): Promise<T> => {
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as { detail?: string } | null;
      throw new ControlPlaneError(response.status >= 500 ? 502 : response.status, problem?.detail ?? 'the builder studio refused the read');
    }
    try {
      return schema.parse(await response.json());
    } catch {
      throw new ControlPlaneError(502, 'the builder studio answered a turn read in a shape this control plane does not know');
    }
  };
  return {
    async list(query) {
      return body(await read(`turns${query.size ? `?${query}` : ''}`), builderTurnsPage);
    },
    async get(turnId) {
      const response = await read(`turns/${encodeURIComponent(turnId)}`);
      if (response.status === 404) return null;
      return body(response, builderTurnDetail);
    },
    async eraseSender(input, actor) {
      const response = await read('sender-erasure', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-substrat-actor': actor },
        body: JSON.stringify(input),
      });
      return body(response, builderSenderErasure);
    },
  };
}
