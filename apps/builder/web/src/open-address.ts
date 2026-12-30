/**
 * What the preview's "open a URL yourself" field does with what was typed. Judged on the parsed
 * address, never the text, and the parsed address is what the frame gets.
 */
export type OpenAddress = { url: string } | { refused: string };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether `url` is the studio by another spelling of its host: a trailing dot, or this computer's other names. */
function isStudio(url: URL, origin: string): boolean {
	if (url.origin === origin) return true;
	const own = new URL(origin);
	const host = url.hostname.replace(/\.$/, '');
	return url.protocol === own.protocol && url.port === own.port && (host === own.hostname || (LOOPBACK.has(host) && LOOPBACK.has(own.hostname)));
}

export function openAddress(typed: string, studio: { hosted: boolean; origin: string }): OpenAddress {
	let url: URL;
	try {
		url = new URL(typed);
	} catch {
		return { refused: `Type the whole address, starting with ${studio.hosted ? 'https://' : 'http:// or https://'}` };
	}
	if (isStudio(url, studio.origin)) return { refused: 'The builder cannot open itself here. Type the address of an app.' };
	// A browser may leave a frame blank rather than send these.
	if (url.username || url.password) return { refused: 'Leave out the name and password before the @ in the address.' };
	if (url.protocol === 'https:' || (!studio.hosted && url.protocol === 'http:')) return { url: url.href };
	return {
		refused: studio.hosted
			? 'Only addresses that start with https:// open here. An app running on your own computer opens in its own browser tab, or in the builder run locally.'
			: 'Only addresses that start with http:// or https:// open here.',
	};
}
