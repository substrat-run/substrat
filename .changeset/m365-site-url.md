---
'@substrat-run/connector-microsoft365': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

Microsoft 365's SharePoint site is optional (a connection that only sends mail names none), and a sharing link pasted as the site (`/:f:/s/Team/…`) is refused on save and on Test connection, naming the site address to give instead; `/s/<name>` is read as `/sites/<name>`. In the dashboard, a provider with no activity view no longer empties the connection's drawer, and Rotate starts from the identifiers the connection holds, so one field can be changed without disconnecting.
