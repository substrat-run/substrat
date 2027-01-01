/**
 * The frame an app is previewed in. The sandbox leaves the app its own origin, and so its own
 * sign-in and storage, and what an app ordinarily does: scripts, forms, dialogs, downloads and
 * popups. What is left out is the point:
 *
 * - No `allow-top-navigation*`: the app cannot move the studio's window. A sign-in that takes over
 *   the whole window therefore needs "open in new tab".
 * - No `allow-popups-to-escape-sandbox`: a popup keeps this sandbox. One that left it could move the
 *   studio's window through its opener in Firefox. A page that isolates itself with
 *   `Cross-Origin-Opener-Policy` does not open in a sandboxed popup; "open in new tab" is its way too.
 *
 * `allow-scripts` with `allow-same-origin` holds only while the framed page is not the studio's own
 * origin: open-address.ts refuses that address, and the studio's answers refuse to be framed.
 */
const PREVIEW_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads';

export function PreviewFrame(props: { src: string }) {
	return <iframe src={props.src} title="preview" sandbox={PREVIEW_SANDBOX} />;
}
