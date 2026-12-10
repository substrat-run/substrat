// For every statement the node suites run: the tables its text names vs. the tables SQLite's own plan opens.
const { createRequire } = require('node:module'); const { join } = require('node:path'); const fs = require('node:fs');
const root = process.env.R795; const Database = createRequire(join(root,'packages/adapter-sqlite/package.json'))('better-sqlite3');
const { tokenizeSql } = require(join(root,'packages/contracts/dist/sql-tokens.js'));
const P = Database.prototype; const real = P.prepare; const seen = new Set(); let busy = false;
const out = process.env.O795 + '/' + process.pid + '.' + Math.random().toString(36).slice(2) + '.ndjson';
P.prepare = function (sql, ...r) {
  const st = real.call(this, sql, ...r);
  if (!busy && typeof sql === 'string' && !seen.has(sql) && /^\s*(select|with|insert|update|delete|replace)/i.test(sql)) {
    seen.add(sql); busy = true;
    try {
      const master = real.call(this, "SELECT name, tbl_name, rootpage, type FROM sqlite_master").all();
      const byRoot = new Map(master.filter(m=>m.rootpage).map(m=>[m.rootpage,m.tbl_name]));
      const ex = real.call(this, 'EXPLAIN ' + sql); let ops; for (let k = 0; k <= 100; k++) { try { ops = ex.all(...Array(k).fill(null)); break; } catch (e) { if (!/Too few/.test(e.message)) throw e; } }
      const plan = new Set();
      for (const o of ops) if (/^(OpenRead|OpenWrite|ReopenIdx|Clear|Destroy)$/.test(o.opcode)) { const p = /^(Clear|Destroy)$/.test(o.opcode) ? o.p1 : o.p2; const db = /^(Clear|Destroy)$/.test(o.opcode) ? o.p2 : o.p3; if (db===0 && byRoot.has(p)) plan.add(byRoot.get(p)); else if (db===0 && p>1) plan.add('?root'+p); }
      const virt = ops.some(o=>o.opcode==='VOpen'||o.opcode==='VUpdate');
      const names = new Set(master.filter(m=>m.type==='table'||m.type==='view').map(m=>m.name.toLowerCase()));
      const toks = new Set(tokenizeSql(sql).flatMap(t=>t.parts??[]).map(t=>t.toLowerCase()).filter(t=>names.has(t)));
      const missing = [...plan].filter(t=>!toks.has(String(t).toLowerCase()));
      fs.appendFileSync(out, JSON.stringify({ missing, virt, write: !st.reader, sql: sql.replace(/\s+/g,' ').slice(0,200), n: plan.size, t: toks.size })+'\n');
    } catch (e) { fs.appendFileSync(out, JSON.stringify({ err: String(e.message).slice(0,120), sql: sql.replace(/\s+/g,' ').slice(0,160) })+'\n'); }
    busy = false;
  }
  return st;
};
