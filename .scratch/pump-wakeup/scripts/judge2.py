# PLAN2.md: 30 definitions of a fast move at the same number of messages. usage: judge2.py <minutes dir>
import sys,glob
from common import *
DIR=sys.argv[1];SCALE=1/.4;A0=(1780272000-T0)//3600;WS=(5,15,60,240)
coins=np.sort(np.random.default_rng(26).permutation(NS)[:int(NS*.4)])
SD=np.full(c.shape,np.nan);lr=np.log(1+R)
for y in coins:
    z=W(lr[:,y],168);SD[168:,y]=np.nanstd(z[:-1],axis=1)
def roll(a,w,f):  # trailing extreme over w minutes, by doubling
    r=a.copy();n=1
    while n<w:
        s=min(n,w-n);r[s:]=f(r[s:],r[:-s].copy());n+=s
    return r
K,V=[],[]
for p in sorted(glob.glob(DIR+'/a?.npz')):
    z=np.load(p);K+=[tuple(map(int,k)) for k in z['k']];V.append(z['v'])
IDX={k:(i,j) for i,j,k in ((i,j,k) for (i,j),k in zip(((i,j) for i,v in enumerate(V) for j in range(len(v))),K))}
# per 5-minute block and side: the largest move of each window at a minute's close, its minute and price
rec=[]
for (y,dy),(i,j) in IDX.items():
    x0=dy*24;cur=V[i][j].astype(np.float64);pv=IDX.get((y,dy-1))
    if pv:prev=V[pv[0]][pv[1]][:,-240:].astype(np.float64)
    else:prev=np.repeat(np.stack([h[x0-4:x0,y],l[x0-4:x0,y],c[x0-4:x0,y]]),60,axis=1)
    a=np.concatenate([prev,cur],axis=1);ups=[];dns=[]
    for w in WS:
        lo=roll(np.where(np.isfinite(a[1]),a[1],np.inf),w,np.minimum)[240:];hi=roll(np.where(np.isfinite(a[0]),a[0],-np.inf),w,np.maximum)[240:]
        ups.append(cur[2]/lo-1);dns.append(1-cur[2]/hi)
    for side,m in((1,np.nan_to_num(np.array(ups),posinf=0,neginf=0)),(-1,np.nan_to_num(np.array(dns),posinf=0,neginf=0))):
        if m.max()<.03:continue
        b=m.reshape(4,288,5);q_=b.max(2);keep=np.flatnonzero(q_.max(0)>=.03)
        for k in keep:rec.append((x0*60+k*5+4,y,side,*q_[:,k],cur[2,k*5+4]))
E=np.array(rec);E=E[np.lexsort((E[:,0],E[:,2],E[:,1]))];del V
T,Y,SIDE=E[:,0].astype(int),E[:,1].astype(int),E[:,2].astype(int);MV=E[:,3:7];PX=E[:,7];HR=T//60
T24P=np.where(HR>0,T24[np.maximum(HR-1,0),Y],np.nan);SG=SD[HR,Y][:,None]*np.sqrt(np.array(WS)/60)[None]
g=np.isfinite(PX)&np.isfinite(T24P)&(HR<NH-25)&(HR>=A0);print('blocks',len(E),'usable',g.sum())
def alerts(score,th,fl):
    k=np.flatnonzero(g&(score>=th)&(T24P>=fl));keep=[];last={}
    for i in k:
        key=(Y[i],SIDE[i])
        if T[i]-last.get(key,-10**9)>=1440:keep.append(i);last[key]=T[i]
    return np.array(keep,int)
# legs of 20% from the extreme of 48 hours
LG=[]
L48=np.full(c.shape,np.nan);H48=L48.copy();L48[47:]=np.fmin.reduce(W(l,48,axis=0),axis=2);H48[47:]=np.fmax.reduce(W(h,48,axis=0),axis=2)
for y in coins:
    if S[y] in EX:continue
    for side in(1,-1):
        hit=(h[:,y]/L48[:,y]-1>=.2) if side>0 else (1-l[:,y]/H48[:,y]>=.2);free=0
        for x in np.flatnonzero(hit&(T24[:,y]>=3e6)):
            if x<free or x<A0+48 or x>=NH-26:continue
            a=max(free,x-47);w=(l if side>0 else h)[a:x+1,y]
            if np.isnan(w).all():continue
            s=a+int(np.nanargmin(w) if side>0 else np.nanargmax(w))
            if s>=x or (h[x,y]/l[s,y]-1<.2 if side>0 else 1-l[x,y]/h[s,y]<.2):continue
            r=(h if side>0 else l)[x:x+24,y];e=x+int(np.nanargmax(r) if side>0 else np.nanargmin(r));LG.append((y,side,s,e,h[e,y] if side>0 else l[e,y]));free=e+1
