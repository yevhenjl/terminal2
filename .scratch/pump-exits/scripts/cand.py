# The candidate written down in PLAN.md after the selection, and its neighbours. usage: cand.py <prefix old> <prefix fresh>
import sys,glob;sys.argv=[sys.argv[0]]+sys.argv[1:];import numpy as np
rng=np.random.default_rng(1)
def ci(v,day):
    u,i=np.unique(day,return_inverse=True);s=np.bincount(i,v);n=np.bincount(i);q=rng.integers(0,len(u),(4000,len(u)));z=s[q].sum(1)/n[q].sum(1);return '%+.3f [%+.3f;%+.3f]'%(v.mean(),*np.percentile(z,[2.5,97.5]))
for name,pre in(('подбор',sys.argv[1]),('проверка',sys.argv[2])):
    P=np.vstack([np.load(f) for f in sorted(glob.glob(pre+'*_pat.npy'))])
    for sd,sn in((1,'памп'),(-1,'дамп')):
        for r in(.25,.382,.5):
            q=P[(P[:,3]==r)&(P[:,2]==sd)];up=q[:,4]*(1-q[:,5]);cost=.002*(1+sd*up)/up;dy=q[:,0]//1440
            print(f'{name:9s} {sn} откат {r:.3f} n={len(q)} стоп {np.median(up)*100:.1f}% | тейк B: до {ci(q[:,8],dy)} после {ci(q[:,8]-cost,dy)} | тейк B+0,5 хода: до {ci(q[:,11],dy)} после {ci(q[:,11]-cost,dy)}')
