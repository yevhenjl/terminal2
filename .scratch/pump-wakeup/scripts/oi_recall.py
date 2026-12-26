# Second half of PLAN.md. (1) OI after the event, from Binance's 5m metrics archive; (2) share of the pumps of quiet coins that were told of before their top.
import sys,io,zipfile,http.client,threading,datetime as d,concurrent.futures as f,urllib.parse
from judge import *
base=first(quiet);need=sorted({(int(Y[i]),int(T[i])//1440+a) for i in base for a in((0,1) if T[i]%1440>1420 else (0,))})
loc=threading.local()
def get(a):
    y,dy=a;date=(d.date(2026,1,1)+d.timedelta(days=dy)).isoformat();s=urllib.parse.quote(S[y])
    for _ in range(4):
        try:
            c_=getattr(loc,'c',None) or http.client.HTTPSConnection('data.binance.vision',timeout=20);loc.c=c_
            c_.request('GET',f'/data/futures/um/daily/metrics/{s}/{s}-metrics-{date}.zip');r=c_.getresponse();b=r.read()
            if r.status!=200:return a,None
            z=zipfile.ZipFile(io.BytesIO(b));o_={}
            for x in z.read(z.namelist()[0]).decode().split('\n')[1:]:
                p=x.split(',')
                if len(p)>3:o_[round((d.datetime.fromisoformat(p[0]+'+00:00').timestamp()-T0)/300)]=float(p[2])
            return a,o_
        except Exception:loc.c=None
    return a,None
OI5={}
with f.ThreadPoolExecutor(12) as p:
    for (y,dy),v in p.map(get,need):
        if v:OI5.setdefault(y,{}).update(v)
# the stamp is taken as the moment of the reading. Before: the last one at or before the event. After: 5-10 min later, and the entry waits for it
V={}
for F_ in sorted(glob.glob(DIR+'/m?.npz')):
    z=np.load(F_);KK,VV=z['k'],z['v']
    for (y,dy),v in zip(KK,VV):V[int(y),int(dy)]=v
rows=[]
for i in base:
    y,t=int(Y[i]),int(T[i]);a=t//5;w=a+2;m=OI5.get(y,{})
    if a not in m or w not in m or m[a]<=0:continue
    k=w*5;v=V.get((y,k//1440))
    if v is None:continue
    j=k%1440;x=k//60;e=v[0][j]
    if not np.isfinite(e) or x>=NH-25:continue
    b=(j//60+1)*60;hi=np.fmax(np.nanmax(v[1][j:b]),np.fmax.reduce(h[x+1:x+25,y]));lw=np.fmin(np.nanmin(v[2][j:b]),np.fmin.reduce(l[x+1:x+25,y]))
    rows.append((t,y,m[w]/m[a]-1,hi/e-1,lw/e-1,c[x+24,y]/e-1))
r=np.array(rows);print('events without a filter',len(base),'with OI and a later entry',len(r))
for t in(True,False):
    q_=(r[:,0]/60<SPLIT)==t
    for n,m in(('all with OI',r[:,2]>-9),('OI +2%',r[:,2]>=.02),('OI +5%',r[:,2]>=.05),('OI below +2%',r[:,2]<.02)):
        z=r[q_&m];print(f"{'Jun-Aug' if t else 'Sep-Dec'} {n:14s} n={len(z):5d} /day={len(z)*SCALE/DAYS[t]:5.1f} +20%:{(z[:,3]>=.2).mean():.3f} -10%:{(z[:,4]<=-.1).mean():.3f} mean {z[:,5].mean()*100:+.2f} med {np.median(z[:,5])*100:+.2f}")
# recall
L48=np.full(c.shape,np.nan);L48[47:]=np.fmin.reduce(W(l,48,axis=0),axis=2);rise=h/L48-1;PU=[]
for y in np.unique(Y).astype(int):
    free=0
    for x in np.flatnonzero((rise[:,y]>=.3)&(T24[:,y]>=3e6)):
        if x<free or x<A0+48 or x>=NH-48:continue
        a=max(free,x-47);g=l[a:x+1,y]
        if np.isnan(g).all():continue
        s=a+int(np.nanargmin(g))
        if s>=x or h[x,y]/l[s,y]-1<.3:continue
        k=s+int(np.argmax(h[s:x+1,y]/l[s,y]-1>=.05));free=x+48
        if T24[k,y]<1e7:pk=s+int(np.nanargmax(h[s:x+48,y]));PU.append((y,s,pk,h[pk,y],l[s,y]))
print('pumps that began below 10M, Jun-Dec, sampled coins',len(PU))
ch=np.load(DIR+'/events.npz')['chosen'];loudk=first(loud)
for n,k in(('no filter',base),('chosen rule',ch),('Impulse as built',loudk)):
    rem=[];gone=[]
    for y,s,pk,top,bot in PU:
        z=k[(Y[k]==y)&(T[k]>=s*60)&(T[k]<(pk+1)*60)]
        if len(z):rem.append(top/EN[z[0]]-1);gone.append(EN[z[0]]/bot-1)
    print(f'{n:18s} told before the top {len(rem)/len(PU):.2f}; already risen (median) +{np.median(gone)*100:.0f}%, still to the top (median) +{np.median(rem)*100:.0f}%')
