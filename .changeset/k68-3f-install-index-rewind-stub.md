---
'@substrat-run/adapter-cloudflare': patch
---

After a tenant directory object is rewound, the directory asks it to send its apps to their install indexes again through a new stub each time, and an object whose projection is off answers at once (K-68 step 3f).
