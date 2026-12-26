# The two hypotheses at the end of PLAN2.md on the days left out. usage: confirm.py <out dir> <ctx dir>
import sys,glob,numpy as np,warnings;warnings.filterwarnings('ignore')
OUT,CTX=sys.argv[1:3];rng=np.random.default_rng(3)
def load(p):
    z=[np.load(f) for f in sorted(glob.glob(f'{CTX}/{p}?.npz'))];return np.vstack([x['k'] for x in z]),np.vstack([x['v'] for x in z]).astype(float)
def last(a,i,n):w=a[max(0,i-n+1):i+1];w=w[np.isfinite(w)];return w[-1] if len(w) else np.nan
T={i:np.vstack([np.load(f) for f in sorted(glob.glob(f'{OUT}/{p}*_tr.npy'))]) for i,p in enumerate(('old','new','third'))}
def rows(p,sets):
    K,V=load(p);at={tuple(int(x) for x in k[:4]):i for i,k in enumerate(K)};R=[]
    for s in sets:
        for r in T[s][T[s][:,3]<=1]:
            i=at.get((int(r[0]),int(r[1]),int(r[2]),s))
            if i is None:continue
            v,sd,kd=V[i],int(r[2]),int(r[3]);n=60 if kd==0 else 60+int(r[8])-1;c=last(v[0],n,6);a,b=(13,12) if sd>0 else(12,13)
            with np.errstate(all='ignore'):R.append((kd,r[0]//1440,r[12]-.002/r[4],sd*(last(v[18],n,3)/c-1),np.log(last(v[a],n,3)/last(v[b],n,3)),s))
    R=np.array(R);R[~np.isfinite(R)]=np.nan;return R
def boot(R,f,n=3000):
    u,ix=np.unique(R[:,1],return_inverse=True);o=np.argsort(ix,kind='stable');st=np.searchsorted(ix[o],np.arange(len(u)+1));g=[o[st[k]:st[k+1]] for k in range(len(u))]
    return np.percentile([f(R[np.concatenate([g[k] for k in rng.integers(0,len(u),len(u))])]) for _ in range(n)],[2.5,97.5])
sel,chk,new=rows('c',(0,)),rows('c',(1,2)),rows('r',(1,2));print('jerks entries: selection',len(sel),'check',len(chk),'new days',len(new))
for name,col,kinds in(('Bybit впереди, рывок и лимит',3,(0,1)),('Bybit впереди, рывок',3,(0,)),('Bybit впереди, лимит',3,(1,)),('глубина 0,2% впереди/позади, лимит',4,(1,)),('то же, рывок (для сравнения)',4,(0,))):
    pick=lambda R:R[np.isin(R[:,0],kinds)&np.isfinite(R[:,col])];s=pick(sel);lo,hi=np.quantile(s[:,col],[1/3,2/3]);print(f'\n{name}: границы {lo:+.5f} {hi:+.5f}')
    for n,R in(('подбор',s),('проверка',pick(chk)),('новые дни',pick(new))):
        L,H=(lambda R:R[R[:,col]<=lo,2]),(lambda R:R[R[:,col]>=hi,2]);d=boot(R,lambda q:H(q).mean()-L(q).mean());bl,bh=boot(R,lambda q:L(q).mean()),boot(R,lambda q:H(q).mean())
        print(f'  {n:10s} n={len(R):5d} нижняя {L(R).mean():+.3f} [{bl[0]:+.3f};{bl[1]:+.3f}] верхняя {H(R).mean():+.3f} [{bh[0]:+.3f};{bh[1]:+.3f}] разница {H(R).mean()-L(R).mean():+.3f} [{d[0]:+.3f};{d[1]:+.3f}]')
