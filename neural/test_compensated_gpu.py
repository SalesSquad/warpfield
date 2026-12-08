import unittest
from pathlib import Path
import numpy as np
from fleet_worker import load, data, grad, numpy_grad, profile

ROOT = Path(__file__).resolve().parents[1]

class CompensatedGpuTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _, cls.params, _ = load(ROOT / "src/lib/neural/weights.ts")
        d, _ = data(96, 20261281, "train")
        cls.batch = tuple(v[:32] for v in d)

    def test_cpu_profile_remains_opt_in(self):
        _, rows = profile(self.params, self.batch, False, True)
        self.assertNotIn("mlx-gpu-compensated", {r["backend"] for r in rows})
        self.assertNotIn("mlx-gpu", {r["backend"] for r in rows})

    def test_physical_gpu_gradient(self):
        try:
            import mlx.core as mx
        except ImportError:
            self.skipTest("MLX not installed")
        if not mx.metal.is_available():
            self.skipTest("Metal not available")
        loss, reference = numpy_grad(self.params, self.batch)
        actual_loss, actual = grad(self.params, self.batch, "mlx-gpu-compensated")
        self.assertEqual(len(actual), 170928)
        self.assertTrue(np.isfinite(actual).all())
        self.assertLess(float(np.linalg.norm(actual.astype(np.float64)-reference)/np.linalg.norm(reference)), .001)
        self.assertLess(abs(actual_loss-loss)/max(abs(loss),1e-12), .001)

if __name__ == "__main__":
    unittest.main()
