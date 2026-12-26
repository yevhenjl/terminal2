import glob,numpy as np
ld=lambda k:np.vstack([np.load(f) for p in('out/new','out/third') for f in sorted(glob.glob(p+'*_'+k+'.npy'))])
P=ld('pat');T=ld('tr');e=P[P[:,3]==0];print('events',len(e),'up',(e[:,2]>0).sum(),'coins',len(np.unique(e[:,1])),'pullback 25% in 2h',np.isfinite(e[:,8]).mean(),'median min',np.nanmedian(e[:,8]),'went on by own size in 4h',e[:,6].mean(),'of those pullback first',e[e[:,6]>0,7].mean())
for k in range(4):
    m=T[:,3]==k;G=T[m,9:16];c=.002/T[m,4];print(k,m.sum(),'stop med %.3f cost %.3f'%(np.median(T[m,4]),c.mean()),'hit',[round(float((G[:,x]>=t-1e-9).mean()),3) for x,t in enumerate((.5,1,1.5,2,3))],'gross',np.round(np.nanmean(G,0),3),'net',np.round(np.nanmean(G-c[:,None],0),3))
