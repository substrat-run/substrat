---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

An attachment recorded `unsupported` is read again once the host has an extractor for its type (#1575 follow-up). Before, a file uploaded while a host had no extractor for it, such as a PDF uploaded before `pdfExtractor` joined `defaultAttachmentExtractors()`, stayed unsearchable for good: the backfill only queues attachments with no text row, and it runs once per scope.
The job driver (`runDueJobs`) now starts a kernel job, `attachment-text-recheck`, once per scope for each extractor set, keyed by the host's sorted extractor names (`attachmentExtractorSetKey`). It walks the text rows `ATTACHMENT_TEXT_BACKFILL_BATCH` (200) at a time and queues extraction again for the `unsupported` ones an extractor of this host accepts. The others, such as an image no extractor reads, stay as they were, and no run is spent on them. A host whose extractors do not change never walks a scope again, and one with no extractors never starts the job.
Kernel: `ATTACHMENT_TEXT_RECHECK_JOB`, `attachmentExtractorSetKey`, `startAttachmentTextRecheck`, `readAttachmentTextRecheckPage`, `requeueUnsupportedAttachmentText` (re-queues a row only while it is still `unsupported`, so a removed attachment stays removed and a replayed page queues nothing twice), `attachmentTextRecheckJob`, and a third entry in `KernelJobHandlers`. Both adapters supply it. The `attachmentTextContractSuite` fixture gains `recordUnsupported(tenantId, scopeId, attachmentIds)`.
