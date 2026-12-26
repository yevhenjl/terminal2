# First funding charge <= -0.5% in 72h: next 24h against coins that rose as much (24h return within the same fifth) without such funding.
from common import *
z=np.load(M+'funding.npz');R24=np.full(c.shape,np.nan);R24[24:]=c[24:]/c[:-24]-1;I=[];Y=[];neg=np.zeros(c.shape,bool)
for y,s in enumerate(S):
    if s not in z.files: continue
    a=z[s];t=np.round((a[:,0]-T0)/3600).astype(int)-1;last=-99
    for x in t[(a[:,2]<=-.005)&(t>=192)&(t<NH-24)]:
        neg[max(0,x-24):x+72,y]=True
        if x-last>=72 and ok[x,y]: I.append(x);Y.append(y)
        last=x
i,y=np.array(I),np.array(Y);print('funding data until',max(z[s][-1,0] for s in z.files[:50]));show('funding <= -0.5%',i,y)
up=R24[i,y]>=.2;show('  after +20% in 24h (as MOVE)',i[up],y[up])
a,b=np.where(ok&(R24>=.2)&(T24>=3e6)&~neg);k=dedupe(a,b);show('control: +20% in 24h, no such funding',a[k],b[k])
