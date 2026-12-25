---
'@substrat-run/dashboard-web': patch
'@substrat-run/dashboard': patch
'@substrat-run/control-plane': patch
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

An app's Settings tab lists the outside apps that may call its API for a person who signs in, edited by whoever may change the app's sign-in settings. The dashboard registers the app's API at its team auth-server beside its MCP endpoint, and delivers the list there, only when that auth-server says it enforces the list and the person's consent; an older one gets the MCP endpoint alone, and the list applies once it is updated. A configure through the control plane now answers what the instance says it enforces (`enforces`), and a configure with no entries only asks.
