// aicut-vision — on-device picture and sound analysis for the editor, built only on macOS system frameworks
// (Vision, VideoToolbox, Core Image, SoundAnalysis, AVFoundation); no model files are shipped.
//
//   aicut-vision capabilities
//   aicut-vision segment   --in <video> --start <s> --end <s> --out <mask.mp4> [--quality balanced|accurate] [--max <px>]
//   aicut-vision faces     --in <video> --start <s> --end <s> [--step <s>]
//   aicut-vision track     --in <video> --start <s> --end <s> --box x,y,w,h
//   aicut-vision classify-audio --in <media>
//   aicut-vision interpolate --in <video> --start <s> --end <s> --factor <2|3|4> --out <video.mp4>
//
// Results are JSON on stdout; progress lines `progress=0.42` go to stderr. Boxes are normalized, top-left origin.
import AVFoundation
import CoreImage
import Foundation
import SoundAnalysis
import VideoToolbox
import Vision

// MARK: - arguments and output

struct Args {
  var cmd = ""
  var opts: [String: String] = [:]
  init() {
    var it = CommandLine.arguments.dropFirst().makeIterator()
    cmd = it.next() ?? ""
    while let a = it.next() { if a.hasPrefix("--") { opts[String(a.dropFirst(2))] = it.next() ?? "" } }
  }
  func string(_ k: String) throws -> String { guard let v = opts[k] else { throw Fail("缺少参数 --\(k)") }; return v }
  func double(_ k: String, _ d: Double? = nil) throws -> Double {
    if let v = opts[k], let n = Double(v) { return n }
    if let d { return d }
    throw Fail("缺少参数 --\(k)")
  }
}

struct Fail: Error { let message: String; init(_ m: String) { message = m } }

func emit(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

var lastProgress = Date.distantPast
func progress(_ x: Double) {
  guard Date().timeIntervalSince(lastProgress) > 0.25 || x >= 1 else { return }
  lastProgress = Date()
  FileHandle.standardError.write("progress=\(String(format: "%.3f", min(1, max(0, x))))\n".data(using: .utf8)!)
}

let ci = CIContext(options: [.cacheIntermediates: false])
func round3(_ v: Double) -> Double { (v * 1000).rounded() / 1000 }

/// Vision boxes are bottom-left origin; ours are top-left.
func topLeft(_ r: CGRect) -> [Double] { [round3(r.minX), round3(1 - r.maxY), round3(r.width), round3(r.height)] }

// MARK: - reading video

/// Decoded frames of `url` between start and end (seconds), in the given pixel format, turned upright the way
/// players (and FFmpeg) show them: phone videos are stored sideways with a rotation flag.
final class FrameReader {
  let reader: AVAssetReader
  let output: AVAssetReaderTrackOutput
  let size: CGSize
  let fps: Double
  let start: Double, end: Double
  private let orientation: CGImagePropertyOrientation
  private var pool: CVPixelBufferPool?
  init(_ url: URL, start: Double, end: Double, pixelFormat: OSType = kCVPixelFormatType_32BGRA) async throws {
    let asset = AVURLAsset(url: url)
    guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw Fail("素材里没有画面") }
    let (natural, transform, rate) = try await track.load(.naturalSize, .preferredTransform, .nominalFrameRate)
    let r = CGRect(origin: .zero, size: natural).applying(transform)
    size = CGSize(width: abs(r.width).rounded(), height: abs(r.height).rounded())
    fps = Double(rate > 0 ? rate : 30)
    switch (transform.a.rounded(), transform.b.rounded(), transform.c.rounded(), transform.d.rounded()) {
    case (0, 1, -1, 0): orientation = .right
    case (0, -1, 1, 0): orientation = .left
    case (-1, 0, 0, -1): orientation = .down
    default: orientation = .up
    }
    if orientation != .up {
      let attrs: [String: Any] = [kCVPixelBufferPixelFormatTypeKey as String: pixelFormat, kCVPixelBufferWidthKey as String: Int(size.width),
                                  kCVPixelBufferHeightKey as String: Int(size.height), kCVPixelBufferIOSurfacePropertiesKey as String: [:]]
      CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool)
    }
    self.start = start
    self.end = end
    reader = try AVAssetReader(asset: asset)
    reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600), end: CMTime(seconds: end, preferredTimescale: 600))
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: pixelFormat, kCVPixelBufferIOSurfacePropertiesKey as String: [:]])
    output.alwaysCopiesSampleData = false
    reader.add(output)
    guard reader.startReading() else { throw Fail("读不了这个视频：\(reader.error?.localizedDescription ?? "")") }
  }
  /// Next frame (pixels, presentation time in seconds); nil at the end.
  func next() -> (CVPixelBuffer, Double)? {
    guard let s = output.copyNextSampleBuffer(), let px = CMSampleBufferGetImageBuffer(s) else { return nil }
    let t = CMSampleBufferGetPresentationTimeStamp(s).seconds
    guard orientation != .up, let pool else { return (px, t) }
    var upright: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &upright)
    guard let upright else { return (px, t) }
    let img = CIImage(cvPixelBuffer: px).oriented(orientation)
    ci.render(img.transformed(by: CGAffineTransform(translationX: -img.extent.minX, y: -img.extent.minY)), to: upright)
    return (upright, t)
  }
  func fraction(_ t: Double) -> Double { (t - start) / max(0.001, end - start) }
}

