# Not in PLAN2.md, a look after the results: the hourly rule beside the present one, with more messages. usage: added.py <minutes dir>
from judge2 import *
for n,k in(('now 5%/5m, 10M',now),('+ 10%/60m, 10M',alerts(np.maximum(P_[:,0]/5,P_[:,2]/10),1,1e7)),('+ 10%/60m, 3M',alerts(np.where(T24P>=1e7,np.maximum(P_[:,0]/5,P_[:,2]/10),P_[:,2]/10),1,3e6)),('+ 15%/240m, 10M',alerts(np.maximum(P_[:,0]/5,P_[:,3]/15),1,1e7))):
    show(n+' S-D',row('',k,False))
