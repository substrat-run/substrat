---
"@substrat-run/adapter-cloudflare": patch
---

The directory and a tenant's directory object look a table up by name (`pragma_table_info`, which every Durable Object runtime allows) instead of reading their whole schema each time. With the tenant summary or the install index on, a tenant's directory object made four such lookups after every write (each mirrored row included) and six in every alarm. A directory with the mirror or the cut-over on read every trigger's definition one lookup at a time each time it started, some 300,000 rows a start. Each installer now reads its triggers once.
