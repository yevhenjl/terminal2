# As minutes.py, but keeps high, low and close of every asked day. usage: minutes2.py <part> <parts> <out dir>
src=open('minutes.py').read()
src=src.replace("return a,(o_ if (o_[3]/lo-1>=.045).any() else 0)","return a,o_[1:4]").replace("{OUT}/m{part}.npz","{OUT}/a{part}.npz").replace("'with a rise'","'kept'")
exec(src)
