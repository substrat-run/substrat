---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/engine-invoicing": patch
"@substrat-run/engine-notifications": patch
---

Include declared receiver payload schemas in AsyncAPI when the app has no declared sender payload. Invoicing uses its existing input parsers and notifications uses the platform's email-outcome schema.
