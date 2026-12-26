import numpy as np,json,warnings;warnings.filterwarnings('ignore')
M='/Users/yevhen/apps/terminal/data/pumps/market/'
J=json.load(open(M+'panel.json'));S=J['syms'];T0=J['t0'];EX={'XAUTUSDT','PAXGUSDT','BTCDOMUSDT','DEFIUSDT','USDEXUSDT','USDBRLUSDT','BTCUSDT'}
P=np.load(M+'p_fut.npy',mmap_mode='r');o,h,l,c,q=[np.array(P[k],dtype=np.float64) for k in range(5)];q=np.nan_to_num(q)
NH,NS=c.shape;SPLIT=(1788220800-T0)//3600  # 1 Sep 2026
W=np.lib.stride_tricks.sliding_window_view
def fwd(a,f,n=24):
    r=np.full(a.shape,np.nan);r[:NH-n]=f(W(a,n,axis=0)[1:NH-n+1],axis=2);return r
mx=lambda a,axis:np.fmax.reduce(a,axis=axis);mn=lambda a,axis:np.fmin.reduce(a,axis=axis)
UP=fwd(h,mx)/c-1;DN=fwd(l,mn)/c-1;F=np.full(c.shape,np.nan);F[:-24]=c[24:]/c[:-24]-1
R=np.full(c.shape,np.nan);R[1:]=c[1:]/c[:-1]-1
R7=np.full(c.shape,np.nan);R7[169:]=c[168:-1]/c[:-169]-1
cs=np.vstack([np.zeros(NS),np.cumsum(q,0)]);T24=np.full(c.shape,np.nan);T24[23:]=cs[24:]-cs[:-24]
ok=np.isfinite(F)&np.isfinite(R7)&~np.array([s in EX for s in S])[None]
rng=np.random.default_rng(1)
def ratio(i,j):  # turnover of the hour against the median hour of the 7 days before
    return np.array([q[a,b]/max(np.median(q[a-168:a,b]),1) for a,b in zip(i,j)])
def dedupe(i,j):
    k=np.lexsort((i,j));keep=[];last={}
    for x in k:
        if i[x]-last.get(j[x],-99)>=24: keep.append(x);last[j[x]]=i[x]
    return np.array(keep,int)
def show(n,i,j,span=None):
    if len(i)<8: print(f'{n:46s} n={len(i)}');return
    u,w,f=UP[i,j],DN[i,j],F[i,j];d=i//24;D=[f[d==k] for k in np.unique(d)];s=np.array([x.sum() for x in D]);m=np.array([len(x) for x in D]);b=rng.integers(0,len(D),(1000,len(D)));bs=s[b].sum(1)/m[b].sum(1)*100
    print(f'{n:46s} n={len(i):6d} /day={len(i)/((span or NH-192)/24):5.2f} max24h +10%:{(u>=.1).mean():.2f} +20%:{(u>=.2).mean():.2f} +30%:{(u>=.3).mean():.2f} | min -10%:{(w<=-.1).mean():.2f} -20%:{(w<=-.2).mean():.2f} | 24h mean {f.mean()*100:+.2f} [{np.percentile(bs,2.5):+.2f},{np.percentile(bs,97.5):+.2f}] median {np.median(f)*100:+.2f}')
