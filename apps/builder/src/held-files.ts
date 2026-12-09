import { heldSourceIndex } from '@substrat-run/contracts';
import { refuse } from './problem.js';

/** Where the deploy writes the index of the image's held files (`held-store.mjs index`, `cf:deploy`). */
export const HELD_INDEX_ASSET = '/_held/index.json';

/**
 * `GET /internal/held-files` (#4196): the contents this deploy's image holds, so a push sends the
 * rest only. Behind `SOURCE_HELD_FILES`, off by default: the first image with a store rolls out
 * over up to an hour after the worker, and a build landing on an older one could not stage a held
 * file. Unswitched, or deployed without an index, it answers 404, which a client reads as "send
 * every file inline", as it reads a builder from before #4196.
 */
export async function heldFilesAnswer(env: { SOURCE_HELD_FILES?: string; ASSETS: { fetch(input: Request): Promise<Response> } }): Promise<Response> {
	const missing = () => refuse(404, 'this builder does not list the files it holds');
	if (env.SOURCE_HELD_FILES !== 'on') return missing();
	const asset = await env.ASSETS.fetch(new Request(`https://assets.invalid${HELD_INDEX_ASSET}`));
	if (!asset.ok) return missing();
	const parsed = heldSourceIndex.safeParse(await asset.json().catch(() => null));
	return parsed.success ? Response.json(parsed.data) : missing();
}
