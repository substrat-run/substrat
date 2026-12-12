/**
 * How the build container tells the agent that a release was refused for its reviewed surface
 * (D-76, #3623), rather than failed.
 *
 * The build runner re-emits `model.json`, `openapi.json` and `PERMISSIONS.md` from the revision's
 * own source before `buildRelease` adds anything (`@substrat-run/cli`'s `checkSurface`), and a
 * worker entry the project declares in `substrat.entry` (`entryVerdict`, #3525), and the browser
 * client it declares in `substrat.client` (`clientVerdict`, D-95). On a
 * refusal it writes the sentence to `SURFACE_REFUSAL_PATH` and exits; the agent reads it back and
 * answers 422 with that sentence alone, naming the file, its first differing line and the fix,
 * instead of the tail of the install's output. Nothing is uploaded and no version is recorded,
 * because the release is never collected.
 */
import { CommandFailedError } from './problem.js';

export const SURFACE_REFUSAL_PATH = '/build/surface-refusal.txt';
/** The runner's exit code for a refusal: not 1, which any failing command gives. */
export const SURFACE_REFUSED_EXIT = 3;
/** Characters of the sentence relayed. The file is written by code running as the build user. */
export const SURFACE_REFUSAL_MAX = 4000;

/** A release refused for its surface. A command failure carrying its own sentence, so no output tail is added. */
export class SurfaceRefused extends CommandFailedError {}

/**
 * The refusal the build left, or null when it left none. `read` answers a file's text, or throws
 * when there is none — the sandbox's own `readFile`.
 */
export async function surfaceRefusalIn(read: (path: string) => Promise<string>): Promise<SurfaceRefused | null> {
	let text: string;
	try {
		text = await read(SURFACE_REFUSAL_PATH);
	} catch {
		return null;
	}
	const sentence = text.trim();
	if (!sentence) return null;
	return new SurfaceRefused(sentence.length > SURFACE_REFUSAL_MAX ? `${sentence.slice(0, SURFACE_REFUSAL_MAX)}…` : sentence);
}
