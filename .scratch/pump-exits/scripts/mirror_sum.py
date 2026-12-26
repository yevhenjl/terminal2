import glob,numpy as np
rng=np.random.default_rng(3)
def ci(f,d):
    u,i=np.unique(d,return_inverse=True);q=rng.integers(0,len(u),(1000,len(u)));cols=[np.bincount(i,x) for x in f[1]];z=f[0](*[c[q].sum(1) for c in cols]);return '%+.3f [%+.3f;%+.3f]'%(f[0](*[c.sum() for c in cols]),*np.percentile(z,[2.5,97.5]))
for nm,p in(('new','f'),('third','g'),('unseen','[fg]')):
    X=np.vstack([np.load(f) for f in sorted(glob.glob(p+'?.npy'))])
    for sd in(1,-1):
        q=X[X[:,2]==sd];d=q[:,0]
        for t,o in(('B',4),('B+.5',11)):
            p_,w,res,r,wn,n,rn=q[:,o:o+7].T
            real=ci((lambda a,b:a/b,(res*(w-p_),res)),d);null=ci((lambda a,b:a/b,(wn-p_*n,n)),d)
            diff=ci((lambda a,b,c,e:a/b-c/e,(res*(w-p_),res,wn-p_*n,n)),d)
            one=np.ones(len(q));print(nm,sd,t,len(q),'real-ref',real,'| MIRROR-ref',null,'| real-MIRROR',diff,'| unresolved real %.3f mirror %.3f'%(1-res.mean(),1-n.sum()/(11*len(q))),'| gross R real',ci((lambda a,b:a/b,(r,one)),d),'mirror',ci((lambda a,b:a/b,(rn,one)),d))
