# (1) Is the 00 UTC surge of pump starts (Upbit's daily candle opens then) stronger in coins with a KRW market on Upbit? (2) Upbit turnover spike as a trigger, 33 days.
from common import *
import datetime as d
U=json.load(open('md/upbit1h.json'));kr=np.array([s in U for s in S]);print('coins with a KRW market',kr.sum(),'without',(~kr).sum())
big=ok&(R>=.05)&(T24>=1e6)
for n,m in(('KRW on Upbit',kr),('no KRW market',~kr)):
    x,y=np.where(big&m[None]);b=np.bincount(x%24,minlength=24);print(f'{n}: hours of +5% and more, n={len(x)}, share at 00 UTC {b[0]/len(x):.3f} (even spread 0.042); 01 UTC {b[1]/len(x):.3f}')
    cal=np.abs(R7[x,y])<.15;b=np.bincount(x[cal]%24,minlength=24);print(f'   calm coins n={cal.sum()} share at 00 UTC {b[0]/cal.sum():.3f}')
u=np.full(c.shape,np.nan);uc=u.copy();uo=u.copy();ix={s:k for k,s in enumerate(S)}
for s,r in U.items():
    if s not in ix: continue
    for t,cl,op,v in r:
        x=(int(d.datetime.fromisoformat(t+'+00:00').timestamp())-T0)//3600
        if 0<=x<NH: u[x,ix[s]]=v/1350;uc[x,ix[s]]=cl;uo[x,ix[s]]=op
f=np.flatnonzero(np.isfinite(u).any(1))[0];print('Upbit hours',NH-f);u0=np.nan_to_num(u);calm=np.abs(R7)<.15;span=NH-f-168
def ur(K,floor):
    x,y=np.where(ok&calm&(uc/uo-1>=.03)&(u0>=floor));e=x>=f+168;x,y=x[e],y[e]
    k=np.array([u0[a,b]/max(np.median(u0[a-168:a,b]),1) for a,b in zip(x,y)]);x,y=x[k>=K],y[k>=K];z=dedupe(x,y);return x[z],y[z]
show('UPBIT 20x +3% calm, >=200k',*ur(20,2e5),span);show('  10x',*ur(10,2e5),span)
x,y=np.where(ok&calm&(R>=.03)&(q>=3e5)&kr[None]);e=x>=f+168;x,y=x[e],y[e];k=ratio(x,y);x,y=x[k>=20],y[k>=20];z=dedupe(x,y);show('PERP rule, same coins and days',x[z],y[z],span)
