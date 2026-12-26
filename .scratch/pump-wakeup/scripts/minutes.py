# Minute candles of the days on which a 5% rise in 5 minutes was possible, 40% of the coins, Jun-Dec 2026. usage: minutes.py <part> <parts> <out dir>
import sys,io,zipfile,http.client,threading,datetime as d,concurrent.futures as f,urllib.parse
from common import *
part,parts,OUT=int(sys.argv[1]),int(sys.argv[2]),sys.argv[3]
A0=(1780272000-T0)//3600
coins=np.sort(np.random.default_rng(26).permutation(NS)[:int(NS*.4)])
rg=np.vstack([np.full((1,NS),np.nan),np.fmax(h[1:],h[:-1])/np.fmin(l[1:],l[:-1])-1])
prev=np.vstack([np.full((1,NS),np.nan),T24[:-1]])
m=(rg>=.05)&np.isfinite(R7)&(prev>=2e5);m[:A0]=False;m[NH-24:]=False
i,j=np.where(m);D=sorted({(int(b),int(a)//24) for a,b in zip(i,j) if b in set(coins.tolist()) and S[b] not in EX})[part::parts]
loc=threading.local()
def get(a):
    s,dy=a;date=(d.date(2026,1,1)+d.timedelta(days=dy)).isoformat();q=urllib.parse.quote(S[s])
    for k in range(4):
        try:
            c_=getattr(loc,'c',None) or http.client.HTTPSConnection('data.binance.vision',timeout=20);loc.c=c_
            c_.request('GET',f'/data/futures/um/daily/klines/{q}/1m/{q}-1m-{date}.zip');r=c_.getresponse();b=r.read()
            if r.status==404:return a,None
            if r.status!=200:raise OSError(r.status)
            z=zipfile.ZipFile(io.BytesIO(b));t=z.read(z.namelist()[0]).split(b'\n')
            v=np.array([x.split(b',')[:11] for x in t if x[:1].isdigit()],dtype=np.float64)
            o_=np.full((6,1440),np.nan,np.float32);k_=((v[:,0]//60000)%1440).astype(int);o_[:,k_]=v[:,[1,2,3,4,7,10]].T
            lo=np.fmin.reduce(np.lib.stride_tricks.sliding_window_view(np.concatenate([np.full(4,np.nan),o_[2]]),5),axis=1)
            return a,(o_ if (o_[3]/lo-1>=.045).any() else 0)
        except Exception:loc.c=None
    return a,'failed'
K=[];V=[];miss=fail=0
with f.ThreadPoolExecutor(14) as p:
    for a,v in p.map(get,D):
        if v is None:miss+=1
        elif isinstance(v,str):fail+=1
        elif not isinstance(v,int):K.append(a);V.append(v)
np.savez(f'{OUT}/m{part}.npz',k=np.array(K),v=np.array(V));print('part',part,'days asked',len(D),'with a rise',len(K),'not in archive',miss,'failed',fail)
