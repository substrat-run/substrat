---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e: `ControlPlaneDO.directoryCutoverParity` compares the registry's record of each tenant's cut-over flag with the directory's, a page at a time, and names every tenant that does not agree (missing, behind, ahead, differs, or a registry record with no flag), telling a record still on its way from drift. It reads both sides and writes neither, runs only when asked, and changes no dispatch.
