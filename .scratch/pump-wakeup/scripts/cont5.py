# Three mechanical continuation entries on the five coins, 25-26 December, 1m closes. TP +4.7%, stop -3% (net +4.5 / -3.2 at 0.2% costs), a trade at a time per rule and side.
import json,datetime as d,urllib.request as u,os,time
T=lambda ms:d.datetime.fromtimestamp(ms/1000,d.timezone.utc).strftime('%d %H:%M')
S0=1798156800000-240*60000
def load(s):
    p=f'c3/{s}_c.json'
    if not os.path.exists(p):
        m={};t=S0
        while t<time.time()*1000:
            k=json.load(u.urlopen(f'https://fapi.binance.com/fapi/v1/klines?symbol={s}&interval=1m&startTime={t}&limit=1500',timeout=20))
            if not k:break
            for x in k:m[x[0]]=[float(z) for z in x[1:5]]
            t=k[-1][0]+60000
            if len(k)<1500:break
        json.dump(sorted(m.items()),open(p,'w'))
    return json.load(open(p))
tot={}
for s in('MOVEUSDT','SKYAIUSDT','COLLECTUSDT','MEUSDT','CATIUSDT'):
    a=load(s)[:-1];t=[x[0] for x in a];o,h,l,c=zip(*[x[1] for x in a]);n=len(a)
    for side in(1,-1):
        H,L,C=(h,l,c) if side>0 else([-x for x in l],[-x for x in h],[-x for x in c])
        ext=lambda e,x:abs(x/e-1)
        for name in('chase','breakout','pullback'):
            i=240;out=[]
            while i<n-1:
                w0=i-240;j=max(range(w0,i),key=lambda k:H[k]);b=min(range(w0,j+1),key=lambda k:L[k]);leg=ext(L[b],H[j]);ok=False
                if name=='chase':b1=min(L[i-59:i+1]);ok=abs(C[i]/b1-1)>=.1 and C[i]>b1
                elif leg>=.1:
                    dip=min(L[j:i]) if j<i else H[j];ret=(H[j]-dip)/(H[j]-L[b])
                    if name=='breakout':ok=i-j>=30 and ret<=.5 and C[i]>H[j] and C[i-1]<=H[j]
                    else:ok=.25<=ret<=.6 and C[i]>max(H[i-15:i]) and C[i]<H[j] and i-j>=10
                if ok:
                    e=o[i+1];tp,sl=e*(1+side*.047),e*(1-side*.03);r='open'
                    for k in range(i+1,min(n,i+1441)):
                        if (l[k]<=sl if side>0 else h[k]>=sl):r='-3.2';break
                        if (h[k]>=tp if side>0 else l[k]<=tp):r='+4.5';break
                    out.append(f'{T(t[i+1])} {e:.5g} {r}');q=tot.setdefault((name,side),[0,0,0]);q[0 if r=='+4.5' else 1 if r=='-3.2' else 2]+=1;i=k+1
                else:i+=1
            if out:print(s[:-4],'long' if side>0 else 'short',name,out)
print({f"{k[0]} {'long' if k[1]>0 else 'short'}":f'win {v[0]} loss {v[1]} open {v[2]}' for k,v in tot.items()},'break-even win share %.3f'%(3.2/7.7))
