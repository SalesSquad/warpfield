import Foundation
import CoreML
struct Fixture: Decodable { let features: [Double]; let hidden: [Double]; let logits: [Double] }
struct Receipt: Decodable { let parity: Fixture }
func batch(_ v:[Double],_ count:Int) throws -> MLMultiArray {
 let a=try MLMultiArray(shape:[1,NSNumber(value:v.count),1,NSNumber(value:count)],dataType:.float32)
 for (i,x) in v.enumerated() {for j in 0..<count {a[i*count+j]=NSNumber(value:x)}}
 return a
}
func extract(_ value:MLFeatureValue?,_ channels:Int,_ count:Int) throws -> [Double] {
 guard let a=value?.multiArrayValue,a.count==channels*count else{throw NSError(domain:"BatchShape",code:1)}
 return (0..<channels).map{a[$0*count].doubleValue}
}
func maxError(_ a:[Double],_ b:[Double])->Double{zip(a,b).map{abs($0-$1)}.max() ?? .infinity}
@main struct BatchVerify {
 static func main() async throws {
  let root=URL(fileURLWithPath:CommandLine.arguments[1]);let fixture=try JSONDecoder().decode(Receipt.self,from:Data(contentsOf:root.appendingPathComponent("training-receipt.json"))).parity
  let c=MLModelConfiguration();c.computeUnits = .cpuAndNeuralEngine
  let cpu=MLModelConfiguration();cpu.computeUnits = .cpuOnly
  let n=128
  let url=try await MLModel.compileModel(at:root.appendingPathComponent("BatchEncoder.mlpackage"))
  let du=try await MLModel.compileModel(at:root.appendingPathComponent("BatchDecoder.mlpackage"))
  defer{try? FileManager.default.removeItem(at:url);try? FileManager.default.removeItem(at:du)}
  let enc=try MLModel(contentsOf:url,configuration:c), cpuEnc=try MLModel(contentsOf:url,configuration:cpu),dec=try MLModel(contentsOf:du,configuration:c)
  let input=try MLDictionaryFeatureProvider(dictionary:["x":MLFeatureValue(multiArray:try batch(fixture.features,n))])
  let out=try await enc.prediction(from:input)
  let h=try extract(out.featureValue(for:"hidden"),96,n)
  let logits=try extract(out.featureValue(for:"logits"),12,n)
  let cpuLogits=try await extract(cpuEnc.prediction(from:input).featureValue(for:"logits"),12,n)
  guard maxError(logits,fixture.logits)<0.2,maxError(logits,cpuLogits)<0.2 else {throw NSError(domain:"Parity",code:2)}
  var x=h+Array(repeating:0.0,count:68+23);x[96]=1;x[164]=1
  let di=try MLDictionaryFeatureProvider(dictionary:["x":MLFeatureValue(multiArray:try batch(x,n))])
  let token=try await extract(dec.prediction(from:di).featureValue(for:"tokens"),68,n)
  guard token.allSatisfy({$0.isFinite}) else{throw NSError(domain:"Tokens",code:3)}
  func bench(_ model:MLModel) async throws->Double {
   let start=ContinuousClock.now
   for _ in 0..<60{_=try await model.prediction(from:input)}
   let t=start.duration(to:.now).components
   return (Double(t.seconds)*1000+Double(t.attoseconds)/1e15)/60
  }
  var plans:[String:[[String:String]]]=[:]
  for (name,u) in [("encoder",url),("decoder",du)]{
   let plan=try await MLComputePlan.load(contentsOf:u,configuration:c)
   if case let .program(p)=plan.modelStructure,let f=p.functions["main"]{
    plans[name]=f.block.operations.compactMap{op in
     guard let v=plan.deviceUsage(for:op)else{return nil}
     return ["op":op.operatorName,"preferred":String(describing:v.preferred),"supported":v.supported.map{String(describing:$0)}.joined(separator:",")]
    }
   }
  }
  let report:[String:Any]=["schema":"warpfield.coreml.batch.v1","batch":n,"maxLogitErrorVsMLX":maxError(logits,fixture.logits),"maxLogitErrorVsCPUCoreML":maxError(logits,cpuLogits),"encoderMeanMillisecondsANEAllowed":try await bench(enc),"encoderMeanMillisecondsCPUOnly":try await bench(cpuEnc),"decoderTokens":token.count,"placementPlan":plans,"qualification":"Core ML plan preferred device is not hardware counter evidence."]
  let data=try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys]);try data.write(to:root.appendingPathComponent("batch-coreml-receipt.json"));print(String(decoding:data,as:UTF8.self))
 }
}
