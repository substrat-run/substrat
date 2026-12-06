---
'@substrat-run/router': patch
---

A POST the app answers without reading its body no longer leaves an uncaught "Can't read from request stream after response has been sent" on the router's trace: the router pumps the body to the app itself and lets an unread one go once the response is sent.
