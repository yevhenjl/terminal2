# Minute candles (high, low, close, quote volume) of a set of PLAN.md, f: fresh, g: third. usage: fetch.py <part> <parts> <out dir> <f|g> [count]
import sys,io,zipfile,http.client,threading,datetime as d,concurrent.futures as f,urllib.parse
sys.path.insert(0,'/Users/yevhen/apps/terminal/.scratch/pump-wakeup/scripts')
from common import *
part,parts,OUT=int(sys.argv[1]),int(sys.argv[2]),sys.argv[3]
seen=np.zeros(NS,bool);seen[np.random.default_rng(26).permutation(NS)[:int(NS*.4)]]=True
rg=np.vstack([np.full((1,NS),np.nan),np.fmax(h[1:],h[:-1])/np.fmin(l[1:],l[:-1])-1]);prev=np.vstack([np.full((1,NS),np.nan),T24[:-1]])
m=(rg>=.05)&(prev>=1e7);m[:48]=False;m[NH-24:]=False;A0=(1780272000-T0)//3600;SET=sys.argv[4]
i,j=np.where(m);D=sorted({(b,a//24) for a,b in zip(i.tolist(),j.tolist()) if S[b] not in EX and (a<A0 and not seen[b] if SET=='f' else (a>=A0)!=bool(seen[b]))})[part::parts]
if len(sys.argv)>5:sys.exit(f'{SET}: {len(D)} coin-days, {len({b for b,_ in D})} coins, days {min(y for _,y in D)}-{max(y for _,y in D)}')
loc=threading.local()
def get(a):
    s,dy=a;date=(d.date(2026,1,1)+d.timedelta(days=dy)).isoformat();q_=urllib.parse.quote(S[s])
    for k in range(4):
        try:
            c_=getattr(loc,'c',None) or http.client.HTTPSConnection('data.binance.vision',timeout=20);loc.c=c_
            c_.request('GET',f'/data/futures/um/daily/klines/{q_}/1m/{q_}-1m-{date}.zip');r=c_.getresponse();b=r.read()
            if r.status==404:return a,None
            if r.status!=200:raise OSError(r.status)
            z=zipfile.ZipFile(io.BytesIO(b));t=z.read(z.namelist()[0]).split(b'\n')
            v=np.array([x.split(b',')[:8] for x in t if x[:1].isdigit()],dtype=np.float64)
            o_=np.full((4,1440),np.nan,np.float32);o_[:,((v[:,0]//60000)%1440).astype(int)]=v[:,[2,3,4,7]].T
            return a,o_
        except Exception:loc.c=None
    return a,'failed'
K=[];V=[];miss=fail=0
with f.ThreadPoolExecutor(12) as p:
    for a,v in p.map(get,D):
        if v is None:miss+=1
        elif isinstance(v,str):fail+=1
        else:K.append(a);V.append(v)
np.savez(f'{OUT}/{SET}{part}.npz',k=np.array(K),v=np.array(V));print('part',part,'asked',len(D),'kept',len(K),'not in archive',miss,'failed',fail)
