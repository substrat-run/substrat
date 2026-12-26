---
'@substrat-run/control-plane-api': patch
---

Starting a multipart upload reads the storage's answer by what it holds, not by the name of its root: status 200, XML the platform's reader takes, a root that is not an error, and exactly one `UploadId` child (printable ASCII without a space, 1 to 1024 characters), and no `Part`, `Upload` or `IsTruncated` child. An S3-compatible server that names the root `InitiateMultipartUpload` now starts an upload; an `Error` root under 200 is refused (a refused credential as such, any other code as unreachable), and anything else is still refused as not S3's.
