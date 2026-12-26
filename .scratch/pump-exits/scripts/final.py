# The candidate of PLAN.md on the third set and on both unseen sets together, and the single take against 3R and the ladder there. usage: final.py <prefix fresh> <prefix third>
import sys,glob,numpy as np
rng=np.random.default_rng(1);ld=lambda p,k:np.vstack([np.load(f) for f in sorted(glob.glob(p+'*_'+k+'.npy'))])
def ci(v,day):
    u,i=np.unique(day,return_inverse=True);s=np.bincount(i,v);n=np.bincount(i);q=rng.integers(0,len(u),(4000,len(u)));z=s[q].sum(1)/n[q].sum(1);return '%+.3f [%+.3f;%+.3f]'%(v.mean(),*np.percentile(z,[2.5,97.5]))
F,G=sys.argv[1:3];XN=('0,5R','1R','1,5R','2R','3R','до B','лестница')
for name,ps in(('третий',(G,)),('проверка + третий',(F,G))):
    P=np.vstack([ld(p,'pat') for p in ps]);T=np.vstack([ld(p,'tr') for p in ps]);print('\n==',name)
    for sd,sn in((1,'памп'),(-1,'дамп')):
        q=P[(P[:,3]==.382)&(P[:,2]==sd)];up=q[:,4]*(1-q[:,5]);dy=q[:,0]//1440;k=(1+sd*up)/up;g=np.isfinite(q[:,7]);r=q[:,11]
        print(f'{sn} n={len(q)} новый экстремум {q[g,6].mean():.3f} против {q[g,7].mean():.3f}, разница {ci(q[g,6]-q[g,7],dy[g])}')
        print(f'   кандидат (тейк B+0,5): тейк взят {q[:,9].mean():.3f}, до {ci(r,dy)} | после 0,2% {ci(r-.002*k,dy)} | после 0,12% {ci(r-.0012*k,dy)} | % позиции после 0,2% {ci((r*up-.002*(1+sd*up))*100,dy)}')
        if sd>0:
            v=r-.002*k;s=np.sort(v)[::-1];mo=q[:,0]//43200;print(f'   СКО сделки {v.std():.2f}R, без 1% лучших {s[len(s)//100:].mean():+.3f}, по 30-дневкам:',' '.join(f'{v[mo==m].mean():+.2f}({(mo==m).sum()})' for m in np.unique(mo)))
    day=T[:,0]//1440;X=T[:,9:16]
    for e,en in enumerate(('погоня','лимит 38%','подтверждение','пробой')):
        m=T[:,3]==e;c=.002/T[m,4];print(f'{en:14s} n={m.sum()} после издержек:',' '.join(f'{XN[x]} {np.nanmean(X[m,x]-c):+.3f}' for x in(0,1,2,3,4,6)),'| 1R−3R',ci(X[m,1]-X[m,4],day[m]),'| 2R−3R',ci(X[m,3]-X[m,4],day[m]),'| 2R−лестница',ci(X[m,3]-X[m,6],day[m]),'| 1R−лестница',ci(X[m,1]-X[m,6],day[m]))
