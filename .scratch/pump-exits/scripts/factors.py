# PLAN2.md: does order flow, depth, OI or another market tell good trades after a jerk from bad ones? usage: factors.py <out dir> <ctx dir>
import sys,glob,json,io,zipfile,urllib.request as u,os,datetime as d,numpy as np,warnings;warnings.filterwarnings('ignore')
OUT,CTX=sys.argv[1:3];M='/Users/yevhen/apps/terminal/data/pumps/market/';J=json.load(open(M+'panel.json'));T0=J['t0'];rng=np.random.default_rng(3)
def btc():  # 1m closes of BTC from the first of January on
    p=CTX+'/btc.npy'
    if os.path.exists(p):return np.load(p)
    a=np.full(366*1440,np.nan)
    days=[('monthly',f'2026-{m:02d}') for m in range(1,12)]+[('daily',f'2026-12-{x:02d}') for x in range(1,25)]
    for k,t in days:
        z=zipfile.ZipFile(io.BytesIO(u.urlopen(f'https://data.binance.vision/data/futures/um/{k}/klines/BTCUSDT/1m/BTCUSDT-1m-{t}.zip',timeout=60).read()))
        for x in z.read(z.namelist()[0]).split(b'\n'):
            if x[:1].isdigit():x=x.split(b',');a[int(x[0])//60000-T0//60]=float(x[4])
    np.save(p,a);return a
B=btc();C=np.load(M+'p_fut.npy',mmap_mode='r')[3];K=[];V=[]
for f in sorted(glob.glob(CTX+'/c?.npz')):z=np.load(f);K.append(z['k']);V.append(z['v'])
K=np.vstack(K);V=np.vstack(V).astype(np.float64);at={(int(k[0]),int(k[1]),int(k[2]),int(k[3])):i for i,k in enumerate(K)}
def last(a,i,n=6):  # the newest known value of the last n minutes
    w=a[max(0,i-n+1):i+1];w=w[np.isfinite(w)];return w[-1] if len(w) else np.nan
S=lambda a,i,n:np.nansum(a[max(0,i-n+1):i+1]);lg=lambda x:np.log(x) if x>0 else np.nan
allt=np.sort(K[:,0]);NAMES=[];rows=[];meta=[]
G={'База':['ход','стоп','оборот 24ч','волатильность 7д','минут до входа','памп'],
 'Рыночные ордера':['покупки 1м','покупки 5м','покупки 15м','оборот 5м к часу','размер сделки к часу','оборот отката к ходу'],
 'Лимитные ордера':['глубина 0,2%','глубина 1%','глубина 5%','глубина 1% к обороту','глубина 1% за 10м','перекос 1% за 10м'],
 'OI и толпа':['OI 5м','OI 30м','OI 60м','счета L/S','топ L/S','топ позиции L/S','счета L/S за 30м'],
 'Другие рынки':['Bybit цена','Bybit цена за 5м','Bybit доля оборота','Bybit OI 30м','спот премия','спот доля оборота','спот покупки 5м','премия к индексу','премия за 5м','Upbit доля','Upbit ход за 5м'],
 'Рынок':['BTC 15м','BTC 60м','рывков за час в ту же сторону']}
F=[n for g in G.values() for n in g];key={}
for i,k in enumerate(K):key.setdefault(int(k[2]),[]).append(int(k[0]))
key={s:np.sort(v) for s,v in key.items()}
for si,p in enumerate(('old','new','third')):
    T=np.vstack([np.load(f) for f in sorted(glob.glob(f'{OUT}/{p}*_tr.npy'))]);T=T[T[:,3]<=1]
    for r in T:
        t,y,sd,kd=int(r[0]),int(r[1]),int(r[2]),int(r[3]);i=at.get((t,y,sd,si))
        if i is None:continue
        v=V[i];n=60 if kd==0 else 60+int(r[8])-1;m=t+n-60;c,q,cnt,tb,sc,sq,stb,pr,oi,la,lt,lp=v[:12];dp=v[12:18];bc,bq,bo,uc,uq=v[18:23]
        if not np.isfinite(last(c,n)):continue
        x=t//60;lr=np.diff(np.log(np.array(C[max(0,x-168):x,y],float)));ch=lambda a,w,e=6:last(a,n,e)/last(a,n-w,e)-1 if n>=w else np.nan
        ahead,behind=(1,0) if sd>0 else(0,1);D=[lg(last(dp[2*j+ahead],n,3)/last(dp[2*j+behind],n,3)) for j in range(3)];d1=last(dp[2],n,3)+last(dp[3],n,3);d0=last(dp[2],n-10,3)+last(dp[3],n-10,3)
        hour=S(q,n-5,55)/11;sz=S(q,n,5)/max(S(cnt,n,5),1);sz0=S(q,n-5,55)/max(S(cnt,n-5,55),1);share=lambda a,b,w:sd*(S(a,n,w)/S(b,n,w)-.5) if S(b,n,w)>0 else np.nan
        cn=last(c,n);sr5=lambda a:sd*(ch(a,5)-ch(c,5));e=60+0
        pull=np.nan
        if kd==1 and n>60:pull=lg((S(q,n,n-60)/(n-60))/max(S(q,60,5)/5,1))
        Z=[lg(r[5]),lg(r[4]),lg(r[7]),lg(np.nanstd(lr)),np.log1p(n-60),sd,
         share(tb,q,1),share(tb,q,5),share(tb,q,15),lg(S(q,n,5)/max(hour,1)),lg(sz/max(sz0,1e-9)),pull,
         *D,lg(d1/max(S(q,n,5),1)),lg(d1/d0) if d0>0 else np.nan,D[1]-lg(last(dp[2+ahead],n-10,3)/last(dp[2+behind],n-10,3)) if n>=13 else np.nan,
         ch(oi,5),ch(oi,30),ch(oi,60) if n>=60 else np.nan,sd*lg(last(la if False else lp,n,6)),sd*lg(last(la,n,6)),sd*lg(last(lt,n,6)),sd*(lg(last(lp,n,6)/last(lp,n-30,6))),
         sd*(last(bc,n,3)/cn-1),sr5(bc),S(bq,n,5)/max(S(bq,n,5)+S(q,n,5),1) if np.isfinite(last(bc,n,3)) else np.nan,ch(bo,30),
         sd*(last(sc,n,3)/cn-1),S(sq,n,5)/max(S(sq,n,5)+S(q,n,5),1) if np.isfinite(last(sc,n,3)) else np.nan,share(stb,sq,5),sd*last(pr,n,3),sd*(last(pr,n,3)-last(pr,n-5,3)),
         lg(S(uq,n,5)/1400/max(S(q,n,5),1)) if np.isfinite(last(uc,n,6)) else np.nan,sr5(uc),
         sd*(B[m]/B[m-15]-1),sd*(B[m]/B[m-60]-1),np.log1p(np.searchsorted(key[sd],m)-np.searchsorted(key[sd],m-60))]
        rows.append(Z);meta.append((si,kd,t//1440,r[12]-.002/r[4],sd,r[12]))
X=np.array(rows,float);X[~np.isfinite(X)]=np.nan;A=np.array(meta,float);assert X.shape[1]==len(F),(X.shape,len(F))
def boot(day,f,n=1500):
    ud,ix=np.unique(day,return_inverse=True);o=np.argsort(ix,kind='stable');st=np.r_[np.searchsorted(ix[o],np.arange(len(ud))),len(ix)];g=[o[st[k]:st[k+1]] for k in range(len(ud))]
    return np.percentile([f(np.concatenate([g[k] for k in rng.integers(0,len(ud),len(ud))])) for _ in range(n)],[2.5,97.5])
def prep(X,tr):
    mu,s=np.nanmean(X[tr],0),np.nanstd(X[tr],0)+1e-12;lo,hi=np.nanpercentile(X[tr],[1,99],axis=0);Y=np.clip(X,lo,hi);mu=np.nanmean(Y[tr],0);s=np.nanstd(Y[tr],0)+1e-12
    Z=np.nan_to_num((Y-mu)/s);miss=np.isnan(X);keep=(miss[tr].mean(0)>.02)&(miss[tr].mean(0)<.98);return np.c_[Z,miss[:,keep]*1.]
def fit(Z,y,lam):Q=np.c_[np.ones(len(Z)),Z];R=np.eye(Q.shape[1])*lam;R[0,0]=0;return np.linalg.solve(Q.T@Q+R,Q.T@y)
pred=lambda Z,w:np.c_[np.ones(len(Z)),Z]@w;cor=lambda a,b:np.corrcoef(a,b)[0,1]
for kd,kn in((0,'ПОГОНЯ'),(1,'ЛИМИТ 38%')):
    m=A[:,1]==kd;x,a=X[m],A[m];y=np.clip(a[:,3],-1.5,2);tr=a[:,0]==0;te=~tr;day=a[:,2]
    print(f'\n=== {kn}: подбор {tr.sum()}, проверка {te.sum()}, средний результат на проверке {a[te,3].mean():+.3f}R; один тейк 2R после издержек')
    base=None
    for name,gs in [('База',['База'])]+[(f'База + {g}',['База',g]) for g in list(G)[1:]]+[('Всё вместе',list(G))]:
        ix=[F.index(n) for g in gs for n in G[g]];Z=prep(x[:,ix],tr);best=None
        for lam in(30,300,3000,30000):  # chosen inside the selection, by blocks of days
            q=np.zeros(tr.sum());fo=(day[tr]//7).astype(int)%5
            for f in range(5):q[fo==f]=pred(Z[tr][fo==f],fit(Z[tr][fo!=f],y[tr][fo!=f],lam))
            s=-np.mean((q-y[tr])**2)
            if best is None or s>best[0]:best=(s,lam,cor(q,y[tr]))
        w=fit(Z[tr],y[tr],best[1]);p=pred(Z,w);pt,yt,dt=p[te],a[te,3],day[te];cut=np.quantile(p[tr],.8);top=pt>=cut
        if base is None:base=pt
        c0=cor(pt,yt);dlo,dhi=boot(dt,lambda i:cor(pt[i],yt[i])-cor(base[i],yt[i])) if name!='База' else (0,0);lo,hi=boot(dt[top],lambda i:yt[top][i].mean())
        print(f'{name:26s} λ={best[1]:5d} корр. подбор {best[2]:+.3f} проверка {c0:+.3f}, к базе {c0-cor(base,yt):+.3f} [{dlo:+.3f};{dhi:+.3f}] | лучшая пятая n={top.sum():4d}: {yt[top].mean():+.3f}R [{lo:+.3f};{hi:+.3f}], остальные {yt[~top].mean():+.3f}R')
    print('по одному признаку: нижняя → верхняя треть, R после издержек, подбор ; проверка (z проверки)')
    out=[]
    for j,n in enumerate(F):
        f=np.isfinite(x[:,j])
        if f[tr].sum()<300 or f[te].sum()<300 or n=='памп':continue
        l,h=np.quantile(x[tr&f,j],[1/3,2/3]);o=[]
        for s in(tr,te):
            lo_,hi_=a[s&f&(x[:,j]<=l),3],a[s&f&(x[:,j]>=h),3];o+=[lo_.mean(),hi_.mean(),(hi_.mean()-lo_.mean())/np.sqrt(lo_.var()/len(lo_)+hi_.var()/len(hi_))]
        out.append((abs(o[5]),n,o,f[te].sum()))
    for _,n,o,k in sorted(out,reverse=True):print(f'  {n:28s} {o[0]:+.3f} → {o[1]:+.3f} (z {o[2]:+.1f}) ; {o[3]:+.3f} → {o[4]:+.3f} (z {o[5]:+.1f}) n={k}')
