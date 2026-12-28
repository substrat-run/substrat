---
'@substrat-run/dashboard-web': patch
'@substrat-run/dashboard': patch
---

The findings inbox is kept current by the same live reads as the rest of the dashboard, on the clock of the other failure reads (five minutes, nothing while the tab is hidden), instead of a refresh of its own. Opening the page asks for each tab's first page and the active rules once, as before. A page walked with "Load more" keeps its rows, and a change made while a look is in flight still wins over the look.
