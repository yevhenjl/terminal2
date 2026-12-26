# Pumps: +30% from the 48h low, 24h turnover >=3M (as in lib/pumps/detect.ts, without the BTC part). What was the 24h turnover when the coin was first 5% above that low?
from common import *
L48=np.full(c.shape,np.nan);L48[47:]=mn(W(l,48,axis=0),2);rise=h/L48-1
A=[]
for y in range(NS):
    if S[y] in EX: continue
    free=0
    for x in np.flatnonzero((rise[:,y]>=.3)&(T24[:,y]>=3e6)):
        if x<free or x<220: continue
        a=max(free,x-47);g=l[a:x+1,y]
        if np.isnan(g).all(): continue
        s=a+int(np.nanargmin(g))
        if s>=x or h[x,y]/l[s,y]-1<.3: continue
        k=s+int(np.argmax(h[s:x+1,y]/l[s,y]-1>=.05));A.append((x,y,s,k,T24[k,y],abs(c[s-1,y]/c[s-169,y]-1)<.15));free=x+48
A=np.array([(a[3],a[4],a[5]) for a in A]);cal=A[:,2]==1
print('pumps',len(A),'from calm',cal.sum())
for n,m in(('all',cal|True),('from calm',cal),('already moving',~cal)):print(f'{n}: 24h turnover at the first +5% hour <5M {(A[m,1]<5e6).mean():.2f}, <10M {(A[m,1]<1e7).mean():.2f}, <20M {(A[m,1]<2e7).mean():.2f}')
print('first +5% by hour UTC, all',np.bincount(A[:,0].astype(int)%24,minlength=24).tolist());print('calm',np.bincount(A[cal,0].astype(int)%24,minlength=24).tolist())
