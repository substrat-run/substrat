---
'@substrat-run/connector-fortnox': patch
---

The supplier-invoice write-back approves an invoice at most once, and never one whose hold Fortnox refused, as a company whose approval flow names its approvers does: that decision fails at the approval, and the approvers finish in Fortnox (#3452).