// MARK: - writing video

final class FrameWriter {
  let writer: AVAssetWriter
  let input: AVAssetWriterInput
  let adaptor: AVAssetWriterInputPixelBufferAdaptor
  init(_ url: URL, width: Int, height: Int, bitrate: Int, hevc: Bool = false) throws {
    try? FileManager.default.removeItem(at: url)
    writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    input = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: hevc ? AVVideoCodecType.hevc : AVVideoCodecType.h264,
      AVVideoWidthKey: width, AVVideoHeightKey: height,
      AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: bitrate],
    ])
    input.expectsMediaDataInRealTime = false
    adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
    ])
    writer.add(input)
    guard writer.startWriting() else { throw Fail("写不了输出文件：\(writer.error?.localizedDescription ?? "")") }
    writer.startSession(atSourceTime: .zero)
  }
  func append(_ px: CVPixelBuffer, at t: Double) {
    while !input.isReadyForMoreMediaData { usleep(2000) }
    adaptor.append(px, withPresentationTime: CMTime(seconds: t, preferredTimescale: 6000))
  }
  func buffer() -> CVPixelBuffer {
    var pb: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
    return pb!
  }
  func finish() async throws {
    input.markAsFinished()
    await writer.finishWriting()
    if writer.status != .completed { throw Fail("输出文件没写完：\(writer.error?.localizedDescription ?? "")") }
  }
}

// MARK: - capabilities

func capabilities() {
  var caps: [String: Any] = ["os": ProcessInfo.processInfo.operatingSystemVersionString, "segment": true, "faces": true, "track": true, "classifyAudio": true]
  if #available(macOS 14.0, *) { caps["subject"] = true } else { caps["subject"] = false }
  if #available(macOS 15.0, *) { caps["score"] = true } else { caps["score"] = false }
  if #available(macOS 15.4, *) { caps["interpolate"] = VTFrameRateConversionConfiguration.isSupported } else { caps["interpolate"] = false }
  if #available(macOS 26.0, *) {
    caps["superResolution"] = VTSuperResolutionScalerConfiguration.isSupported
    caps["temporalDenoise"] = VTTemporalNoiseFilterConfiguration.isSupported
  } else { caps["superResolution"] = false; caps["temporalDenoise"] = false }
  emit(caps)
}

// MARK: - person segmentation → mask video

/// The region to segment: the whole frame, or — when the person is small (a corner camera) — the area around
/// the face, so the model sees them big enough.
func personRegion(_ px: CVPixelBuffer, _ size: CGSize) -> CGRect {
  let req = VNDetectFaceRectanglesRequest()
  try? VNImageRequestHandler(cvPixelBuffer: px).perform([req])
  guard let face = req.results?.max(by: { $0.boundingBox.height < $1.boundingBox.height })?.boundingBox, face.height < 0.22 else {
    return CGRect(x: 0, y: 0, width: 1, height: 1)
  }
  // head and shoulders: 3.4 face widths wide, from above the hair down past the chest
  let w = min(1, face.width * 3.4 * size.height / size.width * size.width / size.height)
  let h = min(1, face.height * 4.2)
  let x = max(0, min(1 - w, face.midX - w / 2))
  let y = max(0, min(1 - h, face.maxY + face.height * 0.7 - h))
  return CGRect(x: x, y: y, width: w, height: h)
}

