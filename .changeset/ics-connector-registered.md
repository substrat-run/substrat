---
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

The iCal connector is registered (#3562): an app's tenant can connect a Google, Outlook or iCloud calendar from its secret iCal address, through a door in the dashboard. Test connection names the calendar and counts its events, a bound scope is polled every 30 minutes, and the address is sent only to its own host, never shown again once saved, and named in no answer, record or log line.
