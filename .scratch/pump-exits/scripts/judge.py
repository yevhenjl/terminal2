# PLAN.md: the tables. usage: judge.py <prefix of old set> <prefix of fresh set>
import sys,glob,numpy as np
rng=np.random.default_rng(1);COST=.002
EN=('погоня','лимит 38%','подтверждение','пробой');XN=('0,5R','1R','1,5R','2R','3R','до B','лестница','трейлинг 1R');NX=8
def ci(v,day):
    f=np.isfinite(v);v,day=v[f],day[f];u,i=np.unique(day,return_inverse=True);s=np.bincount(i,v);n=np.bincount(i);q=rng.integers(0,len(u),(2000,len(u)));z=s[q].sum(1)/n[q].sum(1);return v.mean(),*np.percentile(z,[2.5,97.5])
fm=lambda t,k=1:f'{t[0]*k:+.3f} [{t[1]*k:+.3f};{t[2]*k:+.3f}]'
for name,pre in(('ПОДБОР',sys.argv[1]),('ПРОВЕРКА',sys.argv[2])):
    P=np.vstack([np.load(f) for f in sorted(glob.glob(pre+'*_pat.npy'))]);T=np.vstack([np.load(f) for f in sorted(glob.glob(pre+'*_tr.npy'))])
    print('\n=====',name);e=P[P[:,3]==0]
    print(f'событий {len(e)}, вверх {(e[:,2]>0).sum()}, монет {len(np.unique(e[:,1]))}, дней {len(np.unique(e[:,0]//1440))}, ход A→B медиана {np.median(e[:,4]):.3f}')
    print(f'откат от 25% был в 2 ч: {np.isfinite(e[:,8]).mean():.3f}, медиана минут до него {np.nanmedian(e[:,8]):.0f} | продолжили ещё на целый ход: {e[:,6].mean():.3f}, из них сначала откат 25%: {e[e[:,6]>0,7].mean():.3f}')
    for r in(.25,.382,.5):
        for sd,sn in((0,'все'),(1,'памп'),(-1,'дамп')):
            m=(P[:,3]==r)&((P[:,2]==sd)|(sd==0));q=P[m];dy=q[:,0]//1440;o=[]
            for a,tn in((6,'новый экстремум'),(9,'B+0,5 хода')):
                g=np.isfinite(q[:,a+1]);won,p=q[g,a],q[g,a+1];o.append(f'{tn}: {won.mean():.3f} без памяти {p.mean():.3f} разница {fm(ci(won-p,dy[g]))} · результат {fm(ci(q[:,a+2],dy))}')
            print(f'откат {r:.3f} {sn:5s} n={len(q)} | '+' | '.join(o))
    day=T[:,0]//1440;R=T[:,4];G=T[:,9:9+NX];Go=T[:,9+NX:9+2*NX];net=G-(COST/R)[:,None];neto=Go-(COST/R)[:,None]
    for k in range(4):
        m=T[:,3]==k;print(f'\n--- {EN[k]}: n={m.sum()}, стоп медиана {np.median(R[m])*100:.1f}%, издержки {np.mean(COST/R[m]):.3f}R')
        for x in range(NX):
            g=G[m,x];f=np.isfinite(g)
            if f.sum()<50:continue
            tgt=(.5,1,1.5,2,3)[x] if x<5 else None;hit=f'взяли {np.mean(g[f]>=tgt-1e-9)*100:4.1f}%' if tgt else f'в плюсе {np.mean(net[m,x][f]>0)*100:4.1f}%'
            print(f'  {XN[x]:12s} {hit} до изд. {fm(ci(g,day[m]))} | после {fm(ci(net[m,x],day[m]))} | тейк первым {np.nanmean(neto[m,x]):+.3f} | % позиции {np.nanmean(net[m,x]*R[m])*100:+.2f} | памп {np.nanmean(net[m&(T[:,2]>0),x]):+.3f} дамп {np.nanmean(net[m&(T[:,2]<0),x]):+.3f}')
        for a,b in((0,4),(1,4),(3,4),(0,6),(1,6),(3,6),(1,0)):print(f'    {XN[a]} минус {XN[b]}: {fm(ci(G[m,a]-G[m,b],day[m]))}')