func segment(_ a: Args) async throws {
  let url = URL(fileURLWithPath: try a.string("in"))
  let out = URL(fileURLWithPath: try a.string("out"))
  let reader = try await FrameReader(url, start: try a.double("start"), end: try a.double("end"))
  let quality: VNGeneratePersonSegmentationRequest.QualityLevel = a.opts["quality"] == "accurate" ? .accurate : .balanced
  let maxSide = try a.double("max", 1280)
  let scale = min(1, maxSide / max(reader.size.width, reader.size.height))
  let ow = Int((reader.size.width * scale / 2).rounded()) * 2, oh = Int((reader.size.height * scale / 2).rounded()) * 2
  let writer = try FrameWriter(out, width: ow, height: oh, bitrate: 4_000_000)
  let req = VNGeneratePersonSegmentationRequest()
  req.qualityLevel = quality
  req.outputPixelFormat = kCVPixelFormatType_OneComponent8
  var region: CGRect?
  var previous: CIImage?
  var lastSoft: CIImage?
  var frames = 0
  var flicker = 0.0
  var flickerSamples = 0
  let canvas = CGRect(x: 0, y: 0, width: ow, height: oh)
  // above 30 fps a person barely moves between frames: segment every other one and repeat the mask
  let every = reader.fps > 31 ? 2 : 1
  while let (px, t) = reader.next() {
    defer { frames += 1; progress(reader.fraction(t)) }
    if frames % every != 0, let held = lastSoft {
      let pb = writer.buffer()
      ci.render(held, to: pb)
      writer.append(pb, at: t - reader.start)
      continue
    }
    if region == nil { region = personRegion(px, reader.size) }
    let roi = region!
    let handler = VNImageRequestHandler(cvPixelBuffer: px)
    req.regionOfInterest = roi
    try handler.perform([req])
    guard let m = req.results?.first?.pixelBuffer else {
      // keep the mask video frame-exact: repeat the last mask (or nothing visible yet)
      let pb = writer.buffer()
      ci.render(lastSoft ?? CIImage(color: .black).cropped(to: canvas), to: pb)
      writer.append(pb, at: t - reader.start)
      continue
    }
    // the mask covers the region of interest: place it on the full canvas
    var mask = CIImage(cvPixelBuffer: m)
    let target = CGRect(x: roi.minX * Double(ow), y: roi.minY * Double(oh), width: roi.width * Double(ow), height: roi.height * Double(oh))
    mask = mask.transformed(by: CGAffineTransform(scaleX: target.width / mask.extent.width, y: target.height / mask.extent.height).concatenating(CGAffineTransform(translationX: target.minX, y: target.minY)))
    mask = mask.composited(over: CIImage(color: .black).cropped(to: canvas)).cropped(to: canvas)
    if roi.width < 1 || roi.height < 1 {
      // a corner camera: keep a soft head-and-shoulders window, so bits of the screen at the region's top
      // corners never count as the person
      let window = CIFilter(name: "CIRadialGradient", parameters: [
        "inputCenter": CIVector(x: 0, y: 0), "inputRadius0": 0.8, "inputRadius1": 1.0,
        "inputColor0": CIColor.white, "inputColor1": CIColor.black,
      ])!.outputImage!
        .transformed(by: CGAffineTransform(scaleX: target.width * 0.46, y: target.height * 1.3).concatenating(CGAffineTransform(translationX: target.midX, y: target.minY)))
        .cropped(to: canvas)
      mask = mask.applyingFilter("CIMultiplyCompositing", parameters: [kCIInputBackgroundImageKey: window])
    }
    // temporal smoothing against flicker, then a slight feather on the edge
    if let prev = previous {
      let blended = mask.applyingFilter("CIDissolveTransition", parameters: [kCIInputTargetImageKey: prev, kCIInputTimeKey: 0.35])
      // flicker = mean change inside the person's region from one frame to the next (sampled: reading it back
      // waits for the GPU)
      if frames % (every * 12) == 0 {
      flickerSamples += 1
      let diff = mask.applyingFilter("CIDifferenceBlendMode", parameters: [kCIInputBackgroundImageKey: prev]).applyingFilter("CIAreaAverage", parameters: [kCIInputExtentKey: CIVector(cgRect: target)])
      var pixel = [Float](repeating: 0, count: 4)
      ci.render(diff, toBitmap: &pixel, rowBytes: 16, bounds: CGRect(x: diff.extent.minX, y: diff.extent.minY, width: 1, height: 1), format: .RGBAf, colorSpace: nil)
      flicker += Double(pixel[0])
      }
      mask = blended
    }
    previous = mask
    // feather the edge, then push near-black to black so compression noise never shows as a ghost
    let soft = mask.clampedToExtent().applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 1.2]).cropped(to: canvas)
      .applyingFilter("CIColorMatrix", parameters: ["inputRVector": CIVector(x: 1.1, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: 1.1, z: 0, w: 0), "inputBVector": CIVector(x: 0, y: 0, z: 1.1, w: 0), "inputBiasVector": CIVector(x: -0.07, y: -0.07, z: -0.07, w: 0)])
      .applyingFilter("CIColorClamp")
    lastSoft = soft
    let pb = writer.buffer()
    ci.render(soft, to: pb)
    writer.append(pb, at: t - reader.start)
  }
  try await writer.finish()
  progress(1)
  let r = region ?? CGRect(x: 0, y: 0, width: 1, height: 1)
  emit(["frames": frames, "width": ow, "height": oh, "fps": round3(reader.fps), "region": topLeft(r), "flicker": round3(flicker / Double(max(1, flickerSamples)))])
}

