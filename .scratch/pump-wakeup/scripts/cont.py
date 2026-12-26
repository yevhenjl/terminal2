# PLAN3.md. usage: cont.py <minutes dir> <part> <parts>: finds the entries and their outcomes; cont_judge.py reads them.
import sys,glob
from common import *
DIR,part,parts=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]);A0=(1780272000-T0)//3600
V={}
for p in sorted(glob.glob(DIR+'/a?.npz')):
    z=np.load(p);v=z['v']
    for i,k in enumerate(z['k']):
        if k[0]%parts==part:V[tuple(map(int,k))]=v[i].copy()
    del v
def day(y,dy):  # h,l,c of a day; an hour not in the minute files is its hourly candle repeated
    v=V.get((y,dy))
    if v is not None:return v.astype(np.float64)
    x=dy*24;return np.repeat(np.stack([h[x:x+24,y],l[x:x+24,y],c[x:x+24,y]]),60,axis=1)
def roll(a,w,f):
    r=a.copy();n=1
    while n<w:
        s=min(n,w-n);r[s:]=f(r[s:],r[:-s].copy());n+=s
    return r
EX_=((.047,.03),(.032,.03),(.062,.03),(.047,.06));out=[]
for (y,dy) in sorted(V):
    if dy*24<A0+24 or dy*24+48>=NH:continue
    base=np.concatenate([day(y,dy-1),day(y,dy),day(y,dy+1)],axis=1)
    if np.isnan(base).mean()>.05:continue
    for side in(1,-1):
        H,L,C=(base[0],base[1],base[2]) if side>0 else(-base[1],-base[0],-base[2])
        Hf=np.where(np.isfinite(H),H,-np.inf);Lf=np.where(np.isfinite(L),L,np.inf)
        l60=roll(Lf,60,np.minimum);h15=np.r_[np.full(1,-np.inf),roll(Hf,15,np.maximum)[:-1]];h240=np.r_[np.full(1,-np.inf),roll(Hf,240,np.maximum)[:-1]];rng240=roll(Hf,240,np.maximum)-0
        n0=1440;chase=(np.abs(C/l60-1)>=.1)&(C>l60)
        l240=roll(Lf,240,np.minimum);maybe=np.abs(h240/l240-1)>=.1
        brk=maybe&(C>h240)&(np.r_[-np.inf,C[:-1]]<=h240);pul=maybe&(C>h15)&(C<h240)
        for kind,m in enumerate((chase,brk,pul)):
            last=-10**9
            for k in np.flatnonzero(m[n0:n0+1440])+n0:
                if k-last<720:continue
                w=slice(k-240,k);j=k-240+int(np.argmax(Hf[w]));b=k-240+int(np.argmin(Lf[k-240:j+1]));leg=abs(Hf[j]/Lf[b]-1);dip=Lf[j:k].min() if j<k else Hf[j];ret=(Hf[j]-dip)/(Hf[j]-Lf[b]) if Hf[j]>Lf[b] else 9
                if kind==1 and not(leg>=.1 and k-j>=30 and ret<=.5):continue
                if kind==2 and not(leg>=.1 and k-j>=10 and .25<=ret<=.6):continue
                x=dy*24+(k-n0)//60;e=base[2,k]
                if not np.isfinite(e) or not(T24[x-1,y]>=3e6):continue
                fh,fl=base[0,k+1:k+1441],base[1,k+1:k+1441];up,dn=(fh/e-1,1-fl/e) if side>0 else(1-fl/e,fh/e-1);res=[]
                for tp,sl in EX_:
                    a=np.flatnonzero(up>=tp);s=np.flatnonzero(dn>=sl);a=a[0] if len(a) else 9999;s=s[0] if len(s) else 9999
                    fc=base[2,k+1:k+1441];fc=fc[np.isfinite(fc)]
                    res.append((tp if a<s else -sl if s<9999 else side*(fc[-1]/e-1))-.002)
                out.append((dy*1440+k-n0,y,side,kind,leg,k-b,ret,abs(C[k]/Lf[b]-1),*res));last=k
np.save(f'{DIR}/c{part}.npy',np.array(out));print('part',part,'days',len(V),'entries',len(out))
