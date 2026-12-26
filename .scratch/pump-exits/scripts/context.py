# PLAN2.md: raw minutes around every jerk from all sources. usage: [REST=1] context.py <part> <parts> <out dir>; REST=1: the days left out, prices, depth and Bybit only   (from the directory with out/)
import sys,io,glob,json,time,zipfile,threading,http.client as hc,datetime as d,concurrent.futures as f,urllib.parse as up
import numpy as np
J=json.load(open('/Users/yevhen/apps/terminal/data/pumps/market/panel.json'));S=J['syms'];T0=J['t0']  # not common.py: it keeps 600 MB of hourly candles
part,parts,OUT=int(sys.argv[1]),int(sys.argv[2]),sys.argv[3]
ld=lambda p:np.vstack([np.load(x) for x in sorted(glob.glob(f'out/{p}*_tr.npy'))])
E=[]
for s_,p in enumerate(('old','new','third')):
    T=ld(p);T=T[T[:,3]==0];E+=[(int(t)//1440,int(y),int(t)%1440,int(sd),s_) for t,y,sd in T[:,:3]]
r=np.random.default_rng(11);byday={}
for e in E:byday.setdefault((e[1],e[0],e[4]),[]).append(e)
keys=sorted(byday);u=r.random(len(keys));depth=r.random(len(keys))<.5
frac=sum(len(byday[k]) for k in keys if k[2]==0)/sum(len(byday[k]) for k in keys if k[2]>0)
job=[(k,bool(g)) for k,x,g in zip(keys,u,depth) if k[2]==0 or x<frac]
REST='REST' in __import__('os').environ
if REST:r2_=np.random.default_rng(12).random(len(keys));job=[(k,bool(g<.4)) for k,x,g in zip(keys,u,r2_) if k[2]>0 and x>=frac]
job=job[part::parts]
loc=threading.local();lock=threading.Lock();nxt=[0.];FAIL=[]
def get(host,path):
    cs=loc.__dict__.setdefault('c',{})
    for k in range(4):
        try:
            c=cs.get(host) or hc.HTTPSConnection(host,timeout=20);cs[host]=c;c.request('GET',path);x=c.getresponse();b=x.read()
            if x.status==404:return None
            if x.status!=200:time.sleep(1+2*k);raise OSError(x.status)
            return b
        except Exception:cs.pop(host,None)
    FAIL.append(host);return None
def arch(folder,sym,date,name,mid=''):
    q=up.quote(sym);b=get('data.binance.vision',f'/data/{folder}/{q}/{mid}{q}-{name}-{date}.zip')
    if not b:return None
    z=zipfile.ZipFile(io.BytesIO(b));return [x.strip().split(b',') for x in z.read(z.namelist()[0]).split(b'\n') if x.strip()]
def minutes(rows,cols):  # a day of 1m candles; spot stamps are in microseconds
    o=np.full((len(cols),1440),np.nan,np.float32)
    if rows:
        for x in rows:
            if not x[0].isdigit():continue
            t=int(x[0]);t=t//1000 if t>10**14 else t;o[:,t//60000%1440]=[float(x[c]) for c in cols]
    return o
stamp=lambda b:d.datetime.strptime(b.decode()[:19],'%Y-%m-%d %H:%M:%S')
KRW={x['market'][4:] for x in json.loads(get('api.upbit.com','/v1/market/all') or b'[]') if x['market'].startswith('KRW-')}
def upbit(coin,end):
    with lock:w=max(0,nxt[0]-time.time());nxt[0]=max(nxt[0],time.time())+.125*parts
    time.sleep(w);return get('api.upbit.com',f'/v1/candles/minutes/1?market=KRW-{coin}&to={end}&count=181')
P0,P1=60,120  # minutes before and after the jerk
def cut(a,k):
    w=np.full((a.shape[0],P0+P1+1),np.nan,np.float32);lo,hi=max(0,k-P0),min(1440,k+P1+1);w[:,lo-(k-P0):hi-(k-P0)]=a[:,lo:hi];return w
def work(j):
    (y,dy,s_),deep=j;sym=S[y];date=(d.date(2026,1,1)+d.timedelta(days=dy)).isoformat();t0=T0+dy*86400
    k=minutes(arch('futures/um/daily/klines',sym,date,'1m','1m/'),(4,7,8,10));sp=minutes(None if REST else arch('spot/daily/klines',sym,date,'1m','1m/'),(4,7,10))
    pr=minutes(None if REST else arch('futures/um/daily/premiumIndexKlines',sym,date,'1m','1m/'),(4,))
    oi=np.full((4,1440),np.nan,np.float32)
    for x in (None if REST else arch('futures/um/daily/metrics',sym,date,'metrics')) or []:
        if x[0][:2]!=b'20':continue
        t=stamp(x[0]);m=t.hour*60+t.minute+(1440 if t.date().isoformat()>date else 0)
        if m<1440:oi[:,m]=[float(v) if v.strip(b'"') else np.nan for v in (x[2],x[4],x[5],x[6])]
    dp=np.full((6,1440),np.nan,np.float32)  # USDT below and above the price at 0.2, 1, 5%, the last snapshot of the minute
    if deep:
        ix={-.2:0,.2:1,-1.:2,1.:3,-5.:4,5.:5}
        for x in arch('futures/um/daily/bookDepth',sym,date,'bookDepth') or []:
            if x[0][:2]!=b'20':continue
            c=ix.get(float(x[1]))
            if c is not None:h=x[0];dp[c,int(h[11:13])*60+int(h[14:16])]=float(x[3])
    out=[]
    for e in byday[(y,dy,s_)]:
        k0=e[2];a,b=(t0+(k0-P0)*60)*1000,(t0+(k0+P1)*60)*1000;by=np.full((2,1440),np.nan,np.float32);bo=np.full((1,1440),np.nan,np.float32);uk=np.full((2,1440),np.nan,np.float32)
        q=up.quote(sym);r1=get('api.bybit.com',f'/v5/market/kline?category=linear&symbol={q}&interval=1&start={a}&end={b}&limit=200');r1=(json.loads(r1).get('result') or {}).get('list') or [] if r1 else []
        for x in r1:
            m=int(x[0])//60000-t0//60
            if 0<=m<1440:by[:,m]=float(x[4]),float(x[6])
        if r1 and not REST:
            r2=get('api.bybit.com',f'/v5/market/open-interest?category=linear&symbol={q}&intervalTime=5min&startTime={a}&endTime={b}&limit=50')
            for x in ((json.loads(r2).get('result') or {}).get('list') or []) if r2 else []:
                m=int(x['timestamp'])//60000-t0//60
                if 0<=m<1440:bo[0,m]=float(x['openInterest'])
        coin=sym[:-4]
        if coin in KRW and not REST:
            r3=upbit(coin,d.datetime.fromtimestamp(b/1000+60,d.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))
            for x in json.loads(r3) if r3 else []:
                m=int(d.datetime.fromisoformat(x['candle_date_time_utc']+'+00:00').timestamp())//60-t0//60
                if 0<=m<1440:uk[:,m]=x['trade_price'],x['candle_acc_trade_price']
        out.append((np.array([dy*1440+k0,y,e[3],s_,deep,coin in KRW]),np.vstack([cut(z,k0) for z in(k,sp,pr,oi,dp,by,bo,uk)])))
    return out
if len(sys.argv)>4:job=job[:int(sys.argv[4])]
print('part',part,'to load',len(job),flush=True)
t_=time.time();K=[];V=[]
with f.ThreadPoolExecutor(10) as p:
    for o in p.map(work,job):
        for a,v in o:K.append(a);V.append(v)
V=np.array(V,np.float32);np.savez(f'{OUT}/{'r' if REST else 'c'}{part}.npz',k=np.array(K),v=V)
print('part',part,'days',len(job),'jerks',len(K),'sec',round(time.time()-t_),'failed',{h:FAIL.count(h) for h in set(FAIL)},'filled',np.round(np.isfinite(V).any(2).mean(0),2).tolist())