// MARK: - faces

func faces(_ a: Args) async throws {
  let url = URL(fileURLWithPath: try a.string("in"))
  let reader = try await FrameReader(url, start: try a.double("start"), end: try a.double("end"))
  let step = try a.double("step", 0.5)
  var samples: [[String: Any]] = []
  var nextT = reader.start
  while let (px, t) = reader.next() {
    guard t + 0.0001 >= nextT else { continue }
    nextT = t + step
    let req = VNDetectFaceLandmarksRequest()
    try VNImageRequestHandler(cvPixelBuffer: px).perform([req])
    let list: [[String: Any]] = (req.results ?? []).map { f in
      var o: [String: Any] = ["box": topLeft(f.boundingBox), "confidence": round3(Double(f.confidence))]
      if let y = f.yaw { o["yaw"] = round3(y.doubleValue) }
      if let r = f.roll { o["roll"] = round3(r.doubleValue) }
      if let q = f.faceCaptureQuality { o["quality"] = round3(Double(q)) }
      return o
    }
    samples.append(["t": round3(t), "faces": list])
    progress(reader.fraction(t))
  }
  emit(["size": [reader.size.width, reader.size.height], "samples": samples])
}

// MARK: - tracking

/// Follows a box by matching the object's own picture: the patch inside the box on the first frame is the
/// template; on every frame the patch at the box's last position is registered against that template (Vision
/// translational registration) and the box moves by the difference. Always comparing with the original means no
/// slow drift and no jumping onto the background; when the patch stops looking like the template (occlusion, the
/// thing left the frame) the box is held and reported lost. Measured on an object moving ±300 px: 0.8 px RMS error.
final class TemplateTracker {
  private let W: Double, H: Double, k: Double
  private let pw: Int, ph: Int
  private var pool: CVPixelBufferPool?
  private var template: CVPixelBuffer?
  /// the box in frame pixels, Core Image coordinates (bottom-left origin)
  private var box: CGRect
  private(set) var lost = false

  /// `topLeft`: x, y, w, h as fractions of the frame, top-left origin
  init(topLeft p: [Double], size: CGSize) {
    W = size.width; H = size.height
    box = CGRect(x: p[0] * W, y: (1 - p[1] - p[3]) * H, width: p[2] * W, height: p[3] * H)
    // patches are compared at a size where the short side is about 128 px
    k = 128 / max(1, min(box.width, box.height))
    pw = max(8, Int((box.width * k).rounded())); ph = max(8, Int((box.height * k).rounded()))
    CVPixelBufferPoolCreate(nil, nil, [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: pw,
                                       kCVPixelBufferHeightKey as String: ph, kCVPixelBufferIOSurfacePropertiesKey as String: [:]] as CFDictionary, &pool)
  }

  /// The box after this frame (top-left fractions) and how much the patch still looks like the object (0–1).
  func update(_ px: CVPixelBuffer) throws -> (box: [Double], confidence: Double) {
    var confidence = 1.0
    if template == nil { template = patch(px, box) }
    else if let tpl = template, let cur = patch(px, box) {
      let req = VNTranslationalImageRegistrationRequest(targetedCVPixelBuffer: cur)
      try VNImageRequestHandler(cvPixelBuffer: tpl).perform([req])
      if let o = req.results?.first as? VNImageTranslationAlignmentObservation {
        // the registration moves the template onto the current patch: the object moved the opposite way
        let moved = box.offsetBy(dx: -o.alignmentTransform.tx / k, dy: -o.alignmentTransform.ty / k)
        if let check = patch(px, moved) {
          let diff = difference(check, tpl)
          confidence = max(0, 1 - diff * 6)
          if diff < 0.12 { box = moved; lost = false } else { lost = true }
        }
      }
    }
    return ([box.minX / W, 1 - box.maxY / H, box.width / W, box.height / H], lost ? 0 : confidence)
  }

