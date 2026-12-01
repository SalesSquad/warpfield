import unittest
import numpy as np
from corpus_v3 import batch,fixture,sample,pack,FIELDS,COUNT,LEGS,CONTEXT
class CorpusTest(unittest.TestCase):
 def test_determinism(self):
  a=batch(20261201,11,64);b=batch(20261201,11,64)
  for x,y in zip(a[:3],b[:3]):self.assertTrue(np.array_equal(x,y))
  self.assertEqual(a[3],b[3]);self.assertEqual(fixture()[1],fixture()[1])
 def test_all_tasks_and_languages(self):
  _,_,_,rows=batch(20261201,0,512)
  self.assertEqual({r["kind"] for r in rows},{"nav","mission","log"})
  self.assertEqual({r["lang"] for r in rows},{"en","fi","sv"})
  for r in rows:
   self.assertIsNotNone(pack(r))
   if r["kind"]=="nav":
    self.assertEqual(len(r["actions"]),7)
    for t,(lo,n) in zip(r["actions"],FIELDS):self.assertTrue(lo<=t<lo+n)
   elif r["kind"]=="mission":self.assertEqual(len(r["actions"]),15);self.assertEqual(r["actions"][0],LEGS+1)
   else:self.assertEqual(r["actions"],[COUNT+len(r["places"])])
 def test_split(self):
  _,_,_,train=batch(20261201,0,256)
  _,_,_,test=batch(20261209,0,256,"test")
  self.assertLess(len(set(r["prompt"] for r in train)&set(r["prompt"] for r in test)),20)
if __name__=="__main__":unittest.main()
