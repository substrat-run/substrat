/**
 * What a waited-for build's submitted source costs the agent's memory.
 *
 * One object per tenant runs all of the tenant's builds, in one isolate with a fixed memory limit,
 * and a submitted source is tens of MB of JSON. When several pushes of one tenant overlapped, each
 * held its own copy for its whole wait and build, the isolate went over the limit, and every build
 * in it failed at its next storage call, whatever step that was. So the source is let go as soon as
 * it is on the build's sandbox (`stageSnapshot`, then the caller drops it), and the steps that hold
 * one whole, a source being read and staged or a release being collected, take turns
 * (`MemoryTurns`). A build waits for its turn; none is refused for it.
 */
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import type { SourceSnapshot } from '@substrat-run/contracts';
import { STAGE_PART_CHARS } from './kept-source.js';
import { checkedExec, shellQuote } from './repositories.js';

/**
 * The longest one turn keeps the next one waiting. Reading and staging the largest source takes
 * seconds; past this the turn is most likely a client that stopped sending, which must not hold up
 * the rest of the tenant's builds.
 */
export const MEMORY_TURN_MS = 60_000;

/** One at a time, in the order asked. */
export class MemoryTurns {
	#last: Promise<void> = Promise.resolve();

	constructor(private readonly limitMs = MEMORY_TURN_MS) {}

	/** Resolves when the turn is the caller's, with what ends it. Ending it again does nothing. */
	async take(): Promise<() => void> {
		const before = this.#last;
		let end!: () => void;
		this.#last = new Promise<void>((resolve) => { end = resolve; });
		await before;
		const limit = setTimeout(end, this.limitMs);
		return () => {
			clearTimeout(limit);
			end();
		};
	}
}

/** `JSON.stringify(snapshot)` in pieces of about a file each, so the whole is never one string. */
export function* snapshotJson(snapshot: SourceSnapshot): Generator<string> {
	yield '{';
	let first = true;
	for (const [key, value] of Object.entries(snapshot)) {
		if (value === undefined) continue;
		yield `${first ? '' : ','}${JSON.stringify(key)}:`;
		first = false;
		if (!Array.isArray(value)) {
			yield JSON.stringify(value);
			continue;
		}
		yield '[';
		for (const [i, item] of value.entries()) yield `${i ? ',' : ''}${JSON.stringify(item)}`;
		yield ']';
	}
	yield '}';
}

/** Writes `snapshot`'s JSON to `path` in the sandbox, in parts of at most `partChars` joined there. */
export async function stageSnapshot(sb: SandboxLike, path: string, snapshot: SourceSnapshot, partChars = STAGE_PART_CHARS): Promise<void> {
	const parts: string[] = [];
	const write = async (text: string): Promise<void> => {
		const part = `${path}.part${parts.length}`;
		await sb.writeFile(part, text);
		parts.push(shellQuote(part));
	};
	let pending = '';
	for (const piece of snapshotJson(snapshot)) {
		pending += piece;
		while (pending.length > partChars) {
			// A part ending on a high surrogate would write each half of the pair as U+FFFD.
			const end = /[\uD800-\uDBFF]/.test(pending[partChars - 1]!) ? partChars - 1 : partChars;
			await write(pending.slice(0, end));
			pending = pending.slice(end);
		}
	}
	if (pending) await write(pending);
	await checkedExec(sb, `cat ${parts.join(' ')} > ${shellQuote(path)} && rm -f ${parts.join(' ')}`);
}