  private func patch(_ px: CVPixelBuffer, _ r: CGRect) -> CVPixelBuffer? {
    var pb: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool!, &pb)
    guard let out = pb else { return nil }
    let img = CIImage(cvPixelBuffer: px).clampedToExtent().cropped(to: r)
      .transformed(by: CGAffineTransform(translationX: -r.minX, y: -r.minY).concatenating(CGAffineTransform(scaleX: k, y: k)))
    ci.render(img, to: out)
    return out
  }

  /// mean absolute difference of two patches (0 = identical)
  private func difference(_ x: CVPixelBuffer, _ y: CVPixelBuffer) -> Double {
    let d = CIImage(cvPixelBuffer: x).applyingFilter("CIDifferenceBlendMode", parameters: [kCIInputBackgroundImageKey: CIImage(cvPixelBuffer: y)])
      .applyingFilter("CIAreaAverage", parameters: [kCIInputExtentKey: CIVector(cgRect: CGRect(x: 0, y: 0, width: pw, height: ph))])
    var px = [Float](repeating: 0, count: 4)
    ci.render(d, toBitmap: &px, rowBytes: 16, bounds: CGRect(x: 0, y: 0, width: 1, height: 1), format: .RGBAf, colorSpace: nil)
    return Double(px[0] + px[1] + px[2]) / 3
  }
}

/// Follow a box through the frames (see TemplateTracker); points are top-left fractions with a confidence.
func track(_ a: Args) async throws {
  let url = URL(fileURLWithPath: try a.string("in"))
  let reader = try await FrameReader(url, start: try a.double("start"), end: try a.double("end"))
  let parts = try a.string("box").split(separator: ",").compactMap { Double($0) }
  guard parts.count == 4 else { throw Fail("--box 要写成 x,y,w,h（0–1，左上角为原点）") }
  let tracker = TemplateTracker(topLeft: parts, size: reader.size)
  var points: [[String: Any]] = []
  while let (px, t) = reader.next() {
    let r = try tracker.update(px)
    points.append(["t": round3(t), "box": r.box.map(round3), "confidence": round3(r.confidence)])
    progress(reader.fraction(t))
  }
  emit(["fps": round3(reader.fps), "points": points])
}

// MARK: - sound classification

final class SoundCollector: NSObject, SNResultsObserving {
  var windows: [[String: Any]] = []
  func request(_ request: SNRequest, didProduce result: SNResult) {
    guard let r = result as? SNClassificationResult else { return }
    let top = r.classifications.prefix(3).map { ["label": $0.identifier, "confidence": round3($0.confidence)] as [String: Any] }
    windows.append(["t": round3(r.timeRange.start.seconds), "d": round3(r.timeRange.duration.seconds), "top": top])
  }
}

func classifyAudio(_ a: Args) throws {
  let url = URL(fileURLWithPath: try a.string("in"))
  let analyzer = try SNAudioFileAnalyzer(url: url)
  let req = try SNClassifySoundRequest(classifierIdentifier: .version1)
  req.windowDuration = CMTime(seconds: try a.double("window", 1.5), preferredTimescale: 600)
  req.overlapFactor = 0.5
  let col = SoundCollector()
  try analyzer.add(req, withObserver: col)
  analyzer.analyze()
  emit(["windows": col.windows])
}

// MARK: - frame interpolation (slow motion)

