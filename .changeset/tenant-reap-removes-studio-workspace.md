---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-client": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/builder": minor
"@substrat-run/control-plane": patch
---

#4379: once a tenant is reaped, its own studio workspace is deleted too: every project's hosted repositories, sandboxes, chats and build records, with each project's conversation record deleted 30 days later. Never while the tenant is still deleting and can be restored. The builder checks with the control plane that the tenant is reaped and refuses anything else, refuses while a turn or a build runs, and the control plane retries until it is done; a team's own GitHub repository is never deleted. Staff can list what would go first with `GET /tenants/:tenantId/studio-workspace`.
