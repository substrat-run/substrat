---
'@substrat-run/adapter-cloudflare': patch
---

A forced rewind of a cut-over tenant's directory object whose reply is lost no longer lets a drain answer read before it skip the object's next write: the directory drops an owed-write answer read before the rewind's hold ended, the rewound object answers no owed read, and after a lost reply the directory waits until the object is past the call and asks for the refill.