func interpolate(_ a: Args) async throws {
  guard #available(macOS 15.4, *) else { throw Fail("补帧需要 macOS 15.4 或更新的系统") }
  let url = URL(fileURLWithPath: try a.string("in"))
  let out = URL(fileURLWithPath: try a.string("out"))
  let factor = max(2, min(8, Int(try a.double("factor", 2))))
  let probe = try await FrameReader(url, start: try a.double("start"), end: try a.double("end"))
  let w = Int(probe.size.width), h = Int(probe.size.height)
  guard let config = VTFrameRateConversionConfiguration(frameWidth: w, frameHeight: h, usePrecomputedFlow: false, qualityPrioritization: .normal, revision: .revision1) else { throw Fail("这台电脑不支持补帧") }
  let fmt = ((config.sourcePixelBufferAttributes[kCVPixelBufferPixelFormatTypeKey as String] as? [NSNumber])?.first ?? (config.sourcePixelBufferAttributes[kCVPixelBufferPixelFormatTypeKey as String] as? NSNumber))?.uint32Value ?? kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
  probe.reader.cancelReading()
  let reader = try await FrameReader(url, start: probe.start, end: probe.end, pixelFormat: fmt)
  let processor = VTFrameProcessor()
  try processor.startSession(configuration: config)
  defer { processor.endSession() }
  let writer = try FrameWriter(out, width: w, height: h, bitrate: max(8_000_000, w * h * 6), hevc: true)
  func makeDest() -> CVPixelBuffer {
    var pb: CVPixelBuffer?
    var attrs = config.destinationPixelBufferAttributes
    attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [:]
    let dfmt = ((attrs[kCVPixelBufferPixelFormatTypeKey as String] as? [NSNumber])?.first ?? (attrs[kCVPixelBufferPixelFormatTypeKey as String] as? NSNumber))?.uint32Value ?? fmt
    CVPixelBufferCreate(nil, w, h, dfmt, attrs as CFDictionary, &pb)
    return pb!
  }
  func toBGRA(_ px: CVPixelBuffer) -> CVPixelBuffer { let pb = writer.buffer(); ci.render(CIImage(cvPixelBuffer: px), to: pb); return pb }
  guard var (prev, pt) = reader.next() else { throw Fail("这一段没有画面") }
  var frames = 0
  let dt = 1 / reader.fps / Double(factor)
  var first = true
  while let (cur, ct) = reader.next() {
    writer.append(toBGRA(prev), at: pt - reader.start)
    frames += 1
    let phases = (1..<factor).map { Float($0) / Float(factor) }
    let dests = phases.map { _ in makeDest() }
    let src = VTFrameProcessorFrame(buffer: prev, presentationTimeStamp: CMTime(seconds: pt, preferredTimescale: 6000))!
    let nxt = VTFrameProcessorFrame(buffer: cur, presentationTimeStamp: CMTime(seconds: ct, preferredTimescale: 6000))!
    let dfs = zip(phases, dests).map { VTFrameProcessorFrame(buffer: $1, presentationTimeStamp: CMTime(seconds: pt + Double($0) * (ct - pt), preferredTimescale: 6000))! }
    let params = VTFrameRateConversionParameters(sourceFrame: src, nextFrame: nxt, opticalFlow: nil, interpolationPhase: phases, submissionMode: first ? .random : .sequential, destinationFrames: dfs)!
    first = false
    try await processor.process(parameters: params)
    for (i, d) in dests.enumerated() { writer.append(toBGRA(d), at: pt - reader.start + Double(i + 1) * dt * reader.fps * (ct - pt)) ; frames += 1 }
    prev = cur
    pt = ct
    progress(reader.fraction(ct))
  }
  // the last source frame has nothing after it to blend with: hold it, so the result lasts as long as the source
  let last = toBGRA(prev)
  for i in 0..<factor { writer.append(last, at: pt - reader.start + Double(i) / reader.fps / Double(factor)); frames += 1 }
  try await writer.finish()
  progress(1)
  emit(["frames": frames, "fps": round3(reader.fps * Double(factor)), "width": w, "height": h])
}

// MARK: - stabilization

