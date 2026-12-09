import AVFoundation
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// Screen frames from ScreenCaptureKit into the screen track. Only complete frames are written (idle frames that
/// repeat the last one are skipped by the system; the writer's timestamps keep the timing right). Every frame's status
/// is counted from the first complete one on, so a gap in the file can be told apart: idle (nothing on screen changed)
/// or missing (no frame came at all).
final class ScreenOutput: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  let track: TrackWriter
  let onFirst: (Double) -> Void
  let onStop: (String) -> Void
  private var first = true
  private let lock = NSLock()
  private var counts: [String: Int] = [:]
  /// frames by ScreenCaptureKit status (complete, idle, blank, suspended, started, stopped) since the first complete one
  var statusCounts: [String: Int] { lock.withLock { counts } }
  init(track: TrackWriter, onFirst: @escaping (Double) -> Void, onStop: @escaping (String) -> Void) {
    self.track = track; self.onFirst = onFirst; self.onStop = onStop
  }
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, sample.isValid,
          let infos = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
          let raw = infos.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw) else { return }
    if !first || status == .complete { count(status) }
    guard status == .complete else { return }
    if first { first = false; onFirst(CMSampleBufferGetPresentationTimeStamp(sample).seconds) }
    track.append(sample)
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) { onStop(error.localizedDescription) }
  private func count(_ s: SCFrameStatus) {
    let name: String
    switch s {
    case .complete: name = "complete"
    case .idle: name = "idle"
    case .blank: name = "blank"
    case .suspended: name = "suspended"
    case .started: name = "started"
    case .stopped: name = "stopped"
    @unknown default: name = "other"
    }
    lock.withLock { counts[name, default: 0] += 1 }
  }
}

/// Camera and microphone through one capture session, so both are on the same clock as the screen.
final class DeviceOutput: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
  var camera: TrackWriter?
  var mic: TrackWriter?
  private(set) var level: Float = -160
  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
    if output is AVCaptureVideoDataOutput { camera?.append(sample); return }
    if let ch = connection.audioChannels.first { level = ch.averagePowerLevel }
    mic?.append(sample)
  }
}

enum Recorder {
  static func run(_ a: Args) async throws {
    let dir = URL(fileURLWithPath: try a.string("out"))
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    // a recording starts only for a source named on purpose: never the whole screen by default
    guard a.opts["display"] != nil || a.opts["window"] != nil else { throw Fail("要写明录哪块屏（--display）或哪个窗口（--window）") }
    guard CGPreflightScreenCaptureAccess() else { throw Fail("还没开「录屏」权限") }
    let fps = a.int("fps", 60) >= 60 ? 60 : 30
    // every recording has an end: --max-seconds (wall clock from the start), 4 hours when not given
    let limit = max(1, min(a.int("max-seconds", 4 * 3600), 24 * 3600))
    let excluded = Set((a.opts["exclude"] ?? "").split(separator: ",").map(String.init))
    let pauses = PauseClock()
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)

    let filter: SCContentFilter
    var region: CGRect
    var watchWindow: CGWindowID?
    if let wid = a.opts["window"].flatMap(UInt32.init) {
      guard let w = content.windows.first(where: { $0.windowID == wid }) else { throw Fail("找不到要录的窗口（可能已经关了）") }
      filter = SCContentFilter(desktopIndependentWindow: w)
      region = w.frame
      watchWindow = wid
    } else {
      guard let did = a.opts["display"].flatMap(UInt32.init) else { throw Fail("--display 要给显示器的编号") }
      guard let d = content.displays.first(where: { $0.displayID == did }) else { throw Fail("找不到要录的显示器") }
      let hide = content.applications.filter { excluded.contains($0.bundleIdentifier) }
      filter = SCContentFilter(display: d, excludingApplications: hide, exceptingWindows: [])
      region = CGDisplayBounds(did)
    }
    let scale = Double(filter.pointPixelScale)
    let width = Int((filter.contentRect.width * scale).rounded()) / 2 * 2
    let height = Int((filter.contentRect.height * scale).rounded()) / 2 * 2
    let config = SCStreamConfiguration()
    config.width = width
    config.height = height
    config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    config.showsCursor = false
    config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    config.queueDepth = 8
    config.capturesAudio = false

