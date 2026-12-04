---
"@substrat-run/adapter-cloudflare": patch
---

Await the tenant alarm handoff after committing a scope-copy ledger change when `SCOPE_COPY_OWNER=tenant`, so the directory RPC stays open until the tenant has accepted the work. The scheduled handoff still picks up work if the immediate handoff fails.
