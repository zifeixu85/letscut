// aicut-recorder — the editor's screen recorder, built only on macOS system frameworks (ScreenCaptureKit,
// AVFoundation, VideoToolbox, CoreGraphics, IOKit); nothing is downloaded.
//
//   aicut-recorder permissions
//       what is allowed now, without asking: { screen, camera, microphone, input } each "granted" | "denied" | "unknown"
//   aicut-recorder request --kind screen|camera|microphone|input
//       shows the system's own question for one permission (only when a person clicked for it in the app)
//   aicut-recorder sources
//       displays, windows (only with the screen permission), cameras, microphones
//   aicut-recorder record --out <dir> (--display <id> | --window <id>) [--camera <uniqueID>] [--mic <uniqueID>]
//                         [--fps 30|60] [--exclude <bundle id>,…] [--events 1] [--max-seconds <n>, default 4 hours]
//       records until told to stop. Reads one JSON command per line on stdin: {"cmd":"pause"|"resume"|"stop"|"cancel"}.
//       Writes one JSON event per line on stdout: started, level, paused, resumed, stopped, error.
//
// Every track is written to its own file in <dir> (screen.mov, camera.mov, mic.m4a), in movie fragments every two
// seconds so a crash keeps what was already written. Cursor positions, cursor shapes and clicks go to events.jsonl.
// All tracks and events use one clock (the host clock); meta.json says where each track starts on it, so the files
// line up afterwards. Paused time is taken out of every track and of the events alike.
import AppKit
import AVFoundation
import CoreGraphics
import Foundation
import IOKit.hid
import ScreenCaptureKit

struct Args {
  var cmd = ""
  var opts: [String: String] = [:]
  init() {
    var it = CommandLine.arguments.dropFirst().makeIterator()
    cmd = it.next() ?? ""
    while let a = it.next() { if a.hasPrefix("--") { opts[String(a.dropFirst(2))] = it.next() ?? "" } }
  }
  func string(_ k: String) throws -> String { guard let v = opts[k], !v.isEmpty else { throw Fail("缺少参数 --\(k)") }; return v }
  func int(_ k: String, _ d: Int) -> Int { opts[k].flatMap(Int.init) ?? d }
}

struct Fail: Error { let message: String; init(_ m: String) { message = m } }

/// One JSON object per line on stdout; a lock keeps lines from capture queues whole.
let outLock = NSLock()
func emit(_ value: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return }
  outLock.lock(); defer { outLock.unlock() }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0a]))
}

func status(_ s: AVAuthorizationStatus) -> String {
  switch s { case .authorized: return "granted"; case .denied, .restricted: return "denied"; default: return "unknown" }
}

/// What is allowed right now. Never shows a system question.
func permissions() -> [String: String] {
  let input: String
  switch IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) {
  case kIOHIDAccessTypeGranted: input = "granted"
  case kIOHIDAccessTypeDenied: input = "denied"
  default: input = "unknown"
  }
  return [
    "screen": CGPreflightScreenCaptureAccess() ? "granted" : "unknown",
    "camera": status(AVCaptureDevice.authorizationStatus(for: .video)),
    "microphone": status(AVCaptureDevice.authorizationStatus(for: .audio)),
    "input": input,
  ]
}

func request(_ kind: String) async throws -> Bool {
  switch kind {
  case "screen": return CGRequestScreenCaptureAccess()
  case "camera": return await AVCaptureDevice.requestAccess(for: .video)
  case "microphone": return await AVCaptureDevice.requestAccess(for: .audio)
  case "input": return IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)
  default: throw Fail("不认识的权限：\(kind)")
  }
}

func devices(_ type: AVMediaType) -> [[String: Any]] {
  let kinds: [AVCaptureDevice.DeviceType] = type == .video
    ? [.builtInWideAngleCamera, .continuityCamera, .external]
    : [.microphone, .external]
  let found = AVCaptureDevice.DiscoverySession(deviceTypes: kinds, mediaType: type, position: .unspecified).devices
  let preferred = AVCaptureDevice.default(for: type)?.uniqueID
  return found.map { ["id": $0.uniqueID, "name": $0.localizedName, "default": $0.uniqueID == preferred] }
}

/// Displays and windows. Windows (and their titles) need the screen permission; without it only displays are listed,
/// and asking ScreenCaptureKit is skipped because that would show the system question.
func sources() async throws -> [String: Any] {
  var displays: [[String: Any]] = []
  var windows: [[String: Any]] = []
  if CGPreflightScreenCaptureAccess() {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    displays = content.displays.map { d in
      ["id": Int(d.displayID), "width": d.width, "height": d.height, "main": d.displayID == CGMainDisplayID(), "name": screenName(d.displayID)]
    }
    windows = content.windows.filter { w in
      w.windowLayer == 0 && w.frame.width >= 120 && w.frame.height >= 80 && (w.owningApplication?.bundleIdentifier ?? "") != Bundle.main.bundleIdentifier
    }.map { w in
      ["id": Int(w.windowID), "title": w.title ?? "", "app": w.owningApplication?.applicationName ?? "", "bundle": w.owningApplication?.bundleIdentifier ?? "",
       "width": Int(w.frame.width), "height": Int(w.frame.height), "pid": Int(w.owningApplication?.processID ?? 0)]
    }
  } else {
    var count: UInt32 = 0
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    CGGetActiveDisplayList(16, &ids, &count)
    displays = ids.prefix(Int(count)).map { id in
      ["id": Int(id), "width": Int(CGDisplayPixelsWide(id)), "height": Int(CGDisplayPixelsHigh(id)), "main": id == CGMainDisplayID(), "name": screenName(id)]
    }
  }
  return ["displays": displays, "windows": windows, "cameras": devices(.video), "microphones": devices(.audio), "permissions": permissions()]
}

func screenName(_ id: CGDirectDisplayID) -> String {
  NSScreenNames.name(for: id) ?? (CGDisplayIsBuiltin(id) != 0 ? "内建显示器" : "显示器 \(id)")
}

@main
struct Main {
  static func main() async {
    // screen names and cursor images go through AppKit, which needs its window-server connection set up first;
    // no Dock icon, no menu bar for a background helper
    NSApplication.shared.setActivationPolicy(.prohibited)
    let a = Args()
    do {
      switch a.cmd {
      case "permissions": emit(permissions())
      case "request": emit(["granted": try await request(try a.string("kind"))])
      case "sources": emit(try await sources())
      case "record": try await Recorder.run(a)
      default: throw Fail("用法：aicut-recorder permissions | request --kind … | sources | record --out <dir> …")
      }
      exit(0)
    } catch let f as Fail {
      emit(["event": "error", "message": f.message, "fatal": true])
      exit(1)
    } catch {
      emit(["event": "error", "message": "\(error.localizedDescription)", "fatal": true])
      exit(1)
    }
  }
}
