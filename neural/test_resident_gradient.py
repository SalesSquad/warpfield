import unittest
from pathlib import Path
import numpy as np
from fleet_worker import load,data,numpy_grad
from resident_gradient import ResidentGradient

class ResidentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import mlx.core as mx
        except ImportError:
            raise unittest.SkipTest("MLX unavailable")
        if not mx.metal.is_available():
            raise unittest.SkipTest("Metal unavailable")
        _,cls.p,_=load(Path(__file__).resolve().parents[1]/"src/lib/neural/weights.ts")
        cls.d,_=data(272,20261281)
        cls.r=ResidentGradient(cls.p)

    def test_graph_parity_and_reuse(self):
        for start,count in ((0,32),(32,64),(64,128),(0,256),(256,16),(0,32)):
            b=tuple(x[start:start+count] for x in self.d)
            loss,g=numpy_grad(self.p,b)
            actual,v=self.r(b)
            self.assertLess(float(np.linalg.norm(v.astype(np.float64)-g)/np.linalg.norm(g)),.001)
            self.assertLess(abs(actual-loss)/max(abs(loss),1e-12),.001)
            self.assertEqual(len(v),170928)
        b=tuple(x[:32] for x in self.d)
        a,g=self.r(b);c,h=self.r(b)
        self.assertEqual(a,c);np.testing.assert_array_equal(g,h)

    def test_refusal_recovery_and_immutable_parameters(self):
        b=tuple(x[:32].copy() for x in self.d)
        loss,g=self.r(b)
        for k,value in ((0,np.nan),(1,3),(2,9999),(3,-2),(4,2)):
            bad=[v.copy() for v in b];bad[k].flat[0]=value
            with self.assertRaises(ValueError):self.r(tuple(bad))
        with self.assertRaises(ValueError):self.r(tuple(v[:0] for v in b))
        p={k:v.copy() for k,v in self.p.items()}
        other=ResidentGradient(p);p["e1.weight"].fill(0)
        l,v=other(b);self.assertEqual(l,loss);np.testing.assert_array_equal(v,g)
        l,v=self.r(b);self.assertEqual(l,loss);np.testing.assert_array_equal(v,g)

if __name__=="__main__":unittest.main()
