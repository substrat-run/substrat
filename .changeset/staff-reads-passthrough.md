---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Staff can call a read an app declares it serves to staff (#4737). An app names each one in `staffReads` on `mountPlatformSurface`. A read gets no `env` and no host, only the scope's read-only console (`sql`), so it cannot write through what it is handed. `sql` refuses what the console hides (`hiddenQueryRefusal`) and takes bound values (`scopeQueryParams`, on both hosts' `introspectScopeQuery`), so a value staff gave is never read as SQL. It is served at `GET /internal/staff-read/<name>` and listed at `GET /internal/staff-reads`. The control plane serves it at `GET /tenants/:tenantId/scopes/:scopeId/staff-reads/:name`. Only staff may call it. The control plane checks that the scope belongs to the tenant, and asks only at that one route, so no other `/internal/*` route can be reached through it. It bounds the time to 30 s and the answer to 1 MiB, holds back any answer that contains the platform credential, and writes an `appStaffRead` access-log row naming the staff member before the app is asked, then a second row with the outcome (`VerticalClient.staffRead`, contracts' `staffReadName` and bounds).
