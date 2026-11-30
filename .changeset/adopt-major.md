---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

An install of a listed app moves from an earlier major to the newest one when its tenant chooses to (K-65, #3539 part 3): `POST /tenants/:tenantId/scopes/:scopeId/adopt-major` with the major chosen, open to staff and the installing tenant's credential. Before anything moves it refuses a major that is not the newest served (`major_not_newest`), a newer major whose stored migrations do not continue from those the scope applied (`major_migrations_diverge`), the apps in the tenant it would break, and a scope over the copy size. It then binds the tenant's stores on the newer script, copies the data a page at a time, takes a snapshot on the earlier script once the copy has landed, and flips the route and the version in one write; a promote, a bind or an erasure since refuses that write (`major_move_stale`) and the earlier script keeps serving the scope intact. A bind naming another major than the scope's script runs is refused (`cross_major_bind`). `GET /tenants/:tenantId/scopes/:scopeId/release-notice` tells an install what it runs, an update applied within its major with K-33's badge (`code-only` or `schema-change`), and a newer major with the date its own major ends.
Kernel: `scriptMajorOf`, `majorMigrationsRefusal`, `crossMajorBindRefusal`, `installReleaseNoticeOf`, `MAJOR_MIGRATIONS_DIVERGE_REASON`, `CROSS_MAJOR_BIND_REASON`.
