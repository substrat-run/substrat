---
'@substrat-run/control-plane': minor
'@substrat-run/control-plane-api': minor
---

The platform can keep a fifth of its daily mail quota for sign-in mail, so one app's batch no longer stops people from signing in (#4374). The senders behind `send-email` and `connect-link-send` are told which app the mail is for. Off until the quota is set.
