import AppKit
import CoreGraphics
import CryptoKit
import Foundation

enum NSScreenNames {
  static func name(for id: CGDirectDisplayID) -> String? {
    NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id }?.localizedName
  }
}

/// The event track: cursor positions (about 60 a second, only when they change), cursor shapes, clicks and scrolls.
/// Positions are global screen points with the origin at the top left of the main display (the CoreGraphics space);
/// meta.json gives the recorded area in the same space. One JSON object per line in events.jsonl:
///   {"t": seconds from the start, "k": "move", "x", "y", "c": cursor id}
///   {"t", "k": "down" | "up", "b": "left" | "right" | "other", "x", "y"}
///   {"t", "k": "scroll", "x", "y", "dx", "dy"}
///   {"t", "k": "frame", "x", "y", "w", "h"}           the recorded window moved or changed size
final class EventLog: @unchecked Sendable {
  private let handle: FileHandle
  private let pauses: PauseClock
  private let cursorDir: URL
  private let lock = NSLock()
  private var origin: Double?
  private var lastPoint = CGPoint(x: -1, y: -1)
  private var cursorId = ""
  private var knownCursors = Set<String>()
  private var timer: DispatchSourceTimer?
  private var tap: CFMachPort?
  private var tapThread: Thread?
  private(set) var clicks = false

  init(dir: URL, pauses: PauseClock) throws {
    let url = dir.appendingPathComponent("events.jsonl")
    FileManager.default.createFile(atPath: url.path, contents: nil)
    handle = try FileHandle(forWritingTo: url)
    cursorDir = dir.appendingPathComponent("cursors")
    try FileManager.default.createDirectory(at: cursorDir, withIntermediateDirectories: true)
    self.pauses = pauses
  }

  /// t = 0 is the first screen frame; events before it are kept with negative t (dropped later if not needed)
  func setOrigin(_ host: Double) { lock.lock(); if origin == nil { origin = pauses.shift(host) }; lock.unlock() }

  func write(_ host: Double, _ fields: [String: Any]) {
    guard let shifted = pauses.shift(host) else { return }
    lock.lock(); defer { lock.unlock() }
    guard let o = origin else { return }
    var line = fields
    line["t"] = ((shifted - o) * 1000).rounded() / 1000
    guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]) else { return }
    handle.write(data)
    handle.write(Data([0x0a]))
  }

  func start(watchWindow: CGWindowID?) {
    let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "events"))
    var tick = 0
    t.schedule(deadline: .now(), repeating: .milliseconds(16))
    t.setEventHandler { [weak self] in
      guard let self else { return }
      tick += 1
      let p = CGEvent(source: nil)?.location ?? .zero
      if tick % 6 == 0 { DispatchQueue.main.async { self.sampleCursor() } }
      if p != self.lastPoint {
        self.lastPoint = p
        self.write(hostNow(), ["k": "move", "x": round1(p.x), "y": round1(p.y), "c": self.cursorId])
      }
      if let w = watchWindow, tick % 10 == 0, let f = windowFrame(w) { self.write(hostNow(), ["k": "frame", "x": f.minX, "y": f.minY, "w": f.width, "h": f.height]) }
    }
    t.resume()
    timer = t
    clicks = startTap()
  }

  /// The current cursor shape: saved once per shape as cursors/<id>.png with its hot spot in cursors.json lines
  private func sampleCursor() {
    guard let cursor = NSCursor.currentSystem, let tiff = cursor.image.tiffRepresentation else { return }
    let id = SHA256.hash(data: tiff).prefix(6).map { String(format: "%02x", $0) }.joined()
    cursorId = id
    guard !knownCursors.contains(id) else { return }
    knownCursors.insert(id)
    if let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
      try? png.write(to: cursorDir.appendingPathComponent("\(id).png"))
    }
    let info: [String: Any] = ["id": id, "hotX": cursor.hotSpot.x, "hotY": cursor.hotSpot.y, "w": cursor.image.size.width, "h": cursor.image.size.height]
    if let data = try? JSONSerialization.data(withJSONObject: info, options: [.sortedKeys]) {
      let url = cursorDir.appendingPathComponent("cursors.jsonl")
      if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(data); h.write(Data([0x0a])); try? h.close() }
      else { try? (data + Data([0x0a])).write(to: url) }
    }
  }

  /// Clicks and scrolls through a listen-only event tap (the 输入监控 permission). Without it the tap is not made
  /// and only cursor positions are recorded.
  private func startTap() -> Bool {
    let mask = [CGEventType.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .scrollWheel]
      .reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    let me = Unmanaged.passUnretained(self).toOpaque()
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, ctx in
      if let ctx { Unmanaged<EventLog>.fromOpaque(ctx).takeUnretainedValue().tapped(type, event) }
      return Unmanaged.passUnretained(event)
    }, userInfo: me) else { return false }
    self.tap = tap
    let thread = Thread {
      let src = CFMachPortCreateRunLoopSource(nil, tap, 0)
      CFRunLoopAddSource(CFRunLoopGetCurrent(), src, .commonModes)
      CGEvent.tapEnable(tap: tap, enable: true)
      CFRunLoopRun()
    }
    thread.start()
    tapThread = thread
    return true
  }

  private func tapped(_ type: CGEventType, _ e: CGEvent) {
    let p = e.location
    let base: [String: Any] = ["x": round1(p.x), "y": round1(p.y)]
    switch type {
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
      write(hostNow(), base.merging(["k": "down", "b": button(type)]) { a, _ in a })
    case .leftMouseUp, .rightMouseUp, .otherMouseUp:
      write(hostNow(), base.merging(["k": "up", "b": button(type)]) { a, _ in a })
    case .scrollWheel:
      write(hostNow(), base.merging(["k": "scroll", "dx": e.getIntegerValueField(.scrollWheelEventDeltaAxis2), "dy": e.getIntegerValueField(.scrollWheelEventDeltaAxis1)]) { a, _ in a })
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
    default: break
    }
  }

  func stop() {
    timer?.cancel()
    if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
    try? handle.close()
  }
}

func button(_ t: CGEventType) -> String {
  switch t { case .leftMouseDown, .leftMouseUp: return "left"; case .rightMouseDown, .rightMouseUp: return "right"; default: return "other" }
}

func round1(_ v: CGFloat) -> Double { (Double(v) * 10).rounded() / 10 }

/// A window's frame in global points (top-left origin), or nil when it is gone
func windowFrame(_ id: CGWindowID) -> CGRect? {
  guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
        let b = list.first?[kCGWindowBounds as String] as? [String: CGFloat] else { return nil }
  return CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
}