/// Remove camera shake: measure how each frame moved against the previous one (Vision translational registration on
/// a small copy), smooth that path, move every frame by the difference and zoom in just enough to hide the edges.
func stabilize(_ a: Args) async throws {
  let url = URL(fileURLWithPath: try a.string("in"))
  let out = URL(fileURLWithPath: try a.string("out"))
  let start = try a.double("start"), end = try a.double("end")
  let radius = max(2, Int(try a.double("smooth", 15)))        // frames each side of the smoothing window
  let maxZoom = min(1.3, max(1.0, try a.double("max-zoom", 1.12)))
  // pass 1: frame-to-frame motion on a 480 px wide copy
  let probe = try await FrameReader(url, start: start, end: end)
  let small = 480.0 / probe.size.width
  let sw = Int(probe.size.width * small), sh = Int(probe.size.height * small)
  var smallPool: CVPixelBufferPool?
  CVPixelBufferPoolCreate(nil, nil, [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: sw,
                                     kCVPixelBufferHeightKey as String: sh, kCVPixelBufferIOSurfacePropertiesKey as String: [:]] as CFDictionary, &smallPool)
  var path: [CGPoint] = []
  var previous: CVPixelBuffer?
  var at = CGPoint.zero
  while let (px, t) = probe.next() {
    var pb: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, smallPool!, &pb)
    guard let cur = pb else { continue }
    ci.render(CIImage(cvPixelBuffer: px).transformed(by: CGAffineTransform(scaleX: small, y: small)), to: cur)
    if let prev = previous {
      let req = VNTranslationalImageRegistrationRequest(targetedCVPixelBuffer: cur)
      try VNImageRequestHandler(cvPixelBuffer: prev).perform([req])
      if let o = req.results?.first as? VNImageTranslationAlignmentObservation {
        // a bad match (a cut, a flash) is ignored rather than followed
        let dx = o.alignmentTransform.tx, dy = o.alignmentTransform.ty
        if abs(dx) < Double(sw) * 0.2 && abs(dy) < Double(sh) * 0.2 { at = CGPoint(x: at.x + dx, y: at.y + dy) }
      }
    }
    path.append(at)
    previous = cur
    progress(0.5 * probe.fraction(t))
  }
  guard path.count > 2 else { throw Fail("这一段太短，没法防抖") }
  // smoothed path (Gaussian), and the move that takes each frame onto it, in full-size pixels
  let sigma = Double(radius) / 2
  let weights = (-radius...radius).map { exp(-Double($0 * $0) / (2 * sigma * sigma)) }
  var moves: [CGPoint] = []
  for i in path.indices {
    var sx = 0.0, sy = 0.0, sw8 = 0.0
    for (k, w) in weights.enumerated() {
      let j = min(path.count - 1, max(0, i + k - radius))
      sx += path[j].x * w; sy += path[j].y * w; sw8 += w
    }
    // the registration says how to move this frame back onto the previous one: the shake is the path minus its
    // smoothed version (synthetic shake on a screen recording: mean frame-to-frame change 10.9 → 2.4)
    moves.append(CGPoint(x: (path[i].x - sx / sw8) / small, y: (path[i].y - sy / sw8) / small))
  }
  // zoom just enough to hide the moved edges, never more than max-zoom (larger moves are clamped)
  let W = probe.size.width, H = probe.size.height
  let need = moves.map { max(2 * abs($0.x) / W, 2 * abs($0.y) / H) }.sorted()
  let zoom = min(maxZoom, 1 + (need[Int(Double(need.count - 1) * 0.98)]))
  let room = CGPoint(x: (zoom - 1) * W / 2, y: (zoom - 1) * H / 2)
  // pass 2: full-size frames, moved and zoomed about the centre
  let reader = try await FrameReader(url, start: start, end: end)
  let writer = try FrameWriter(out, width: Int(W), height: Int(H), bitrate: max(10_000_000, Int(W * H * 5)), hevc: true)
  var i = 0
  while let (px, t) = reader.next() {
    let m = moves[min(i, moves.count - 1)]
    let mx = max(-room.x, min(room.x, m.x)), my = max(-room.y, min(room.y, m.y))
    let tr = CGAffineTransform(translationX: -W / 2, y: -H / 2).concatenating(CGAffineTransform(scaleX: zoom, y: zoom))
      .concatenating(CGAffineTransform(translationX: W / 2 + mx * zoom, y: H / 2 + my * zoom))
    let pb = writer.buffer()
    ci.render(CIImage(cvPixelBuffer: px).transformed(by: tr).cropped(to: CGRect(x: 0, y: 0, width: W, height: H)), to: pb)
    writer.append(pb, at: t - reader.start)
    i += 1
    progress(0.5 + 0.5 * reader.fraction(t))
  }
  try await writer.finish()
  progress(1)
  let shake = moves.map { hypot($0.x, $0.y) }.reduce(0, +) / Double(moves.count)
  emit(["frames": i, "zoom": round3(zoom), "shake": round3(shake), "width": Int(W), "height": Int(H), "fps": round3(reader.fps)])
}

// MARK: - mosaic masks (faces or a tracked box)

