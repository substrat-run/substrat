---
"@substrat-run/dashboard": patch
---

Uninstalling a plugin offers its data for export first, and the delete is refused (412, `plugin_export_not_offered`) without the admin's confirmation that it was offered (D-84, #3616).
