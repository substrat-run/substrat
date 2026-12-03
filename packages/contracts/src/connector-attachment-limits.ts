/**
 * The two bounds on one connector upload's file (#2516, #2538), apart from the rest of the attachment
 * vocabulary because the kernel's byte streams read the buffered one, and a container pass bundles
 * those streams (#3824). Imports nothing, so a pass (`@substrat-run/kernel/container-pass`) reaches it
 * through `@substrat-run/contracts/connector-attachment-limits` without contracts' schemas and zod.
 * The package root re-exports both, unchanged.
 */

/**
 * The most bytes one streamed connector upload may carry (#2516). Streaming took the worker's
 * memory out of the limit, which left nothing bounding a file; this is that bound, held where the
 * bytes arrive (the stream route) and again by the platform before it sends, so a file too large
 * is refused with an answer before anything is read or stored. The platform reaches the route
 * through the dispatch namespace, not a zone's edge; the value is kept under 100 MB decimal (about
 * 95.4 MiB), the lowest plan's Workers request-body limit, so that the same file is also one a
 * deployment reached directly by a public request could take.
 */
export const CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES = 95 * 1024 * 1024;

/**
 * The most bytes one BUFFERED connector upload may carry (#2538): the multipart route's file part,
 * and the platform client's `Uint8Array` body. Lower than {@link CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES}
 * because that one is a request-size limit and this one is a memory limit: a stream is never held, but
 * a buffered file is resident several times over at once (the raw body, the parsed form's copy, then
 * the bytes handed on; on the platform side the caller's buffer, the form's copy, the encoded request
 * and the copy read to bind its digest) against a 128 MB isolate. The platform side is the tighter, at
 * about four times the file (an estimate, not a measurement), so 16 MiB (about 64 MiB resident) keeps
 * twice that in hand; it is below the buffered upload-link cap (`UPLOAD_LINK_MAX_BYTES_CEILING` in `attachments.ts`).
 * Above it a caller sends a streamed upload, which is the route for a large file.
 */
export const CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES = 16 * 1024 * 1024;