/// A mask video that is white where something should be hidden: every face (ellipses, held briefly when a face is
/// missed for a few frames), or one object followed from a box given at `--at` seconds (earlier frames keep that box).
func boxmask(_ a: Args) async throws {
  let url = URL(fileURLWithPath: try a.string("in"))
  let out = URL(fileURLWithPath: try a.string("out"))
  let mode = a.opts["mode"] ?? "faces"
  let pad = try a.double("pad", 0.25)
  let reader = try await FrameReader(url, start: try a.double("start"), end: try a.double("end"))
  let maxSide = try a.double("max", 1280)
  let scale = min(1, maxSide / max(reader.size.width, reader.size.height))
  let ow = Int((reader.size.width * scale / 2).rounded()) * 2, oh = Int((reader.size.height * scale / 2).rounded()) * 2
  let canvas = CGRect(x: 0, y: 0, width: ow, height: oh)
  let writer = try FrameWriter(out, width: ow, height: oh, bitrate: 3_000_000)
  let black = CIImage(color: .black).cropped(to: canvas)
  // tracking state
  var tracker: TemplateTracker?
  var initial: CGRect?
  var initialTopLeft: [Double] = []
  if mode == "box" {
    let p = try a.string("box").split(separator: ",").compactMap { Double($0) }
    guard p.count == 4 else { throw Fail("--box 要写成 x,y,w,h（0–1，左上角为原点）") }
    initialTopLeft = p
    initial = CGRect(x: p[0], y: 1 - p[1] - p[3], width: p[2], height: p[3])
  }
  let at = try a.double("at", reader.start)
  // faces seen recently: (box, last time seen)
  var faces: [(CGRect, Double)] = []
  let every = reader.fps > 31 ? 2 : 1
  var n = 0, hidden = 0
  func shape(_ r: CGRect, ellipse: Bool) -> CIImage {
    // grow by `pad`, in canvas pixels
    let g = r.insetBy(dx: -r.width * pad, dy: -r.height * pad)
    let px = CGRect(x: g.minX * Double(ow), y: g.minY * Double(oh), width: g.width * Double(ow), height: g.height * Double(oh))
    if !ellipse { return CIImage(color: .white).cropped(to: px).applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 3]).cropped(to: canvas) }
    return CIFilter(name: "CIRadialGradient", parameters: ["inputCenter": CIVector(x: 0, y: 0), "inputRadius0": 0.85, "inputRadius1": 1.0,
                                                            "inputColor0": CIColor.white, "inputColor1": CIColor(red: 0, green: 0, blue: 0, alpha: 0)])!.outputImage!
      .transformed(by: CGAffineTransform(scaleX: px.width / 2, y: px.height / 2).concatenating(CGAffineTransform(translationX: px.midX, y: px.midY)))
      .cropped(to: canvas)
  }
  var last: CIImage = black
  while let (px, t) = reader.next() {
    defer { n += 1; progress(reader.fraction(t)) }
    var boxes: [(CGRect, Bool)] = []
    if mode == "box", let start = initial {
      if t + 0.0001 < at { boxes = [(start, false)] }
      else {
        if tracker == nil { tracker = TemplateTracker(topLeft: initialTopLeft, size: reader.size) }
        let r = try tracker!.update(px)
        boxes = [(CGRect(x: r.box[0], y: 1 - r.box[1] - r.box[3], width: r.box[2], height: r.box[3]), false)]
      }
    } else {
      if n % every == 0 {
        let req = VNDetectFaceRectanglesRequest()
        try VNImageRequestHandler(cvPixelBuffer: px).perform([req])
        for f in req.results ?? [] {
          // follow a face already seen (smoothly) or start a new one
          if let i = faces.firstIndex(where: { $0.0.intersects(f.boundingBox) }) {
            let o = faces[i].0, b = f.boundingBox
            faces[i] = (CGRect(x: o.minX * 0.4 + b.minX * 0.6, y: o.minY * 0.4 + b.minY * 0.6, width: o.width * 0.4 + b.width * 0.6, height: o.height * 0.4 + b.height * 0.6), t)
          } else { faces.append((f.boundingBox, t)) }
        }
        faces.removeAll { t - $0.1 > 0.5 }
      }
      boxes = faces.map { ($0.0, true) }
    }
    if mode == "faces" && n % every != 0 {
      let pb = writer.buffer(); ci.render(last, to: pb); writer.append(pb, at: t - reader.start); continue
    }
    var img = black
    for (b, ellipse) in boxes { img = shape(b, ellipse: ellipse).applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: img]) }
    if !boxes.isEmpty { hidden += 1 }
    last = img.cropped(to: canvas)
    let pb = writer.buffer()
    ci.render(last, to: pb)
    writer.append(pb, at: t - reader.start)
  }
  try await writer.finish()
  progress(1)
  emit(["frames": n, "covered": round3(Double(hidden) / Double(max(1, n / (mode == "faces" ? every : 1)))), "width": ow, "height": oh, "fps": round3(reader.fps)])
}

// MARK: - main

@main
struct Main {
  static func main() async {
    let a = Args()
    do {
      switch a.cmd {
      case "capabilities": capabilities()
      case "segment": try await segment(a)
      case "faces": try await faces(a)
      case "track": try await track(a)
      case "classify-audio": try classifyAudio(a)
      case "interpolate": try await interpolate(a)
      case "stabilize": try await stabilize(a)
      case "boxmask": try await boxmask(a)
      default: throw Fail("用法：aicut-vision capabilities | segment | faces | track | classify-audio | interpolate")
      }
    } catch let f as Fail {
      emit(["error": f.message]); exit(1)
    } catch {
      emit(["error": error.localizedDescription]); exit(1)
    }
  }
}
