import json,datetime as d
T=lambda ms:d.datetime.fromtimestamp(ms/1000,d.timezone.utc).strftime('%d %H:%M')
for s,f in (('MOVEUSDT','move1m.json'),('SKYAIUSDT','sky1m.json')):
    m=json.load(open('md/'+f)); k5=json.load(open(f'md/{s}_klines_5m.json')); t0=m[0][0]
    low=min(float(x[3]) for x in m[:60]); base=float(m[60][1]) if s=='MOVEUSDT' else None
    pre=[(x[0],float(x[7])) for x in k5 if x[0]<t0]
    q=dict((x[0],float(x[7])) for x in m); seen={}; imp=[]
    for i,x in enumerate(m):
        t=x[0]; v=sum(a for b,a in pre if b>t-864e5)+sum(float(y[7]) for y in m[:i+1])
        w=m[max(0,i-5):i+1]; up=(float(x[2])/min(float(y[3]) for y in w)-1)*100
        for n,lim in (('5M in-play',5e6),('10M impulse',10e6),('20M universe',20e6)):
            if v>=lim and n not in seen: seen[n]=(T(t),x[4])
        if up>=5:
            if not imp or t-imp[-1][1]>15*6e4: imp.append([T(t),t,round(up,1),x[4],round(v/1e6,2)])
            else: imp[-1][1]=t
    print(s,seen); print(' 5%-in-5m rises (time, pct, close, 24h turnover M):',[(a[0],a[2],a[3],a[4]) for a in imp])
r=json.load(open('md/all1h.json'))
def rng(t):  # range rank among >=5M at end of hour t
    o=[]
    for s,k in r.items():
        w=[x for x in k or [] if t-23*36e5<=x[0]<=t]
        if len(w)==24 and sum(float(x[7]) for x in w)>=5e6: o.append((max(float(x[2]) for x in w)/min(float(x[3]) for x in w)-1,s))
    return sorted(o,reverse=True)
b=int(d.datetime(2026,12,26,tzinfo=d.timezone.utc).timestamp()*1000)
for h in (-4,-1,0,1,2,5,8):
    o=rng(b+h*36e5); print('end of hour',T(b+h*36e5),'10th range %.1f%%'%(o[9][0]*100),{s:next(((i+1,round(x*100,1)) for i,(x,y) in enumerate(o) if y==s),'below 5M') for s in ('MOVEUSDT','SKYAIUSDT')})
g=sorted(((float(k[-1][4])/float(k[-11][1])-1)*100,s) for s,k in r.items() if k and len(k)>10)[::-1][:12]; print('top gainers since 00:00',[(s,round(x,1)) for x,s in g])
