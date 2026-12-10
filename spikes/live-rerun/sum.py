import json,glob,collections
rows={}; err=collections.Counter()
for f in glob.glob('/tmp/c795/*'):
    for l in open(f):
        o=json.loads(l)
        if 'err' in o: err[o['err'][:60]]+=1; continue
        rows[(o['sql'])]=o
print(len(rows),'distinct statements',sum(r['write'] for r in rows.values()),'writes; virt',sum(r['virt'] for r in rows.values()))
m=[r for r in rows.values() if r['missing']]
print('missing',len(m)); c=collections.Counter()
for r in m: c[(r['write'],tuple(r['missing'])[:4])]+=1
for k,v in c.most_common(25): print(v,k)
for r in [x for x in m if not x['write']][:12]: print(r['missing'],r['sql'][:150])
print(err.most_common(5))
