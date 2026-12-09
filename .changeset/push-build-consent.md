---
'@substrat-run/dashboard': patch
---

A team owner can turn building on push on or off for a repository the team linked (`POST /api/teams/:teamId/github/push-builds`, D-66): the consent names the branch and is stored with the repository's link, which setup keeps when it runs again. Stored only; nothing starts a build from a push yet.
