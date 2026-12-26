# RULE (written before the first run): hour turnover >=20x median hour of 7 days, hour return >=+3%, turnover >=300k, calm |7d return before|<15%. Entry: close of the hour. One event a coin in 24h.
from common import *
calm=np.abs(R7)<.15
i,j=np.where(ok&(R>=.03)&(q>=3e5));k=ratio(i,j)
a,b=np.where(ok&calm&(rng.random(c.shape)<.01));show('base: random calm hour',a,b)
def rule(K,r,cl=True,lo=0): 
    m=(k>=K)&(R[i,j]>=r)&(calm[i,j] if cl else True);x,y=i[m],j[m];z=dedupe(x,y);return x[z],y[z]
m=(k<5)&calm[i,j];x,y=i[m],j[m];z=dedupe(x,y);show('control: +3% calm, turnover <5x',x[z],y[z])
x,y=rule(20,.03);show('RULE 20x +3% calm',x,y);e=x<SPLIT;show('  Jan-Aug',x[e],y[e],SPLIT-192);show('  Sep-Dec',x[~e],y[~e],NH-SPLIT)
for K in(10,50,100):show(f'  sensitivity {K}x +3%',*rule(K,.03))
for r in(.05,.07):show(f'  sensitivity 20x +{r:.0%}',*rule(20,r))
show('  20x +3% not calm',*(lambda p:(p[0][~calm[p]],p[1][~calm[p]]))(rule(20,.03,False)))
t=T24[x,y];show('RULE, 24h turnover <10M: Impulse is blind',x[t<1e7],y[t<1e7]);show('RULE, 24h turnover >=10M',x[t>=1e7],y[t>=1e7])
z=x%24==0;show('RULE at 00 UTC (09:00 Seoul)',x[z],y[z]);show('RULE at other hours',x[~z],y[~z]);print('by hour UTC',np.bincount(x%24,minlength=24).tolist())
