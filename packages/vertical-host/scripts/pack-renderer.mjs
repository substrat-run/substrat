/**
 * The docs page's renderer, gzipped to the same bytes on every machine. The result is inlined into the
 * platform's host (`packages/platform-host/build-host.mjs`), which is trusted by the sha256 of its bytes,
 * so a build that differs by machine is a host the platform does not know.
 *
 * Not `node:zlib`: its output depends on the zlib Node was built with, which picks matches by the
 * processor, and its header names the system. `fflate` is plain JavaScript, so one input at one level is one output.
 * `mtime: 0` leaves the time out of the header.
 */
import { gzipSync } from 'fflate';

export const packRenderer = (bytes) => gzipSync(bytes, { level: 9, mtime: 0 });
