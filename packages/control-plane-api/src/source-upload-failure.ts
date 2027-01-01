import { z, type ConnectionId, type TenantId } from '@substrat-run/contracts';
import type { PlatformS3Use } from './source-upload-s3.js';

/**
 * The last upload call a connection's storage failed, kept for staff (#4315).
 *
 * A connection's health line is one line: the next successful call clears its error, so a failed upload
 * step was gone by the time anyone looked, and nobody could tell WHICH step the storage had refused. This
 * is the one record that a success does not clear, in the connection's own connector state (the key/value
 * row every connection has, no table and no migration): the step, the HTTP status when the storage
 * answered one, and when. Never a URL, a key, a file name or the storage's own text, which can echo any of
 * them: the health line's fixed class text already says what kind of failure it was.
 */
export const SOURCE_UPLOAD_LAST_FAILURE_KEY = 'source-upload:last-failure';

export const sourceUploadLastFailure = z
  .object({
    step: z.enum(['start', 'parts', 'status', 'complete', 'abort']),
    status: z.number().int().min(100).max(599).optional(),
    at: z.string().datetime(),
  })
  .strict();
export type SourceUploadLastFailure = z.infer<typeof sourceUploadLastFailure>;

interface StateAdmin {
  putConnectorState(id: ConnectionId, key: string, value: unknown, of?: { tenantId: TenantId }): Promise<void>;
  getConnectorState(id: ConnectionId, key: string, of?: { tenantId: TenantId }): Promise<unknown | undefined>;
}

/** Keep a failed use as the connection's last upload failure; a successful use writes nothing. */
export async function recordSourceUploadFailure(admin: StateAdmin, connection: { id: ConnectionId; tenantId: TenantId }, use: PlatformS3Use, at: string): Promise<void> {
  if (use.ok) return;
  const failure: SourceUploadLastFailure = { step: use.step, ...(use.status !== undefined ? { status: use.status } : {}), at };
  await admin.putConnectorState(connection.id, SOURCE_UPLOAD_LAST_FAILURE_KEY, failure, { tenantId: connection.tenantId });
}

/** The last upload failure a connection holds, or null when none was kept. */
export async function readSourceUploadFailure(admin: StateAdmin, connection: { id: ConnectionId; tenantId: TenantId }): Promise<SourceUploadLastFailure | null> {
  const parsed = sourceUploadLastFailure.safeParse(await admin.getConnectorState(connection.id, SOURCE_UPLOAD_LAST_FAILURE_KEY, { tenantId: connection.tenantId }));
  return parsed.success ? parsed.data : null;
}
