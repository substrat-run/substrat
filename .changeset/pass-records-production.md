---
"@substrat-run/control-plane": patch
---

Production records each container pass (D-85, `VERTICAL_PASS_RECORDS=on`): a pushed app's scopes write a closed record for every container pass at the script's next upload or serve. An app with no container job writes nothing.