    let screen = try TrackWriter(name: "screen", url: dir.appendingPathComponent("screen.mov"), type: .mov,
                                 settings: videoSettings(width: width, height: height, fps: fps), pauses: pauses, frameStep: 1 / Double(fps))
    let events = a.opts["events"] == "0" ? nil : try EventLog(dir: dir, pauses: pauses)
    var origin: Double?
    let stopped = AsyncStream<String>.makeStream()
    let screenOut = ScreenOutput(track: screen, onFirst: { t in
      origin = t
      events?.setOrigin(t)
      emit(["event": "started", "width": width, "height": height, "fps": fps])
    }, onStop: { stopped.continuation.yield("录制源断开了：\($0)") })
    let stream = SCStream(filter: filter, configuration: config, delegate: screenOut)
    let screenQueue = DispatchQueue(label: "screen")
    try stream.addStreamOutput(screenOut, type: .screen, sampleHandlerQueue: screenQueue)

    let (session, devicesOut) = try devices(a, dir: dir, pauses: pauses)
    try await stream.startCapture()
    session?.startRunning()
    events?.start(watchWindow: watchWindow)

    let levels = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "levels"))
    levels.schedule(deadline: .now() + .milliseconds(200), repeating: .milliseconds(100))
    levels.setEventHandler { if devicesOut.mic != nil { emit(["event": "level", "mic": Double(max(0, min(1, (devicesOut.level + 50) / 50)))]) } }
    levels.resume()

    // the app quitting (SIGTERM, SIGINT) finishes the files like a stop
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let signals = [SIGTERM, SIGINT].map { sig -> DispatchSourceSignal in
      let src = DispatchSource.makeSignalSource(signal: sig, queue: DispatchQueue(label: "signals"))
      src.setEventHandler { stopped.continuation.yield("应用退出了，已经录的都存好了") }
      src.resume()
      return src
    }
    let reason = await commands(stopped.stream, limit: limit)
    signals.forEach { $0.cancel() }
    levels.cancel()
    try? await stream.stopCapture()
    session?.stopRunning()
    events?.stop()
    var tracks: [[String: Any]] = [await screen.finish()]
    if let c = devicesOut.camera { tracks.append(await c.finish()) }
    if let m = devicesOut.mic { tracks.append(await m.finish()) }

    let meta: [String: Any] = [
      "version": 1, "fps": fps, "width": width, "height": height, "scale": scale,
      "region": ["x": region.minX, "y": region.minY, "w": region.width, "h": region.height],
      "source": watchWindow != nil ? "window" : "display", "originHost": origin ?? 0,
      "clicks": events?.clicks ?? false, "tracks": tracks, "ended": reason,
      "screenFrames": screenOut.statusCounts,
    ]
    let data = try JSONSerialization.data(withJSONObject: meta, options: [.sortedKeys, .prettyPrinted])
    try data.write(to: dir.appendingPathComponent("meta.json"), options: .atomic)
    emit(["event": "stopped", "reason": reason, "meta": meta])
  }

  /// Reads commands from stdin until stop / cancel, the end of stdin (the app went away), the source stopping or the
  /// time limit (seconds) running out.
  private static func commands(_ stopped: AsyncStream<String>, limit: Int) async -> String {
    // the first reason wins; the others are left waiting (reading stdin does not stop when its task is cancelled,
    // so a task group would wait for it forever) and end with the process
    await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
      let first = FirstReason(cont)
      Task.detached {
        do {
          for try await line in FileHandle.standardInput.bytes.lines {
            guard let data = line.data(using: .utf8), let cmd = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["cmd"] as? String else { continue }
            switch cmd {
            case "stop": first.finish("stop"); return
            case "cancel": first.finish("cancel"); return
            case "pause": Pauses.shared?.pause(at: hostNow()); emit(["event": "paused"])
            case "resume": Pauses.shared?.resume(at: hostNow()); emit(["event": "resumed"])
            default: emit(["event": "error", "message": "不认识的命令：\(cmd)", "fatal": false])
            }
          }
        } catch {}
        first.finish("stdin-closed")
      }
      Task.detached {
        for await why in stopped {
          emit(["event": "error", "message": why, "fatal": false])
          first.finish(why.hasPrefix("应用退出") ? "terminated" : "source-lost")
          return
        }
        first.finish("source-lost")
      }
      Task.detached {
        try? await Task.sleep(nanoseconds: UInt64(limit) * 1_000_000_000)
        if first.finish("limit") { emit(["event": "error", "message": "录到时长上限（\(limit) 秒），已经停下存好", "fatal": false]) }
      }
    }
  }

  /// The capture session for the chosen camera and microphone, if any. A device that cannot be opened is reported and
  /// left out; the screen still records.
  private static func devices(_ a: Args, dir: URL, pauses: PauseClock) throws -> (AVCaptureSession?, DeviceOutput) {
    let out = DeviceOutput()
    Pauses.shared = pauses
    let camId = a.opts["camera"], micId = a.opts["mic"]
    guard camId != nil || micId != nil else { return (nil, out) }
    let session = AVCaptureSession()
    session.beginConfiguration()
    let queue = DispatchQueue(label: "devices")
    if let id = camId, let cam = AVCaptureDevice(uniqueID: id) {
      do {
        let input = try AVCaptureDeviceInput(device: cam)
        if session.canAddInput(input) { session.addInput(input) }
        let video = AVCaptureVideoDataOutput()
        video.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        video.setSampleBufferDelegate(out, queue: queue)
        if session.canAddOutput(video) { session.addOutput(video) }
        let dims = CMVideoFormatDescriptionGetDimensions(cam.activeFormat.formatDescription)
        out.camera = try TrackWriter(name: "camera", url: dir.appendingPathComponent("camera.mov"), type: .mov,
                                     settings: videoSettings(width: Int(dims.width), height: Int(dims.height), fps: 30), pauses: pauses, frameStep: 1.0 / 30)
      } catch { emit(["event": "error", "message": "摄像头打不开：\(error.localizedDescription)", "fatal": false]) }
    }
    if let id = micId, let mic = AVCaptureDevice(uniqueID: id) {
      do {
        let input = try AVCaptureDeviceInput(device: mic)
        if session.canAddInput(input) { session.addInput(input) }
        let audio = AVCaptureAudioDataOutput()
        audio.setSampleBufferDelegate(out, queue: queue)
        if session.canAddOutput(audio) { session.addOutput(audio) }
        out.mic = try TrackWriter(name: "mic", url: dir.appendingPathComponent("mic.m4a"), type: .m4a, settings: audioSettings, pauses: pauses)
      } catch { emit(["event": "error", "message": "麦克风打不开：\(error.localizedDescription)", "fatal": false]) }
    }
    session.commitConfiguration()
    return (session, out)
  }
}

/// The one pause clock of this recording, for the stdin commands
enum Pauses { nonisolated(unsafe) static var shared: PauseClock? }

/// Resumes a continuation once, with whichever reason comes first.
private final class FirstReason: @unchecked Sendable {
  private let lock = NSLock()
  private var cont: CheckedContinuation<String, Never>?
  init(_ cont: CheckedContinuation<String, Never>) { self.cont = cont }
  /// true when this was the first
  @discardableResult func finish(_ reason: String) -> Bool {
    let c: CheckedContinuation<String, Never>? = lock.withLock { defer { cont = nil }; return cont }
    c?.resume(returning: reason)
    return c != nil
  }
}
