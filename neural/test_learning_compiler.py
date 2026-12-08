import unittest
from pathlib import Path
import numpy as np
from fleet_worker import load,data,forward
from learning_compiler import ActivationCache,BoundFeatures,paired,DEV,export,train,head_metrics
from lexical_correction import score,design

class LearningTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.a,cls.p,_=load(Path(__file__).resolve().parents[1]/"src/lib/neural/weights.ts")
        cls.d,_=data(128,20261301)
    def cache(self,cap=1048576):return ActivationCache("a"*40,"test",cap)
    def test_exact_cache_and_invalidation(self):
        x=self.d[0].copy();b=BoundFeatures.from_array(x);c=self.cache()
        h=c.encode(self.p,b)
        np.testing.assert_array_equal(h,forward(self.p,x,self.d[2])[1])
        with self.assertRaises(ValueError):h.setflags(write=True)
        changed={k:v.copy() for k,v in self.p.items()}
        changed["action.weight"]+=1
        self.assertIs(h,c.encode(changed,b))
        changed["e2.bias"]+=1
        self.assertFalse(np.array_equal(h,c.encode(changed,b)))
        x[0,0]+=10
        self.assertIs(h,c.encode(self.p,b))
        self.assertFalse(np.array_equal(h,c.encode(self.p,x)))
        self.assertEqual(c.stats()["hits"],2)
    def test_bounded_and_invalid(self):
        c=self.cache(100);b=BoundFeatures.from_array(self.d[0])
        c.encode(self.p,b);self.assertEqual(c.bytes,0)
        with self.assertRaises(ValueError):BoundFeatures(b.shape,b.payload,"0"*64)
        with self.assertRaises(ValueError):BoundFeatures.from_array(np.full_like(self.d[0],np.nan))
        with self.assertRaises(ValueError):self.cache().encode(self.p,self.d[0][:,:5])
    def test_counterfactual_pair_structure(self):
        x,y,a=paired(128,100,DEV,["Request {}"])
        np.testing.assert_array_equal(x[::2,1024:],x[1::2,1024:])
        diff=y[::2]!=y[1::2]
        self.assertTrue(np.all(diff.sum(1)==1))
        self.assertTrue(np.all(diff[np.arange(len(a)),a]))
    def test_frozen_decoder_and_training_determinism(self):
        h=self.cache().encode(self.p,self.d[0]);y=self.d[1]
        w,b,_=train(h,y,self.p,.01,"hard",11,steps=4)
        w2,b2,_=train(h,y,self.p,.01,"hard",11,steps=4)
        np.testing.assert_array_equal(w,w2);np.testing.assert_array_equal(b,b2)
        _,p=export(self.a,self.p,w,b)
        for k in self.p:
            if not k.startswith("action."):np.testing.assert_array_equal(self.p[k],p[k])
        np.testing.assert_array_equal(forward(self.p,self.d[0],self.d[2])[-1],forward(p,self.d[0],self.d[2])[-1])
    def test_lexical_abstention(self):
        h=self.cache().encode(self.p,self.d[0])
        w=np.zeros((1025,12),np.float32)
        z,n=score(self.p,h,design(self.d[0]),w,.75)
        self.assertEqual(n,0)
        np.testing.assert_array_equal(z,(h@self.p["action.weight"].T+self.p["action.bias"]).reshape(-1,4,3))
