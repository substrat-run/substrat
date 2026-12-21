---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/builder": minor
"@substrat-run/dashboard": minor
---

The team owner can move an app that Substrat builds from a hosted repository to its connected GitHub repository (#2953, D-66), from the card the repository is set up with. Code that is only in the hosted repository is not copied, studio chats keep their conversations, and a chat with unmerged work stops the move until it is merged or removed. `PUT /tenants/:tenantId/verticals/:slug/repository` takes `replaces`, the id of the hosted project to move, and answers `repointed`.
