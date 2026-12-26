# Independent re-count of the 38.2% pattern from minute candles + the same events with every later minute mirrored at random (no memory, real volatility path)
import sys,numpy as np
sys.path.insert(0,'/Users/yevhen/apps/terminal/.scratch/pump-wakeup/scripts')
from common import T24
z=np.load(sys.argv[1]);K,V=z['k'],z['v'];rng=np.random.default_rng(7);N=12;rows=[]
first=lambda m:np.where(m.any(-1),m.argmax(-1),10**6)
for (y,dy),v in zip(K.tolist(),V):
    a=v[:3].astype(float)
    if np.isnan(a).mean()>.05: continue
    if np.isnan(a).any():
        c=a[2];g=np.where(np.isnan(c),0,np.arange(1440));np.maximum.accumulate(g,out=g);f=c[g];b=np.isnan(c);a[:,b]=f[b]
        if np.isnan(a).any(): continue
    for side in(1,-1):
        H,L,C=(a[0],a[1],a[2]) if side>0 else(-a[1],-a[0],-a[2]);last=-999
        lo=np.full(1440,np.nan);lo[4:]=np.lib.stride_tricks.sliding_window_view(L,5).min(1)
        for k0 in np.flatnonzero((C-lo)/np.abs(lo)>=.05):
            if k0<60 or k0>=1200 or k0-last<240 or not T24[dy*24+k0//60-1,y]>=1e7: continue
            last=k0;ia=k0-60+int(L[k0-60:k0+1].argmin());A=L[ia];B=H[ia:k0+1].max()
            for k in range(k0+1,min(k0+121,1440)):
                B=max(B,H[k])
                if (B-C[k])/(B-A)>=.382: break
            else: continue
            if C[k]<=A or k>=1438: continue
            e=min(k+241,1440);cp=C[k:e-1];h,l,c=H[k+1:e]/cp,L[k+1:e]/cp,C[k+1:e]/cp
            if side<0:h,l,c=[x for x in(L[k+1:e]/cp,H[k+1:e]/cp,c)]  # as positive prices: h is the high of the real price
            fl=rng.random((N,len(c)))<.5;fl[0]=False
            hh,ll,cc=np.where(fl,2-l,h),np.where(fl,2-h,l),np.where(fl,2-c,c)
            path=np.cumprod(cc,1)*abs(C[k]);prev=np.c_[np.full(N,abs(C[k])),path[:,:-1]];up,dn=hh*prev,ll*prev
            if side<0: up,dn,path=-dn,-up,-path
            s=first(dn<=A);out=[dy,y,side,k-k0]
            for tg in(B,B+.5*(B-A)):
                g=first(up>tg);w=g<s;res=w|(s<10**6);p=(C[k]-A)/(tg-A);r=(np.where(w,tg,np.where(s<10**6,A,path[:,-1]))-C[k])/(C[k]-A)
                n=res[1:].sum();out+=[p,w[0],res[0],r[0],w[1:].sum(),n,r[1:].mean()]
            rows.append(out)
np.save(sys.argv[2],np.array(rows));print(sys.argv[1],len(rows))
