---
"@substrat-run/adapter-cloudflare": patch
---

A directory object's rewind to a time refuses a bookmark that sorts before one the object recorded at or before that time, since it lies earlier than the time asked for. The bookmarks read takes a time and shows the bookmark Cloudflare gives for it and the recorded ones it sorts before, restoring nothing. A rewind's answer says when the object recorded the bookmark it restores to, or null where nothing records it. On a host without point-in-time recovery, the rewind and the read for a time refuse in those words instead of failing.
