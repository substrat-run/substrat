---
"@substrat-run/adapter-cloudflare": patch
---

A tenant's directory object checks whether a table exists by reading one row of `pragma_table_list`, not the whole schema. With the tenant summary or the install index on, it made four such checks after every write, each mirrored row included, and six in every alarm, and each check read every table, index and trigger the object holds.
