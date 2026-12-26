# First step of judge2.py: per 5-minute block and side the largest move of each window at a minute's close. usage: blocks.py <minutes dir> <part> <parts>
import sys,glob
from common import *
DIR,part,parts=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]);WS=(5,15,60,240);D={}
def roll(a,w,f):  # trailing extreme over w minutes, by doubling
    r=a.copy();n=1
    while n<w:
        s=min(n,w-n);r[s:]=f(r[s:],r[:-s].copy());n+=s
    return r
for p in sorted(glob.glob(DIR+'/a?.npz')):
    z=np.load(p);v=z['v']
    for i,k in enumerate(z['k']):
        if k[0]%parts==part:D[tuple(map(int,k))]=v[i].copy()
    del v
rec=[]
for (y,dy),cur in D.items():
    x0=dy*24;cur=cur.astype(np.float64);pv=D.get((y,dy-1))
    prev=pv[:,-240:].astype(np.float64) if pv is not None else np.repeat(np.stack([h[x0-4:x0,y],l[x0-4:x0,y],c[x0-4:x0,y]]),60,axis=1)
    a=np.concatenate([prev,cur],axis=1);H_=np.where(np.isfinite(a[0]),a[0],-np.inf);L_=np.where(np.isfinite(a[1]),a[1],np.inf)
    up=np.array([cur[2]/roll(L_,w,np.minimum)[240:]-1 for w in WS]);dn=np.array([1-cur[2]/roll(H_,w,np.maximum)[240:] for w in WS])
    for side,m in((1,up),(-1,dn)):
        q_=np.nan_to_num(m,posinf=0,neginf=0).reshape(4,288,5).max(2);k=np.flatnonzero(q_.max(0)>=.03)
        if len(k):rec.append(np.column_stack([x0*60+k*5+4,np.full(len(k),y),np.full(len(k),side),q_[:,k].T,cur[2,k*5+4]]))
np.save(f'{DIR}/b{part}.npy',np.vstack(rec));print('part',part,'days',len(D))
