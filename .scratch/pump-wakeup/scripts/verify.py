import json,urllib.request as u,datetime as d,concurrent.futures as f
from collections import deque
B=int(d.datetime(2026,12,26,tzinfo=d.timezone.utc).timestamp()*1000)
T=lambda ms:d.datetime.fromtimestamp(ms/1000,d.timezone.utc).strftime('%H:%M:%S')
def part(m):
    a,b=B+m*60000,B+(m+1)*60000-1;out=[];url=f'https://fapi.binance.com/fapi/v1/aggTrades?symbol=MOVEUSDT&startTime={a}&endTime={b}&limit=1000'
    while True:
        r=json.load(u.urlopen(url,timeout=20));n=len(r);r=[x for x in r if x['T']<=b];out+=r
        if n<1000 or len(r)<n:return out
        url=f"https://fapi.binance.com/fapi/v1/aggTrades?symbol=MOVEUSDT&fromId={r[-1]['a']+1}&limit=1000"
def run(a,b):
    with f.ThreadPoolExecutor(3) as p:t=[x for r in p.map(part,range(a,b)) for x in r]
    s={}
    for x in t:s[x['T']//1000]=float(x['p'])
    w=deque();hit=None;best=(0,)
    for k in range(min(s),max(s)+1):
        if k in s:w.append((k,s[k]));last=s[k]
        while w and w[0][0]<k-300:w.popleft()
        if not w:continue
        up=last/min(v for _,v in w)-1
        if up>best[0]:best=(round(up*100,2),T(k*1000),last)
        if up>=.05 and not hit:hit=(T(k*1000),last)
    print(f'{a}-{b} min, trades {len(t)}: first >=5% {hit}, largest {best}')
import sys;run(int(sys.argv[1]),int(sys.argv[2]))
