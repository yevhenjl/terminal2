# PLAN.md: events, the pattern after them and the trades. usage: sim.py <npz file> <out npy prefix>
import sys,datetime as d
sys.path.insert(0,'/Users/yevhen/apps/terminal/.scratch/pump-wakeup/scripts')
from common import *
z=np.load(sys.argv[1]);K,V=z['k'],z['v'];COST=.002;SINGLE=(.5,1,1.5,2,3);PAT=[];TR=[]
first=lambda m:(int(np.argmax(m)) if m.any() else 10**6)
def outcomes(H,L,C,e,R,B,skip):
    """Result in R before costs of every exit, [stop first, take first]. skip: takes do not count in minute 0 (a limit fill)."""
    H=H.copy()
    if skip:H[0]=-np.inf
    s=first(L<=e-R);n=len(C);end=(C[-1]-e)/R;out=[]
    def single(x):
        a=first(H>=e+x*R)
        if a>=n and s>=n:return end,end
        return (x if a<s else -1.),(x if a<=s and a<n else -1.)
    for x in SINGLE:out.append(single(x))
    out.append(single((B-e)/R) if B>e+.1*R else (np.nan,np.nan))
    for opt in(0,1):
        a=first(H>=e+R)
        if a>=n and s>=n:r=end
        elif not(a<s or(opt and a==s)):r=-1.
        else:
            be=COST*e/R;b=a+1+first(L[a+1:]<=e+be*R) if a+1<n else 10**6;r=.5
            for w,x in((.3,2),(.2,3)):
                t=first(H>=e+x*R);r+=w*(x if (t<b or(opt and t==b)) and t<n else be if b<n else end)
        if opt:out.append((lad,r))
        else:lad=r
    v=[]
    for pk in(np.maximum(np.maximum.accumulate(H),e),np.maximum(np.maximum.accumulate(np.r_[e,H[:-1]]),e)):  # the high of a minute before its low, or after it
        st=pk-R;t=first(L<=st);v.append((st[t]-e)/R if t<n else end)
    out.append(tuple(v))
    return np.array(out)
for idx,(y,dy) in enumerate(K):
    y,dy=int(y),int(dy);a=V[idx][:3].astype(np.float64)
    if np.isnan(a).mean()>.05:continue
    c_=a[2]
    if np.isnan(c_).any():
        g=np.where(np.isnan(c_),0,np.arange(1440));np.maximum.accumulate(g,out=g);f=c_[g];bad=np.isnan(c_);a[0][bad]=f[bad];a[1][bad]=f[bad];a[2]=f
        if np.isnan(a).any():continue
    for side in(1,-1):
        H,L,C=(a[0],a[1],a[2]) if side>0 else(-a[1],-a[0],-a[2])
        w5=np.lib.stride_tricks.sliding_window_view(L,5).min(1);m=np.zeros(1440,bool);ref=np.abs(w5);m[4:]=(C[4:]-w5)/ref>=.05
        last=-999
        for k0 in np.flatnonzero(m[60:1200])+60:
            if k0-last<240:continue
            x=dy*24+k0//60
            if not T24[x-1,y]>=1e7:continue
            last=k0;ia=k0-60+int(np.argmin(L[k0-60:k0+1]));A=L[ia]
            Bk=np.maximum.accumulate(H[ia:]);Bk=np.r_[np.full(ia,np.nan),Bk]  # the farthest price from A to each minute
            leg0=(Bk[k0]-A)/abs(A);t=dy*1440+k0;lim=min(k0+121,1440)
            end=lambda k:min(k+241,1440)
            # did the leg go on by its own size within 4 h, and was there a pullback of 25% first?
            hh=H[k0+1:end(k0)];tgt=Bk[k0]+(Bk[k0]-A);g=first(hh>=tgt);ret=(Bk-C)/(Bk-A);pb=first(ret[k0+1:end(k0)]>=.25)
            PAT.append((t,y,side,0,leg0,np.nan,g<10**6,pb<g,pb if pb<120 else np.nan,0,0,0,0))
            for r in(.25,.382,.5):
                j=first(ret[k0+1:lim]>=r)
                if j>10**5:continue
                k=k0+1+j;B=Bk[k]
                if C[k]<=A or k>=1438:continue
                ff,fl,fc=H[k+1:end(k)],L[k+1:end(k)],C[k+1:end(k)];s=first(fl<=A);row=[]
                for tg in(B,B+.5*(B-A)):
                    g=first(ff>tg);p=(C[k]-A)/(tg-A);won=g<s;res=((tg if won else A if s<10**6 else fc[-1])-C[k])/(C[k]-A);row+=[won,p if (won or s<10**6) else np.nan,res]
                PAT.append((t,y,side,r,(B-A)/abs(A),ret[k],*row,j+1))
            def trade(kind,k,e,stop,B,skip=False):
                R=min(max(e-stop,.01*abs(e)),.08*abs(e));q0=k if skip else k+1
                if q0>=1435:return
                o_=outcomes(H[q0:end(k)],L[q0:end(k)],C[q0:end(k)],e,R,B,skip);TR.append((t,y,side,kind,R/abs(e),(B-A)/abs(A),(B-e)/(B-A),T24[x-1,y],k-k0,*o_[:,0],*o_[:,1]))
            trade(0,k0,C[k0],Bk[k0]-.5*(Bk[k0]-A),Bk[k0])
            for k in range(k0+1,lim):
                B=Bk[k-1];lv=B-.382*(B-A)
                if L[k]<lv:trade(1,k,lv,B-.786*(B-A),B,True);break
            dip=np.inf;seen=done2=False;ib=None
            for k in range(k0+1,lim):  # confirmation and breakout after a pullback of 25%
                B=Bk[k-1]
                if H[k-1]>=B or ib is None:ib=k-1;dip=np.inf;
                dip=min(dip,L[k]);depth=(B-dip)/(B-A)
                if depth>=.786:break
                if depth<.25:
                    continue
                if not done2 and C[k]>H[k-3:k].max() and C[k]<B:trade(2,k,C[k],dip,B);done2=True
                if C[k]>B:trade(3,k,C[k],dip,B);break
np.save(sys.argv[2]+'_pat.npy',np.array(PAT,float));np.save(sys.argv[2]+'_tr.npy',np.array(TR,float));print(sys.argv[1],'days',len(K),'patterns',len(PAT),'trades',len(TR))
