import bpy, sys, numpy as np, os
d=sys.argv[sys.argv.index('--')+1]; T=384
# multilayer EXR -> per light-group arrays via compositor-free OpenImageIO
import OpenImageIO as oiio
A=np.zeros((T*2,T*4,4),np.float32); B=np.zeros_like(A)
for i in range(8):
    inp=oiio.ImageInput.open(os.path.join(d,f'cl_{i}.exr')); parts={}
    while True:
        sp=inp.spec(); px=inp.read_image(inp.current_subimage(),0,0,sp.nchannels,'float')
        for c,n in enumerate(sp.channelnames): parts[n]=px[:,:,c]
        if not inp.seek_subimage(inp.current_subimage()+1,0): break
    if i==0: print(list(parts)[:40])
    g=lambda k:next(v for n,v in parts.items() if n.endswith(f'Combined_{k}.R'))
    a=next(v for n,v in parts.items() if n.endswith('Combined.A'))
    un=np.where(a>1e-3,1/np.maximum(a,1e-3),0)
    y,x=(i//4)*T,(i%4)*T
    ch=[g(k)*un for k in ('right','left','top','bottom','front','back')]
    print(i,'alpha max',a.max(),[round(float((c*a).sum()/a.sum()),3) for c in ch])
    # alpha-weighted blur pyramid: removes Monte Carlo noise and bleeds colour outward
    def blur(v,r):
        for ax in (0,1):
            k=np.exp(-0.5*(np.arange(-3*r,3*r+1)/r)**2); k/=k.sum(); v=sum(w*np.roll(v,int(o),ax) for w,o in zip(k,range(-3*r,3*r+1)))
        return v
    for n,c in enumerate(ch):
        out=None; cov=None
        for r in (2,5,12,40):
            w=blur(a,r); f=blur(c*a,r)/np.maximum(w,1e-7); t=np.clip(w/0.08,0,1)
            if out is None: out,cov=f*t,t
            else: out=out+f*t*(1-cov); cov=cov+t*(1-cov)
        ch[n]=out/np.maximum(cov,1e-4)*1.0
    enc=lambda v:np.sqrt(np.clip(v/0.8,0,1))
    A[y:y+T,x:x+T]=np.dstack([enc(ch[0]),enc(ch[1]),enc(ch[2]),a]); B[y:y+T,x:x+T]=np.dstack([enc(ch[3]),enc(ch[4]),enc(ch[5]),np.ones_like(a)])
for n,arr in (('a',A),('b',B)):
    o=oiio.ImageOutput.create('x.png'); f=os.path.join(d,f'cloud_{n}.png'); sp=oiio.ImageSpec(T*4,T*2,4,'uint8'); sp.attribute('oiio:UnassociatedAlpha',1); o.open(f,sp); o.write_image(np.ascontiguousarray(arr)); o.close()
