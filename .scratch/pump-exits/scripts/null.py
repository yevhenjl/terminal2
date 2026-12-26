# Check of sim.py: the same coin-days with prices without memory (a fair random walk, 200 steps a minute). Every exit has to give about 0 R before costs.
import sys,numpy as np
z=np.load(sys.argv[1]);K=z['k'][::3][:2500];r=np.random.default_rng(5);V=np.empty((len(K),3,1440),np.float32)
for i in range(len(K)):
    sd=np.repeat(np.exp(r.normal(-5.3,.7,48)),30)/np.sqrt(200);x=(sd[:,None]*r.standard_normal((1440,200)));p=np.cumprod(1+x.ravel()).reshape(1440,200);o=np.r_[1,p[:-1,-1]]
    V[i]=np.maximum(p.max(1),o),np.minimum(p.min(1),o),p[:,-1]
np.savez(sys.argv[2],k=K,v=V)
