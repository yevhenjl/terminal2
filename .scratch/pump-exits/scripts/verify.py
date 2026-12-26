import glob,numpy as np
ld=lambda k:np.vstack([np.load(f) for p in('out/new','out/third') for f in sorted(glob.glob(p+'*_'+k+'.npy'))])
P=ld('pat');T=ld('tr')
for sd in(1,-1):
    q=P[(P[:,3]==.382)&(P[:,2]==sd)];g=np.isfinite(q[:,7]);print('side',sd,'n',len(q),'unresolved',1-g.mean(),'new high, all events',q[:,6].mean(),'resolved only',q[g,6].mean(),'reference over all',np.mean(1-q[:,5]),'reference over resolved',q[g,7].mean(),'take B gross',q[:,8].mean())
for k in(0,1):
    m=T[:,3]==k;R=T[m,4];b=T[m,6]*T[m,5]/R;c=.002/R;print('entry',k,'top nearer than 1R after costs',np.mean((b-c)/(1+c)<1))
r=T[T[:,3]==1][:,12]-.002/T[T[:,3]==1][:,4];print('SD of 2R trade',r.std(),'n for .2R at 2 errors',(2*r.std()/.2)**2,'80%% power',((1.96+.84)*r.std()/.2)**2)
c=.08;print('raw 2R, costs .08: needed',(1+c)/3,'random',1/3,'| 2R after costs: raw',2*(1+c)+c,'needed',(1+c)/(1+2*(1+c)+c),'random',1/(1+2*(1+c)+c))
