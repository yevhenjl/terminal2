# PLAN.md: picks a rule on Jun-Aug, judges it on Sep-Dec. usage: judge.py <minutes dir> [oi]
import sys,glob
from common import *
DIR=sys.argv[1];OI=len(sys.argv)>2
SCALE=1/.4;A0=(1780272000-T0)//3600
def load():
    out=[]
    for f in sorted(glob.glob(DIR+'/m?.npz')):
        z=np.load(f);KK,VV=z['k'],z['v']
        for (y,dy),v in zip(KK,VV):
            x0=dy*24;o_,h_,l_,c_,q_,t_=v.astype(np.float64);pc=c[x0-1,y]
            lo=np.fmin.reduce(W(np.concatenate([np.full(4,pc),l_]),5),axis=1);up=c_/lo-1
            for k in np.flatnonzero(up>=.05):
                x=x0+k//60
                if x>=NH-25 or not np.isfinite(R7[x,y]):continue
                e=o_[k+1] if k<1439 and np.isfinite(o_[k+1]) else c_[k];a,b=k+1,(k//60+1)*60;mm=k%60
                t24=T24[x-1,y]-q[x-24,y]*(mm+1)/60+np.nansum(q_[k-mm:k+1])
                q5=np.nansum(q_[max(0,k-4):k+1]);med=max(np.median(q[x-168:x,y]),1)
                hi=np.fmax(np.nanmax(h_[a:b]) if a<b else 0,np.fmax.reduce(h[x+1:x+25,y]));lw=np.fmin(np.nanmin(l_[a:b]) if a<b else 9e9,np.fmin.reduce(l[x+1:x+25,y]))
                out.append((x0*60+k,y,e,up[k],t24,q5,q5/(med/12),abs(R7[x,y])<.15,hi/e-1,lw/e-1,c[x+24,y]/e-1,np.nansum(t_[max(0,k-4):k+1])/max(q5,1)))
    a=np.array(out);return a[np.lexsort((a[:,0],a[:,1]))]
T,Y,EN,UP5,D24,Q5,RAT,CALM,HI,LO,RET,TB=load().T
fin=np.isfinite(RET)&np.isfinite(HI);quiet=fin&(D24>=3e5)&(D24<1e7);loud=fin&(D24>=1e7)
def first(m):
    k=np.flatnonzero(m);keep=[];last={}
    for i in k:
        if T[i]-last.get(Y[i],-1e9)>=1440:keep.append(i);last[Y[i]]=T[i]
    return np.array(keep,int)
TR=T/60<SPLIT;DAYS={True:(SPLIT-A0)/24,False:(NH-24-SPLIT)/24}
def stat(k,train):
    k=k[TR[k]==train];return dict(n=len(k),day=len(k)*SCALE/DAYS[train],p20=(HI[k]>=.2).mean(),p10=(HI[k]>=.1).mean(),d10=(LO[k]<=-.1).mean(),mean=RET[k].mean()*100,med=np.median(RET[k])*100,k=k)
def line(n,s):print(f"{n:40s} n={s['n']:5d} /day={s['day']:5.1f} +10%:{s['p10']:.3f} +20%:{s['p20']:.3f} -10%:{s['d10']:.3f} mean {s['mean']:+.2f} med {s['med']:+.2f}")
def diff(a,b,f=lambda k:(HI[k]>=.2).astype(float)):  # bootstrap over days, both sides on the same days
    d=np.unique(np.concatenate([T[a],T[b]])//1440);ix={v:i for i,v in enumerate(d)}
    def agg(k):
        s=np.zeros(len(d));m=np.zeros(len(d));np.add.at(s,[ix[v] for v in T[k]//1440],f(k));np.add.at(m,[ix[v] for v in T[k]//1440],1);return s,m
    (s1,m1),(s2,m2)=agg(a),agg(b);r=rng.integers(0,len(d),(2000,len(d)));v=s1[r].sum(1)/m1[r].sum(1)-s2[r].sum(1)/m2[r].sum(1)
    return s1.sum()/m1.sum()-s2.sum()/m2.sum(),*np.percentile(v,[2.5,97.5])
if __name__=='__main__':
    print('raw minutes',len(T));base=first(quiet);imp=first(loud);LAB={True:'Jun-Aug',False:'Sep-Dec'}
    for t in(True,False):line('no filter, <10M '+LAB[t],stat(base,t));line('Impulse as built, >=10M '+LAB[t],stat(imp,t))
    G=[]
    for K in(0,10,20,50,100):
        for A in(0,25e3,50e3,100e3,200e3):
            for C in(0,1):
                k=first(quiet&(RAT>=K)&(Q5>=A)&((CALM==1)|(C==0)));s=stat(k,True);G.append((s['p20'] if 3<=s['day']<=10 else -1,s['p20'],K,A,C,k))
    G.sort(key=lambda g:-g[0]);print('rules with 3-10 a day on Jun-Aug:',sum(g[0]>=0 for g in G),'of',len(G))
    for g in G[:6]:
        for t in(True,False):line(f' {g[2]}x, 5m>={g[3]/1e3:.0f}k{", calm" if g[4] else ""} {LAB[t]}',stat(g[5],t))
    b=G[0][5];te=lambda k:k[~TR[k]]
    print('CHOSEN',G[0][2:5]);print('Sep-Dec +20%% share, chosen minus no filter: %+.3f [%+.3f, %+.3f]'%diff(te(b),te(base)));print('Sep-Dec +20%% share, chosen minus Impulse:   %+.3f [%+.3f, %+.3f]'%diff(te(b),te(imp)))
    print('spread of the Sep-Dec +20% share over all the rules:',' '.join(f"{stat(g[5],False)['p20']:.2f}" for g in G))
    np.savez(DIR+'/events.npz',T=T,Y=Y,quiet=quiet,chosen=b,base=base)
