"""Opt-in resident Metal graph; the existing NumPy objective is the oracle."""
from collections import deque
import numpy as np
from corpus import L, N, F
from fleet_worker import ORDER

class ResidentGradient:
    """Immutable resident model, shape-specialized compiled graph, final-only readback."""
    def __init__(self, params, compiled=True):
        import mlx.core as mx
        if not mx.metal.is_available():
            raise RuntimeError("Metal unavailable")
        self.mx = mx
        mx.set_default_device(mx.gpu)
        self.params = {}
        for n,k in ORDER:
            name=n+"."+k
            a=np.asarray(params[name], dtype=np.float32)
            if not np.isfinite(a).all() or np.max(np.abs(a))>65504:
                raise ValueError("invalid resident checkpoint")
            self.params[name]=mx.array(a.copy())
        self.mx.set_default_device(mx.gpu)
        self.pos=mx.eye(L,dtype=mx.float32)
        self.ids=mx.arange(N)
        self.classes=mx.arange(3)
        mx.eval(self.params,self.pos,self.ids,self.classes)
        self.compiled=compiled
        self.graph=mx.compile(self._graph) if compiled else self._graph

    def _mm(self,a,b):
        mx=self.mx
        ah=a.astype(mx.float16).astype(mx.float32); al=a-ah
        bh=b.astype(mx.float16).astype(mx.float32); bl=b-bh
        return (ah@bh)+(ah@bl)+(al@bh)+(al@bl)

    def _ce(self,logits,labels,w,classes):
        mx=self.mx
        z=logits-mx.max(logits,axis=-1,keepdims=True)
        e=mx.exp(z); total=mx.sum(e,axis=-1,keepdims=True)
        target=mx.take_along_axis(z,labels[...,None],axis=-1)[...,0]
        loss=(mx.log(total[...,0])-target)*w
        g=(e/total-(labels[...,None]==classes).astype(mx.float32))*w[...,None]
        return mx.sum(loss),g

    def _graph(self,x,y,prev,target,mask):
        mx=self.mx;p=self.params;mm=self._mm
        h1=mx.maximum(mm(x,p["e1.weight"].T)+p["e1.bias"],0)
        h=mx.maximum(mm(h1,p["e2.weight"].T)+p["e2.bias"],0)
        a=mm(h,p["action.weight"].T)+p["action.bias"]
        z=mx.concatenate((mx.broadcast_to(h[:,None,:],(x.shape[0],L,96)),
            (prev[:,:,None]==self.ids).astype(mx.float32),
            mx.broadcast_to(self.pos[None,:,:],(x.shape[0],L,L))),axis=-1)
        dh=mx.maximum(mm(z,p["d1.weight"].T)+p["d1.bias"],0)
        tok=mm(dh,p["d2.weight"].T)+p["d2.bias"]
        al,da=self._ce(a.reshape(-1,4,3),y,mx.broadcast_to(mask[:,None]/4,(x.shape[0],4)),self.classes)
        da=da.reshape(-1,12)
        valid=target>=0
        dl,dt=self._ce(tok,mx.maximum(target,0),valid.astype(mx.float32)/mx.maximum(valid.sum(axis=1,keepdims=True),1),self.ids)
        g={}
        def layer(n,inp,dy):
            m=inp.reshape(-1,inp.shape[-1]);d=dy.reshape(-1,dy.shape[-1])
            g[n+".weight"]=mm(d.T,m);g[n+".bias"]=d.sum(axis=0)
            return mm(dy,p[n+".weight"])
        d=layer("d2",dh,dt)*(dh>0)
        dh_from_decoder=layer("d1",z,d)[:,:,:96].sum(axis=1)
        d=(layer("action",h,da)+dh_from_decoder)*(h>0)
        d=layer("e2",h1,d)*(h1>0);layer("e1",x,d)
        return al+dl,mx.concatenate([g[n+"."+k].reshape(-1) for n,k in ORDER])

    def _submit(self,batch,asynchronous=False):
        mx=self.mx
        x,y,prev,target,mask=batch
        n=len(x)
        if not 0<n<=256 or x.shape!=(n,F) or y.shape!=(n,4) or prev.shape!=(n,L) or target.shape!=(n,L) or mask.shape!=(n,):
            raise ValueError("invalid batch shape")
        if not np.isfinite(x).all() or np.max(np.abs(x))>65504 or not np.isfinite(mask).all() or np.any((mask<0)|(mask>1)):
            raise ValueError("invalid batch input")
        if any(v.dtype.kind not in "iu" for v in (y,prev,target)) or np.any((y<0)|(y>=3)) or np.any((prev<0)|(prev>=N)) or np.any((target< -1)|(target>=N)) or not np.all((target>=0).any(axis=1)):
            raise ValueError("invalid batch labels")
        mx.set_default_device(mx.gpu)
        loss,g=self.graph(mx.array(x,dtype=mx.float32),mx.array(y),mx.array(prev),mx.array(target),mx.array(mask,dtype=mx.float32))
        if asynchronous:mx.async_eval(loss,g)
        else:mx.eval(loss,g)
        return loss,g

    def _read(self,result):
        loss,g=result
        self.mx.eval(loss,g)
        value=float(loss.item()); grad=np.array(g)
        if not np.isfinite(value) or not np.isfinite(grad).all() or value<0:
            raise ValueError("nonfinite or negative resident result")
        return value,grad.astype("<f4",copy=False)

    def __call__(self,batch):
        return self._read(self._submit(batch))

    def accumulate(self,batches,depth=1):
        """One bounded, ordered shard; no partial result on failure.

        MLX async_eval is experimental. It queues actual GPU work, not a
        guarantee that device kernels overlap. No cross-thread use.
        """
        if depth not in (1,2,4,8):raise ValueError("invalid pipeline depth")
        if getattr(self,"_active",False):raise RuntimeError("resident session busy")
        self._active=True
        pending=deque();g=np.zeros(sum(int(v.size) for v in self.params.values()),np.float64)
        loss=0.;count=0
        def harvest():
            nonlocal loss,count
            l,v=self._read(pending.popleft())
            g[:]+=v;loss+=l;count+=1
        try:
            for batch in batches:
                pending.append(self._submit(batch,asynchronous=depth>1))
                if len(pending)>=depth:harvest()
            while pending:harvest()
            if not count or not np.isfinite(g).all() or not np.isfinite(loss):
                raise ValueError("empty or invalid shard")
            return loss,g
        except BaseException:
            # Drain submitted work before permitting another use. No partial
            # optimizer update or result survives this function.
            self.mx.synchronize(self.mx.gpu)
            raise
        finally:
            self._active=False
