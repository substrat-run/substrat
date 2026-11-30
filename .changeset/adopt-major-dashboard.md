---
'@substrat-run/dashboard': patch
---

An installed app's Deployments tab tells the team what its vertical released (K-65, #3539 part 3): an update applied within the app's major, with K-33's badge (`schema change` or `code only`), and a newer major, with the date the app's own major is served until. Whoever may update the app can move it with **Move to major N**, which copies its data onto the new major and keeps a snapshot on the old one; on an earlier major the tab offers no Update to the newer one, since that move is the hop.
