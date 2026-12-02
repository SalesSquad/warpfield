import Foundation
import CoreML
struct Fixture: Decodable { let features: [Double]; let hidden: [Double]; let logits: [Double] }
struct Receipt: Decodable { let parity: Fixture }
func array(_ values: [Double]) throws -> MLMultiArray {
  let a = try MLMultiArray(shape:[1,NSNumber(value:values.count)],dataType:.float32)
  for (i,v) in values.enumerated() { a[i] = NSNumber(value:v) }
  return a
}
func extract(_ value: MLFeatureValue?) throws -> [Double] {
  guard let arr=value?.multiArrayValue else { throw NSError(domain:"Warpfield",code:1) }
  return (0..<arr.count).map{arr[$0].doubleValue}
}
func maxError(_ a:[Double],_ b:[Double])->Double { zip(a,b).map{abs($0-$1)}.max() ?? .infinity }
func heads(_ values:[Double])->[Int] {
 (0..<4).map { h in (0..<3).max(by:{values[h*3+$0]<values[h*3+$1]})! }
}
@main struct Verify {
 static func main() async throws {
  let root=URL(fileURLWithPath:CommandLine.arguments[1])
  let fixture=try JSONDecoder().decode(Receipt.self,from:Data(contentsOf:root.appendingPathComponent("training-receipt.json"))).parity
  let config=MLModelConfiguration(); config.computeUnits = .cpuAndNeuralEngine
  let eURL=try await MLModel.compileModel(at:root.appendingPathComponent("Encoder.mlpackage"))
  let dURL=try await MLModel.compileModel(at:root.appendingPathComponent("Decoder.mlpackage"))
  defer {try? FileManager.default.removeItem(at:eURL);try? FileManager.default.removeItem(at:dURL)}
  let enc=try MLModel(contentsOf:eURL,configuration:config)
  let dec=try MLModel(contentsOf:dURL,configuration:config)
  let cpu=MLModelConfiguration();cpu.computeUnits = .cpuOnly
  let cpuEnc=try MLModel(contentsOf:eURL,configuration:cpu)
  let input=try MLDictionaryFeatureProvider(dictionary:["x": MLFeatureValue(multiArray:try array(fixture.features))])
  let result=try await enc.prediction(from:input)
  let hidden=try extract(result.featureValue(for:"hidden"))
  let logits=try extract(result.featureValue(for:"logits"))
  let cpuLogits=try await extract(cpuEnc.prediction(from:input).featureValue(for:"logits"))
  guard heads(logits)==heads(fixture.logits), heads(cpuLogits)==heads(logits), maxError(logits,fixture.logits)<0.2 else {throw NSError(domain:"Parity",code:2)}
  let wURL=root.deletingLastPathComponent().appendingPathComponent("src/lib/neural/weights.ts")
  var raw=try String(contentsOf:wURL,encoding:.utf8)
  raw.removeFirst("export const weights = ".count);raw=raw.trimmingCharacters(in:.whitespacesAndNewlines);raw.removeLast()
  let artifact=try JSONSerialization.jsonObject(with:Data(raw.utf8)) as! [String:Any]
  let vocab=artifact["vocab"] as! [String];let length=artifact["sequenceLength"] as! Int
  var inputD=hidden + Array(repeating:0.0,count:vocab.count+length)
  inputD[hidden.count]=1;inputD[hidden.count+vocab.count]=1
  let decoderInput=try MLDictionaryFeatureProvider(dictionary:["x":MLFeatureValue(multiArray:try array(inputD))])
  let tokenLogits=try await extract(dec.prediction(from:decoderInput).featureValue(for:"tokens"))
  guard tokenLogits.count==vocab.count,tokenLogits.allSatisfy({$0.isFinite}) else {throw NSError(domain:"Decoder",code:3)}
  func bench(_ model: MLModel,_ n:Int) async throws->Double {
    let start=ContinuousClock.now
    for _ in 0..<n {_=try await model.prediction(from:input)}
    let elapsed=start.duration(to:.now).components
    return (Double(elapsed.seconds)*1000+Double(elapsed.attoseconds)/1e15)/Double(n)
  }
  var plans:[String:[[String:String]]]=[:]
  for (name,url) in [("encoder",eURL),("decoder",dURL)] {
   let plan=try await MLComputePlan.load(contentsOf:url,configuration:config)
   if case let .program(program)=plan.modelStructure,let function=program.functions["main"] {
    plans[name]=function.block.operations.compactMap { op in
      guard let usage=plan.deviceUsage(for:op) else {return nil}
      return ["operator":op.operatorName,"preferred":String(describing:usage.preferred),"supported":String(describing:usage.supported)]
    }
   }
  }
  let report:[String:Any]=["schema":"warpfield.coreml.verification.v1","computeUnits":"cpuAndNeuralEngine","heads":heads(logits),"maxLogitErrorVsMLX":maxError(logits,fixture.logits),"maxHiddenErrorVsMLX":maxError(hidden,fixture.hidden),"maxLogitErrorVsCPUCoreML":maxError(logits,cpuLogits),"encoderMeanMillisecondsANEAllowed":try await bench(enc,300),"encoderMeanMillisecondsCPUOnly":try await bench(cpuEnc,300),"decoderTokenCount":tokenLogits.count,"placementPlan":plans,"qualification":"Core ML preferred placement is a compute plan, not measured hardware counters. Prediction ran on physical Apple Silicon with ANE allowed."]
  let data=try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys])
  try data.write(to:root.appendingPathComponent("coreml-receipt.json"))
  print(String(decoding:data,as:UTF8.self))
 }
}
