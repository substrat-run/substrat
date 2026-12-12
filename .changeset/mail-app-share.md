---
'@substrat-run/control-plane': minor
'@substrat-run/control-plane-api': minor
---

Each tenant's app can have a daily share of the platform's mail quota (`PLATFORM_MAIL_APP_SHARE`), so one app's batch waits for tomorrow instead of using the day up for every other app (#4374). Over its share, an app's mail waits as for a spent quota. The senders behind `send-email` and `connect-link-send` are told whose tenant the mail is for. Off until the setting names a share.
