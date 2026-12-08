import unittest
from pathlib import Path
import numpy as np
from fleet_worker import load,data,numpy_grad
from resident_gradient import ResidentGradient

class PipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try: import mlx.core as mx
        except ImportError: raise unittest.SkipTest("MLX unavailable")
        if not mx.metal.is_available():raise unittest.SkipTest("Metal unavailable")
        _,cls.p,_=load(Path(__file__).resolve().parents[1]/"src/lib/neural/weights.ts")
        d,_=data(400,20261281)
        cls.batches=[tuple(x[i:i+64] for x in d) for i in range(0,400,64)]
        cls.r=ResidentGradient(cls.p)

    def test_exact_order_depths(self):
        l,g=self.r.accumulate(self.batches,1)
        for depth in (2,4,8):
            v,h=self.r.accumulate(self.batches,depth)
            self.assertEqual(l,v);np.testing.assert_array_equal(g,h)

    def test_drained_after_failure(self):
        l,g=self.r.accumulate(self.batches,1)
        bad=[x.copy() for x in self.batches[0]];bad[0][0,0]=np.nan
        for depth in (2,4,8):
            with self.assertRaises(ValueError):self.r.accumulate([self.batches[0],tuple(bad)],depth)
            v,h=self.r.accumulate(self.batches,depth)
            self.assertEqual(l,v);np.testing.assert_array_equal(g,h)
        for depth in (0,3,9):
            with self.assertRaises(ValueError):self.r.accumulate(self.batches,depth)
        with self.assertRaises(ValueError):self.r.accumulate([],4)
