import {
  SOURCE_UPLOAD_COMPLETE_ATTEMPTS_PER_SESSION,
  SOURCE_UPLOAD_MAX_BYTES,
  SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON,
  SOURCE_UPLOAD_PARTS_PER_CALL,
  SOURCE_UPLOAD_PART_BYTES,
  SOURCE_UPLOAD_REASON,
  SOURCE_UPLOAD_STATUS_CALLS_PER_SESSION,
  SOURCE_UPLOADS_OPEN_PER_PERSON,
  planSourceUpload,
  sourceUploadPartsCallCeiling as platformCeiling,
} from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { SOURCE_UPLOAD_CLIENT_LIMITS, SOURCE_UPLOAD_REFUSAL_HANDLING, sourceUploadPartsCallCeiling } from '../src/source-upload.js';

// This entry carries no dependency, so the platform's numbers are copied into it. This is what stops the copy drifting.
describe('the numbers copied from the platform', () => {
  it('are the platform\u2019s', () => {
    expect(SOURCE_UPLOAD_CLIENT_LIMITS).toEqual({
      maxBytes: SOURCE_UPLOAD_MAX_BYTES,
      partBytes: SOURCE_UPLOAD_PART_BYTES,
      partsPerCall: SOURCE_UPLOAD_PARTS_PER_CALL,
      statusCalls: SOURCE_UPLOAD_STATUS_CALLS_PER_SESSION,
      completeCalls: SOURCE_UPLOAD_COMPLETE_ATTEMPTS_PER_SESSION,
      openPerPerson: SOURCE_UPLOADS_OPEN_PER_PERSON,
      openBytesPerPerson: SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON,
    });
    for (const n of [1, 2, 100, 3200]) expect(sourceUploadPartsCallCeiling(n)).toBe(platformCeiling(n));
  });

  it('treat every upload reason the platform names, and no other', () => {
    expect(Object.keys(SOURCE_UPLOAD_REFUSAL_HANDLING).sort()).toEqual(
      [...Object.values(SOURCE_UPLOAD_REASON), 'source_unreachable', 'source_disconnected', 'source_presign_unsupported', 'source_item_gone', 'source_credential_refused'].sort(),
    );
  });

  it('plan a file the way the helper checks a plan', () => {
    const limits = { singlePutMaxBytes: 5 * 1024 ** 3, partMinBytes: 5 * 1024 ** 2, partMaxBytes: 5 * 1024 ** 3, maxParts: 10_000, maxObjectBytes: 5 * 1024 ** 4, uniformParts: true };
    expect(planSourceUpload(SOURCE_UPLOAD_PART_BYTES, limits)).toEqual({ plan: { kind: 'single' } });
    expect(planSourceUpload(SOURCE_UPLOAD_PART_BYTES + 1, limits)).toMatchObject({ plan: { kind: 'multipart', partSize: SOURCE_UPLOAD_PART_BYTES, partCount: 2 } });
  });
});
