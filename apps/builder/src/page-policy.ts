/**
 * The content policy every answer of the hosted studio carries.
 *
 * The studio shows an app somebody generated beside the person who is signed in. The preview is a
 * frame on another origin with a sandbox of its own (web/src/PreviewFrame.tsx); this is the page's
 * half: what the page itself may load, that it frames https pages alone, and that nothing frames it, a
 * preview that redirects here included.
 */

/**
 * Where the code tab's editor comes from: the address `@monaco-editor/loader` asks for, held equal
 * by test/page-policy.test.ts. A path ending in `/` admits what is under it, so one version of one
 * package, not the CDN.
 */
export const EDITOR_SOURCE = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs/';

export const PAGE_POLICY = [
	"default-src 'self'",
	`script-src 'self' ${EDITOR_SOURCE}`,
	// Inline: React's and the editor's `style`, the denied page, and the model tab's srcdoc page, which inherits this policy.
	// Google Fonts is where @substrat-run/ui's stylesheet reads Geist from.
	`style-src 'self' 'unsafe-inline' ${EDITOR_SOURCE} https://fonts.googleapis.com`,
	`font-src 'self' data: ${EDITOR_SOURCE} https://fonts.gstatic.com`,
	// No other host: chat and concept text is a model's, and an image address in it is a request the reader never asked for.
	"img-src 'self' data:",
	// The editor starts its language workers from a blob that imports the source above.
	"worker-src 'self' blob:",
	// `data:` as well: Web Awesome fetches the icons built into its components from data addresses.
	"connect-src 'self' data:",
	// The schemes besides https are links that open another program: a refused one would replace the app with an error page.
	'frame-src https: mailto: tel:',
	"frame-ancestors 'none'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'self'",
].join('; ');

/**
 * `fetch`, with the policy on whatever it answers. Around the whole worker rather than a middleware
 * inside it, so a refusal, a thrown error and a sign-in redirect carry it as a page does. An answer
 * from the agent or the assets has headers that cannot be changed in place, so each is answered anew
 * over the same body, which is handed on unread: a streamed turn still streams.
 */
export function withPagePolicy<A extends unknown[]>(fetch: (...args: A) => Response | Promise<Response>): (...args: A) => Promise<Response> {
	return async (...args) => {
		const answer = await fetch(...args);
		const response = new Response(answer.body, answer);
		// Added to one the answer already has: a browser holds a page to every policy it carries.
		response.headers.append('content-security-policy', PAGE_POLICY);
		return response;
	};
}
