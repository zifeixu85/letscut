import AVFoundation
import CoreMedia
import Foundation

/// The host clock every track and event is stamped with (seconds).
func hostNow() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

/// Paused time, taken out of every track and every event so the files stay continuous and in step.
final class PauseClock: @unchecked Sendable {
  private let lock = NSLock()
  private var pausedAt: Double?
  private var total = 0.0
  var isPaused: Bool { lock.lock(); defer { lock.unlock() }; return pausedAt != nil }
  func pause(at t: Double) { lock.lock(); if pausedAt == nil { pausedAt = t }; lock.unlock() }
  func resume(at t: Double) { lock.lock(); if let p = pausedAt { total += t - p; pausedAt = nil }; lock.unlock() }
  /// a host time with the pauses before it taken out; nil while paused
  func shift(_ t: Double) -> Double? {
    lock.lock(); defer { lock.unlock() }
    return pausedAt == nil ? t - total : nil
  }
}

/// One output file with one input (screen, camera or microphone), written in two-second movie fragments.
final class TrackWriter: @unchecked Sendable {
  let name: String
  let url: URL
  private let writer: AVAssetWriter
  private let input: AVAssetWriterInput
  private let pauses: PauseClock
  private let lock = NSLock()
  private var started = false
  private(set) var firstHost: Double?
  private(set) var lastHost: Double?
  private(set) var frames = 0
  private(set) var gaps = 0
  private var lastShifted: Double?
  private let frameStep: Double?

  init(name: String, url: URL, type: AVFileType, settings: [String: Any], pauses: PauseClock, frameStep: Double? = nil) throws {
    self.name = name
    self.url = url
    self.pauses = pauses
    self.frameStep = frameStep
    try? FileManager.default.removeItem(at: url)
    writer = try AVAssetWriter(outputURL: url, fileType: type)
    writer.movieFragmentInterval = CMTime(seconds: 2, preferredTimescale: 600)
    input = AVAssetWriterInput(mediaType: settings[AVFormatIDKey] != nil ? .audio : .video, outputSettings: settings)
    input.expectsMediaDataInRealTime = true
    guard writer.canAdd(input) else { throw Fail("写不了 \(name) 这一条") }
    writer.add(input)
  }

  /// Appends a sample with paused time taken out. Frames arriving while paused, or faster than the writer takes them,
  /// are dropped (counted as gaps for video).
  func append(_ sample: CMSampleBuffer) {
    let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds
    guard let shifted = pauses.shift(pts) else { return }
    lock.lock(); defer { lock.unlock() }
    if !started {
      guard writer.startWriting() else { return }
      writer.startSession(atSourceTime: CMTime(seconds: shifted, preferredTimescale: 600_000))
      started = true
      firstHost = pts
    }
    guard input.isReadyForMoreMediaData, let moved = retimed(sample, to: shifted) else { gaps += frameStep == nil ? 0 : 1; return }
    if let step = frameStep, let last = lastShifted, shifted - last > step * 1.5 { gaps += Int(((shifted - last) / step).rounded()) - 1 }
    if input.append(moved) { frames += 1; lastShifted = shifted; lastHost = pts }
  }

  private func retimed(_ sample: CMSampleBuffer, to seconds: Double) -> CMSampleBuffer? {
    var timing = CMSampleTimingInfo(duration: CMSampleBufferGetDuration(sample), presentationTimeStamp: CMTime(seconds: seconds, preferredTimescale: 600_000), decodeTimeStamp: .invalid)
    var out: CMSampleBuffer?
    CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: sample, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &out)
    return out
  }

  func finish() async -> [String: Any] {
    let wasStarted = lock.withLock { started }
    if wasStarted {
      input.markAsFinished()
      await writer.finishWriting()
    } else {
      writer.cancelWriting()
      try? FileManager.default.removeItem(at: url)
    }
    var out: [String: Any] = ["file": url.lastPathComponent, "frames": frames, "written": wasStarted && writer.status == .completed]
    if let f = firstHost { out["startHost"] = f }
    if let l = lastHost { out["endHost"] = l }
    if frameStep != nil { out["gaps"] = gaps }
    if writer.status == .failed { out["error"] = writer.error?.localizedDescription ?? "写入失败" }
    return out
  }
}

/// H.264 at a bitrate that keeps screen text sharp; the hardware encoder does the work.
func videoSettings(width: Int, height: Int, fps: Int) -> [String: Any] {
  let bits = max(4_000_000, min(80_000_000, Int(Double(width * height * fps) * 0.09)))
  return [
    AVVideoCodecKey: AVVideoCodecType.h264,
    AVVideoWidthKey: width,
    AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [
      AVVideoAverageBitRateKey: bits,
      AVVideoExpectedSourceFrameRateKey: fps,
      AVVideoMaxKeyFrameIntervalDurationKey: 2,
      AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
    ],
  ]
}

let audioSettings: [String: Any] = [
  AVFormatIDKey: kAudioFormatMPEG4AAC,
  AVSampleRateKey: 48_000,
  AVNumberOfChannelsKey: 1,
  AVEncoderBitRateKey: 128_000,
]
