---
'@substrat-run/model-view': minor
---

The bump classifier reads an app's contracts in `model.json`: an offered contract or member added is minor, and one removed or narrowed, or sending an enum value it did not before, is major. A use added or the plugin marker set is major, a use dropped is minor, and a definition changed is minor. They were judged unread, and so major, before.
