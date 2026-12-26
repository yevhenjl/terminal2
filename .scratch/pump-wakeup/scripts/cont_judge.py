import sys
from common import *
DIR=sys.argv[1];A=np.vstack([np.load(f'{DIR}/c{p}.npy') for p in range(int(sys.argv[2]))]);A=A[np.argsort(A[:,0])]
t,y,sd,kd=A[:,0].astype(int),A[:,1].astype(int),A[:,2],A[:,3].astype(int);x=t//60;RES=A[:,8:12];tr=x<SPLIT;dy=t//1440
def ci(v,d):
    u,i=np.unique(d,return_inverse=True);s=np.bincount(i,v);n=np.bincount(i);q=rng.integers(0,len(u),(3000,len(u)));z=s[q].sum(1)/n[q].sum(1);return np.percentile(z,[2.5,97.5])*100
EXN=('+4.5/-3.2','+3.0/-3.2','+6.0/-3.2','+4.5/-6.2');BE=(3.2/7.7,3.2/6.2,3.2/9.2,6.2/10.7);TPN=(.045,.03,.06,.045)
def line(n,m):
    for e in range(4):
        v=RES[m,e];lo,hi=ci(v,dy[m]);print(f'{n:28s} {EXN[e]:9s} n={m.sum():5d} full take {(v>=TPN[e]-1e-9).mean():.3f} (break-even {BE[e]:.3f}) mean {v.mean()*100:+.2f}% [{lo:+.2f},{hi:+.2f}]')
        if n[0]==' ':break
for p,m in(('Jun-Aug',tr),('Sep-Dec',~tr)):
    print('==',p)
    for k,kn in enumerate(('chase','breakout','pullback')):line(kn,m&(kd==k))
    for k,kn in enumerate(('chase','breakout','pullback')):
        for s in(1,-1):line(f'  {kn} {"long" if s>0 else "short"}',m&(kd==k)&(sd==s))
# features, all known at the entry: hourly ones from the last closed hour
p=x-1;b=S.index('BTCUSDT');lr=np.log(1+R);sg7=np.array([np.nanstd(lr[a-168:a+1,j]) for a,j in zip(p,y)]);R4=np.full(c.shape,np.nan);R4[4:]=c[4:]/c[:-4]-1
br=np.nanmean(np.where(np.isfinite(R4),R4>0,np.nan),axis=1);tb=np.array(P[6],dtype=np.float64);q4=np.array([np.nansum(q[a-3:a+1,j]) for a,j in zip(p,y)]);t4=np.array([np.nansum(tb[a-3:a+1,j]) for a,j in zip(p,y)]);med=np.array([np.median(q[a-168:a-4,j]) for a,j in zip(p,y)])
fz=np.load(M+'funding.npz');fn=set(fz.files);fr=np.full(len(x),np.nan)
for j in np.unique(y):
    if S[j] in fn:
        a=fz[S[j]];i=np.searchsorted(a[:,0],T0+t[y==j]*60,side='right')-1;ok_=(i>=0)&(T0+t[y==j]*60-a[np.maximum(i,0),0]<9*3600);fr[y==j]=np.where(ok_,a[np.maximum(i,0),2],np.nan)
sp=np.load(M+'p_spot.npy',mmap_mode='r');sc=np.array(sp[3]);sq=np.nan_to_num(np.array(sp[4]));s4=np.array([sq[a-3:a+1,j].sum() for a,j in zip(p,y)])
FE={'leg':np.log(A[:,4]+1e-3),'age':np.log(A[:,5]+1),'retrace':np.clip(A[:,6],0,2),'from start':A[:,7],'volatility 7d':np.log(sg7),'leg/volatility':A[:,4]/sg7/2,'turnover x usual':np.log((q4/4+1)/(med+1)),'turnover 24h':np.log(T24[p,y]),'taker side':(t4/np.maximum(q4,1)-.5)*sd,'ret 7d side':np.log1p(R7[x,y])*sd,'BTC 1h side':R[p,b]*sd,'BTC 4h side':R4[p,b]*sd,'breadth side':(br[p]-.5)*sd,'funding side':fr*sd,'spot premium side':(sc[p,y]/c[p,y]-1)*sd,'spot share':np.where(s4>0,s4/np.maximum(q4,1),np.nan),'00 UTC':(x%24==0)*1.,'long':sd,'breakout':(kd==1)*1.,'pullback':(kd==2)*1.}
X_=np.array(list(FE.values())).T;mu=np.nanmean(X_[tr],0);s_=np.nanstd(X_[tr],0)+1e-12;Zz=np.nan_to_num(np.clip((X_-mu)/s_,-4,4));win=(RES[:,0]>=.045-1e-9).astype(float)
def auc(v,l):
    r=np.empty(len(v));o_=np.argsort(v,kind='stable');r[o_]=np.arange(1,len(v)+1);n=l.sum();return (r[l>0].sum()-n*(n+1)/2)/(n*(len(l)-n))
def fit(Zt,l,lam=20.):
    Q=np.c_[np.ones(len(Zt)),Zt];w=np.zeros(Q.shape[1]);G=np.eye(len(w))*lam;G[0,0]=0
    for _ in range(25):
        pr=1/(1+np.exp(-Q@w));w-=np.linalg.solve((Q*(pr*(1-pr))[:,None]).T@Q+G,Q.T@(pr-l)+G@w)
    return w
w=fit(Zz[tr],win[tr]);sc_=np.c_[np.ones(len(Zz)),Zz]@w;te=~tr
print('\nmodel: AUC Jun-Aug %.3f, Sep-Dec %.3f'%(auc(sc_[tr],win[tr]),auc(sc_[te],win[te])))
cut=np.quantile(sc_[tr],[.2,.4,.6,.8]);g=np.digitize(sc_,cut)
for k in range(5):
    m=te&(g==k)
    if m.sum()>10:lo,hi=ci(RES[m,0],dy[m]);print(f'Sep-Dec fifth {k+1} (cuts of Jun-Aug) n={m.sum():5d} full take {win[m].mean():.3f} mean {RES[m,0].mean()*100:+.2f}% [{lo:+.2f},{hi:+.2f}]')
print('feature: weight | take share low third -> high third, Jun-Aug; Sep-Dec')
for i in np.argsort(-np.abs(w[1:])):
    n=list(FE)[i];v=X_[:,i];o_=[]
    for m in(tr,te):
        f=np.isfinite(v)&m
        if f.sum()<60:o_.append('no data');continue
        a,b_=np.quantile(v[f],[1/3,2/3]);o_.append(f'{win[f&(v<=a)].mean():.3f} -> {win[f&(v>=b_)].mean():.3f}')
    print(f'  {n:18s} {w[i+1]:+.2f} | {o_[0]} ; {o_[1]}')
