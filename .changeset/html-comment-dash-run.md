---
"@substrat-run/attachment-extractors": patch
---

The HTML extractor crosses a run of dashes inside a comment in one scan instead of one search per dash: a 16 MiB dashed comment no longer costs seconds of CPU.
