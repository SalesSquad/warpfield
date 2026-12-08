import unittest
from autonomous_candidate import gate
class GateTest(unittest.TestCase):
    def test_strict_multiaxis_gate(self):
        b={"joint":.7,"allIntents":.65,"tokenAccuracy":.9,"meanLoss":.5}
        self.assertTrue(gate(b,{**b,"joint":.706,"meanLoss":.49}))
        self.assertFalse(gate(b,b))
        for key,value in (("allIntents",.64),("tokenAccuracy",.89),("meanLoss",.51),("joint",float("nan"))):
            self.assertFalse(gate(b,{**b,"joint":.71,key:value}))
if __name__ == "__main__":
    unittest.main()