LG=np.array(LG);Ltr=LG[:,3]<SPLIT;print('legs: pumps',int((LG[:,1]>0).sum()),'dumps',int((LG[:,1]<0).sum()))
def left(k):  # what remained at the first message inside each leg, NaN without one
    by={}
    for i in k:by.setdefault((Y[i],SIDE[i]),[]).append(i)
    out=np.full(len(LG),np.nan)
    for n,(y,side,s,e,px) in enumerate(LG):
        for i in by.get((int(y),int(side)),()):
            if s<=HR[i]<=e:out[n]=side*(px/PX[i]-1);break
    return out
def follow(k):
    x,y,sd=HR[k],Y[k],SIDE[k];hi=np.array([np.nanmax(h[a+1:a+25,b]) for a,b in zip(x,y)])/PX[k]-1;lo=np.array([np.nanmin(l[a+1:a+25,b]) for a,b in zip(x,y)])/PX[k]-1
    return np.where(sd>0,hi,-lo)>=.1,np.where(sd>0,-lo,hi)>=.1,sd*(c[x+24,y]/PX[k]-1)
P_=MV*100;Z=np.where(MV>=.03,MV/SG,0)
D={}
for f_ in(1e7,3e6,3e5):
    for n,w in enumerate(WS):D[f'{w}m %',f_]=P_[:,n];D[f'{w}m sigma',f_]=Z[:,n]
    D['5m or 60m',f_]=np.maximum(P_[:,0]/5,P_[:,2]/10);D['5m or 240m',f_]=np.maximum(P_[:,0]/5,P_[:,3]/15)
now=alerts(P_[:,0],5,1e7);tr=lambda k:HR[k]<SPLIT;N=tr(now).sum();DAYS=((SPLIT-A0)/24,(NH-25-SPLIT)/24)
def fit(s,fl):
    v=s[g&(T24P>=fl)&(HR<SPLIT)];lo,hi=np.quantile(v,.3),v.max()
    for _ in range(14):
        m=(lo+hi)/2;n=tr(alerts(s,m,fl)).sum()
        if n>N:lo=m
        else:hi=m
    return hi
def row(n,k,t):
    m=Ltr==t;r=left(k)[m];kk=k[tr(k)==t];a,b,q_=follow(kk);pu=LG[m,1]>0;w=lambda z:np.nan_to_num(z,nan=-1)
    return dict(main=(w(r)>=.1).mean(),p5=(w(r)>=.05).mean(),pump=(w(r[pu])>=.1).mean(),dump=(w(r[~pu])>=.1).mean(),any=(w(r)>-1).mean(),day=len(kk)*SCALE/DAYS[0 if t else 1],cont=a.mean(),anti=b.mean(),mean=q_.mean()*100)
def show(n,d):print(f"{n:30s} /day {d['day']:5.1f} | left>=10% {d['main']:.3f} (pumps {d['pump']:.3f} dumps {d['dump']:.3f}) left>=5% {d['p5']:.3f} told {d['any']:.3f} | goes on 10% {d['cont']:.3f} against {d['anti']:.3f} mean {d['mean']:+.2f}")
if __name__=='__main__':
    R_=[]
    for (n,fl),s in D.items():
        th=fit(s,fl);k=alerts(s,th,fl);R_.append((row(n,k,True)['main'],n,fl,th,k))
    R_.sort(key=lambda r:-r[0]);show('NOW 5m 5% 10M Jun-Aug',row('',now,True));show('NOW 5m 5% 10M Sep-Dec',row('',now,False))
    for r in R_:
        lab=f'{r[1]} >={r[3]:.2f} {r[2]/1e6:g}M'
        if r is R_[0]:show(lab+' J-A',row('',r[4],True))
        show(lab+' S-D',row('',r[4],False))
    b=R_[0];print('CHOSEN',b[1:4])
    m=~Ltr;A=np.nan_to_num(left(b[4])[m],nan=-1)>=.1;B=np.nan_to_num(left(now)[m],nan=-1)>=.1;d=LG[m,2]//24;u=np.unique(d);f=lambda v:np.array([v[d==i].sum() for i in u]);x=f(A.astype(float)-B);n_=f(np.ones(len(d)));q=rng.integers(0,len(u),(4000,len(u)));v=x[q].sum(1)/n_[q].sum(1)
    print('Sep-Dec main, chosen minus now: %+.3f [%+.3f, %+.3f]'%(x.sum()/n_.sum(),*np.percentile(v,[2.5,97.5])))
    k1=b[4][~tr(b[4])];k0=now[~tr(now)];a1,a0=follow(k1)[0].astype(float),follow(k0)[0].astype(float);d1,d0=HR[k1]//24,HR[k0]//24;u=np.unique(np.r_[d1,d0]);F=lambda v,d:np.array([v[d==i].sum() for i in u]);q=rng.integers(0,len(u),(4000,len(u)));s1,m1,s0,m0=F(a1,d1),F(a1*0+1,d1),F(a0,d0),F(a0*0+1,d0);v=s1[q].sum(1)/m1[q].sum(1)-s0[q].sum(1)/m0[q].sum(1)
    print('Sep-Dec goes on 10%%, chosen minus now: %+.3f [%+.3f, %+.3f]'%(a1.mean()-a0.mean(),*np.percentile(v,[2.5,97.5])))
    np.savez(DIR+'/legs.npz',LG=LG)
