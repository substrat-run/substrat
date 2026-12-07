---
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": minor
"@substrat-run/control-plane": patch
"@substrat-run/vertical-egress": patch
---

D-86: a team's public reads per app and host — `GET /tenants/:id/public-reads` on the control plane, read from the egress meter when its dataset is named, and a card on the dashboard's Pulse view that shows only when the plane answers. The egress worker meters a public read refused because no budget could count it as `unbudgeted`, so the card's over-budget count is only reads refused for a spent budget.
