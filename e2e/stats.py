import json, sys, collections
c = collections.OrderedDict()
for l in open(sys.argv[1]):
    r = json.loads(l); x = c.setdefault(r["s"], [0,0])
    x[0]+=1; x[1]+=r["ok"]
for k,(n,ok) in c.items(): print(f"{k}\t{ok}/{n}")
