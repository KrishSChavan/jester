// jester-ducker: other apps' sound turned down while Jester talks or listens, and given back after (the user,
// 2026-12-16: "When audio is playing and jester speaks make him lower the audio of all media until he is done
// speaking"). Long-lived: Jester (src/main/ducker.js) writes one JSON command a line on stdin, and it answers one JSON
// line each on stdout, plus a {"t":"playing"} line whenever other apps start or stop making sound.
//
// How: a Core Audio process tap (macOS 14.2+) over every process but Jester's own, muted while it's read
// (.mutedWhenTapped), so those apps stop reaching the speakers directly; a private aggregate device on the current
// default output with the tap as its input; an IOProc that plays the tapped sound back out times a gain that glides.
// Tearing it all down puts the apps straight back on the speakers. Nothing is kept or sent anywhere: the sound goes
// from the tap to the speakers and nowhere else. Processes and taps are owned by this process, so if it dies, macOS
// takes them down and every app is heard as before.
//
// It needs macOS's "System Audio Recording Only" permission, asked as Jester's. It's checked first (status) and only
// asked for when told to (ask): a tap read without it gives silence while still muting the apps, so without a yes
// nothing is ever tapped.
//
// Commands:
//   {"op":"status"}                                    → {"t":"status","permission":"granted|denied|unknown","playing":bool}
//   {"op":"ask"}                                       → {"t":"asked","permission":…}   (macOS's question, once)
//   {"op":"duck","gain":0.1,"fadeMs":150,"exclude":["com.jester.desktop"],"pids":[123]}
//                                                      → {"t":"ducked","gain":…} or {"t":"error","detail":…}
//   {"op":"release","fadeMs":600}                      → {"t":"released"} once it's back to full and torn down
//   {"op":"volume","id":1,"to":30}                     → {"t":"volume","id":1,"level":30,"muted":false}
//        The Mac's own volume, read ("to", "by" and "mute" all left out) or changed: "to" a level or "by" so many
//        points, either of which unmutes; "mute" is "on", "off" or "toggle". level and muted are null where the sound's
//        going somewhere with none of its own (HDMI). It's here and not in an osascript because sound is set up anew
//        for each program that touches it, which took 2.5 s on the user's Mac (2026-12-25), and here it already is.
import AudioToolbox
import CoreAudio
import Darwin
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func say(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object), let line = String(data: data, encoding: .utf8) else { return }
  print(line)
  fflush(stdout)
}

// MARK: Core Audio reading

func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

func readValue<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> T? {
  var addr = address(selector, scope)
  var value = initial
  var size = UInt32(MemoryLayout<T>.size)
  return AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &value) == noErr ? value : nil
}

func readString(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
  var addr = address(selector)
  var value: Unmanaged<CFString>? = nil
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &value) == noErr, let text = value else { return nil }
  return text.takeRetainedValue() as String
}

func readArray(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> [AudioObjectID] {
  var addr = address(selector)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(object, &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
  var list = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &list) == noErr else { return [] }
  return list
}

let system = AudioObjectID(kAudioObjectSystemObject)
let me = getpid()

func parentOf(_ pid: pid_t) -> pid_t {
  var info = proc_bsdinfo()
  let size = Int32(MemoryLayout<proc_bsdinfo>.size)
  return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? pid_t(info.pbi_ppid) : 0
}

struct AudioProcess {
  let object: AudioObjectID
  let pid: pid_t
  let bundle: String
}

func audioProcesses() -> [AudioProcess] {
  readArray(system, kAudioHardwarePropertyProcessObjectList).map { object in
    AudioProcess(object: object, pid: readValue(object, kAudioProcessPropertyPID, pid_t(0)) ?? 0, bundle: readString(object, kAudioProcessPropertyBundleID) ?? "")
  }
}

/** Jester's own: this helper, a bundle id he's given, a pid he's given, or a child of one (the Mac's `say`, his fallback voice). */
var excludePrefixes: [String] = ["com.jester.desktop"]
var excludePids: Set<pid_t> = []
func isJester(_ process: AudioProcess) -> Bool {
  if process.pid == me || excludePids.contains(process.pid) { return true }
  if excludePrefixes.contains(where: { !$0.isEmpty && process.bundle.hasPrefix($0) }) { return true }
  let parent = parentOf(process.pid)
  return parent != 0 && (parent == me || excludePids.contains(parent))
}

/**
 * The system's own that keep an output running with nothing to hear: Siri's listener (com.apple.CoreSpeech ran its
 * output the whole time on the user's Mac, 2026-12-16) and the like. Not counted as something playing.
 */
let QUIET_SYSTEM = ["com.apple.CoreSpeech", "com.apple.siri", "com.apple.assistant", "com.apple.audio.", "com.apple.coreaudio", "com.apple.SpeechRecognitionCore", "com.apple.accessibility", "com.apple.voicebankingd"]

/** Whether any app but Jester is making sound right now. Read without any permission. */
func othersPlaying() -> Bool {
  audioProcesses().contains { process in
    !isJester(process) && !QUIET_SYSTEM.contains(where: { process.bundle.hasPrefix($0) }) &&
      (readValue(process.object, kAudioProcessPropertyIsRunningOutput, UInt32(0)) ?? 0) != 0
  }
}

// MARK: Permission (TCC's own functions, as AudioCap and FineTune use them: there is no public check for this one)

typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
typealias Request = @convention(c) (CFString, CFDictionary?, @escaping (Bool) -> Void) -> Void
let tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW)
let preflight = tcc.flatMap { dlsym($0, "TCCAccessPreflight") }.map { unsafeBitCast($0, to: Preflight.self) }
let request = tcc.flatMap { dlsym($0, "TCCAccessRequest") }.map { unsafeBitCast($0, to: Request.self) }
let SERVICE = "kTCCServiceAudioCapture" as CFString

func permission() -> String {
  guard let preflight else { return "unknown" }
  switch preflight(SERVICE, nil) {
  case 0: return "granted"
  case 1: return "denied"
  default: return "unknown"
  }
}

// MARK: The duck

/** Read and written on the audio thread and the main one: a Float each, which an arm64 or x86 core stores whole. */
final class Gain: @unchecked Sendable {
  var now: Float = 1
  var aim: Float = 1
  /** How far the gain moves a sample: 1 over the frames a glide takes. */
  var step: Float = 1 / 4800
}

final class Duck {
  let gain = Gain()
  var tap = AudioObjectID(0)
  var tapDescription: CATapDescription? = nil
  var aggregate = AudioObjectID(0)
  var proc: AudioDeviceIOProcID? = nil
  var rate: Double = 48000
  var tapped: Set<pid_t> = []
  /** Bumped by every duck: a release's teardown that a duck has overtaken does nothing. */
  var generation = 0
  /** A release is fading out: anything that would make it all again (a new output) ends it instead (releaseNow). */
  var releasing = false

  var built: Bool { proc != nil }

  func fade(_ ms: Double) {
    gain.step = Float(1 / max(1, rate * max(1, ms) / 1000))
  }

  /**
   * Made at `startAt`, gliding to `aim`: a tap on what's headed for the default output's first stream (only that: an
   * app playing to AirPlay or to headphones it picked itself is left where it is), muted while read, and played back
   * out of that same stream, channel for channel, through a private aggregate device.
   */
  func build(startAt: Float = 1, aim: Float = 1) throws {
    let mine = audioProcesses().filter(isJester)
    tapped = Set(mine.map(\.pid))
    guard let output = readValue(system, kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0)), output != 0,
          let outputUID = readString(output, kAudioDevicePropertyDeviceUID) else { throw Failure("no default output") }
    rate = readValue(output, kAudioDevicePropertyNominalSampleRate, Float64(48000)) ?? 48000

    let description = CATapDescription(__excludingProcesses: mine.map { NSNumber(value: $0.object) }, andDeviceUID: outputUID, withStream: 0)
    description.uuid = UUID()
    description.isPrivate = true
    description.muteBehavior = .mutedWhenTapped
    description.name = "Jester ducking"
    var status = AudioHardwareCreateProcessTap(description, &tap)
    guard status == noErr else { tap = 0; throw Failure("tap (\(status))") }
    tapDescription = description

    let aggregateDescription: [String: Any] = [
      kAudioAggregateDeviceNameKey: "Jester ducking",
      kAudioAggregateDeviceUIDKey: "jester-ducking-\(UUID().uuidString)",
      kAudioAggregateDeviceMainSubDeviceKey: outputUID,
      kAudioAggregateDeviceIsPrivateKey: true,
      kAudioAggregateDeviceIsStackedKey: false,
      kAudioAggregateDeviceTapAutoStartKey: true,
      kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
      kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]],
    ]
    status = AudioHardwareCreateAggregateDevice(aggregateDescription as CFDictionary, &aggregate)
    guard status == noErr else { aggregate = 0; teardown(); throw Failure("aggregate device (\(status))") }

    gain.now = startAt
    gain.aim = aim
    let gain = self.gain
    status = AudioDeviceCreateIOProcIDWithBlock(&proc, aggregate, nil) { _, input, _, output, _ in
      let ins = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
      let outs = UnsafeMutableAudioBufferListPointer(output)
      // The tap's stream is the last input: a headset's own mic, if it has one, is switched off below (streamUsage).
      let from = ins.count > 0 ? ins[ins.count - 1] : AudioBuffer()
      let inChannels = max(1, Int(from.mNumberChannels))
      let inFrames = from.mData == nil ? 0 : Int(from.mDataByteSize) / (MemoryLayout<Float>.size * inChannels)
      let source = from.mData?.assumingMemoryBound(to: Float.self)
      for (index, out) in outs.enumerated() {
        guard let to = out.mData?.assumingMemoryBound(to: Float.self) else { continue }
        // The tap has the first stream's own layout: it goes back out there, channel for channel. The device's other
        // streams weren't tapped, so nothing of theirs was muted, and they're left silent from here.
        guard index == 0, let source else { memset(out.mData, 0, Int(out.mDataByteSize)); continue }
        let outChannels = max(1, Int(out.mNumberChannels))
        let frames = Int(out.mDataByteSize) / (MemoryLayout<Float>.size * outChannels)
        var now = gain.now
        let aim = gain.aim
        let step = gain.step
        for frame in 0..<frames {
          if now < aim { now = min(aim, now + step) } else if now > aim { now = max(aim, now - step) }
          for channel in 0..<outChannels {
            let value: Float = frame < inFrames ? (inChannels == outChannels || channel < inChannels ? source[frame * inChannels + min(channel, inChannels - 1)] : 0) : 0
            to[frame * outChannels + channel] = value * now
          }
        }
        gain.now = now
      }
    }
    guard status == noErr, let proc else { self.proc = nil; teardown(); throw Failure("IOProc (\(status))") }
    streamUsage(proc)
    status = AudioDeviceStart(aggregate, proc)
    guard status == noErr else { teardown(); throw Failure("start (\(status))") }
  }

  /**
   * Only the tap's input is used: an output that's also a mic (AirPods, a USB headset) isn't opened as one, which
   * would drop Bluetooth to call quality and light the mic dot for as long as the duck lasts.
   */
  func streamUsage(_ proc: AudioDeviceIOProcID) {
    var addr = address(kAudioDevicePropertyIOProcStreamUsage, kAudioObjectPropertyScopeInput)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(aggregate, &addr, 0, nil, &size) == noErr, size >= 12 else { return }
    let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: 8)
    defer { raw.deallocate() }
    raw.storeBytes(of: unsafeBitCast(proc, to: UnsafeMutableRawPointer.self), as: UnsafeMutableRawPointer.self)
    guard AudioObjectGetPropertyData(aggregate, &addr, 0, nil, &size, raw) == noErr else { return }
    let count = Int(raw.load(fromByteOffset: MemoryLayout<UnsafeMutableRawPointer>.size, as: UInt32.self))
    guard count > 1 else { return }
    let flags = raw.advanced(by: MemoryLayout<UnsafeMutableRawPointer>.size + 4).assumingMemoryBound(to: UInt32.self)
    for index in 0..<count { flags[index] = index == count - 1 ? 1 : 0 }
    _ = AudioObjectSetPropertyData(aggregate, &addr, 0, nil, size, raw)
  }

  /** A Jester process that's begun making sound since the tap was made (his voice's audio service, `say`) is let out of it. */
  func refreshExclusions() {
    guard built, let description = tapDescription else { return }
    let mine = audioProcesses().filter(isJester)
    let pids = Set(mine.map(\.pid))
    guard pids != tapped else { return }
    tapped = pids
    description.__processes = mine.map { NSNumber(value: $0.object) }
    var addr = address(kAudioTapPropertyDescription)
    var value: CATapDescription = description
    let status = withUnsafeMutablePointer(to: &value) { pointer in
      AudioObjectSetPropertyData(tap, &addr, 0, nil, UInt32(MemoryLayout<CATapDescription>.size), pointer)
    }
    if status != noErr { remake("couldn’t let Jester’s own sound out of the duck") }
  }

  /** Made again where it is (a new output; a tap that couldn't be changed), unless it was on its way out anyway. */
  func remake(_ why: String) {
    if releasing { return releaseNow() }
    let at = gain.now, aim = gain.aim
    teardown()
    do {
      try build(startAt: at, aim: aim)
      say(["t": "moved"])
    } catch {
      say(["t": "error", "detail": "\(why): \(error)"])
    }
  }

  /** A release that's done: everything taken down, and said. */
  func releaseNow() {
    releasing = false
    teardown()
    say(["t": "released"])
  }

  func teardown() {
    if let proc, aggregate != 0 {
      AudioDeviceStop(aggregate, proc)
      AudioDeviceDestroyIOProcID(aggregate, proc)
    }
    proc = nil
    if aggregate != 0 { AudioHardwareDestroyAggregateDevice(aggregate) }
    aggregate = 0
    if tap != 0 { AudioHardwareDestroyProcessTap(tap) }
    tap = 0
    tapDescription = nil
    tapped = []
    gain.now = 1
    gain.aim = 1
  }
}

struct Failure: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}

let duck = Duck()

// Heard on a queue of their own and handled on the main one: given the main queue itself, Core Audio's listener left
// it stuck (no timer ever fired after it, 2026-12-16).
let listenerQueue = DispatchQueue(label: "jester-ducker.listen")
// The default output changed (headphones in, a projector): the duck moves with it.
var outputWatch = address(kAudioHardwarePropertyDefaultOutputDevice)
AudioObjectAddPropertyListenerBlock(system, &outputWatch, listenerQueue) { _, _ in
  DispatchQueue.main.async { if duck.built { duck.remake("the duck couldn’t follow the new output") } }
}
// A process has begun making sound: if it's Jester's, out of the duck at once, not at the next half-second.
var processWatch = address(kAudioHardwarePropertyProcessObjectList)
AudioObjectAddPropertyListenerBlock(system, &processWatch, listenerQueue) { _, _ in
  DispatchQueue.main.async { duck.refreshExclusions() }
}

// MARK: Watching

var wasPlaying: Bool? = nil
var wasAllowed = permission()
var ticks = 0
let watcher = DispatchSource.makeTimerSource(queue: .main)
watcher.schedule(deadline: .now() + 1, repeating: 0.5)
watcher.setEventHandler {
  duck.refreshExclusions()
  let playing = othersPlaying()
  if playing != wasPlaying {
    wasPlaying = playing
    say(["t": "playing", "on": playing])
  }
  // Allowed (or not) in System Settings since: said, every few seconds' look.
  ticks += 1
  if ticks % 10 == 0 {
    let allowed = permission()
    if allowed != wasAllowed {
      wasAllowed = allowed
      say(["t": "status", "permission": allowed, "playing": playing])
    }
  }
}
watcher.resume()

// MARK: The Mac's own volume

func canSet(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> Bool {
  var addr = address(selector, kAudioObjectPropertyScopeOutput)
  var yes: DarwinBoolean = false
  return AudioObjectHasProperty(object, &addr) && AudioObjectIsPropertySettable(object, &addr, &yes) == noErr && yes.boolValue
}

func setValue<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ value: T) -> Bool {
  var addr = address(selector, kAudioObjectPropertyScopeOutput)
  var value = value
  return AudioObjectSetPropertyData(object, &addr, 0, nil, UInt32(MemoryLayout<T>.size), &value) == noErr
}

/** What the volume keys move and the menu bar shows: the output's own level, both sides together. */
let VOLUME = kAudioHardwareServiceDeviceProperty_VirtualMainVolume

func volume(_ command: [String: Any]) -> [String: Any] {
  guard let output = readValue(system, kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0)), output != 0 else { return ["t": "error", "detail": "no default output"] }
  let out = kAudioObjectPropertyScopeOutput
  var level = canSet(output, VOLUME) ? readValue(output, VOLUME, Float32(0), out).map { Int((Double($0) * 100).rounded()) } : nil
  var muted = canSet(output, kAudioDevicePropertyMute) ? readValue(output, kAudioDevicePropertyMute, UInt32(0), out).map { $0 != 0 } : nil
  func mute(_ on: Bool) -> Bool {
    guard muted != nil, muted != on else { return true }
    guard setValue(output, kAudioDevicePropertyMute, UInt32(on ? 1 : 0)) else { return false }
    muted = on
    return true
  }
  let to = (command["to"] as? NSNumber)?.intValue
  let by = (command["by"] as? NSNumber)?.intValue
  if let was = level, to != nil || by != nil {
    let want = max(0, min(100, to ?? was + (by ?? 0)))
    guard setValue(output, VOLUME, Float32(want) / 100), mute(false) else { return ["t": "error", "detail": "the volume wasn’t taken"] }
    level = want
  }
  if let how = command["mute"] as? String, let was = muted {
    guard mute(how == "toggle" ? !was : how == "on") else { return ["t": "error", "detail": "mute wasn’t taken"] }
  }
  return ["t": "volume", "level": level as Any? ?? NSNull(), "muted": muted as Any? ?? NSNull()]
}

// MARK: Commands

func handle(_ command: [String: Any]) {
  let op = command["op"] as? String ?? ""
  // Echoed, so an answer is matched to what asked for it and not to a line nobody asked for.
  let id = command["id"] ?? NSNull()
  switch op {
  case "status":
    wasAllowed = permission()
    say(["t": "status", "permission": wasAllowed, "playing": othersPlaying()])
  case "ask":
    guard let request else { return say(["t": "asked", "permission": permission()]) }
    request(SERVICE, nil) { _ in
      DispatchQueue.main.async {
        wasAllowed = permission()
        say(["t": "asked", "permission": wasAllowed])
      }
    }
  case "duck":
    if let prefixes = command["exclude"] as? [String] { excludePrefixes = prefixes }
    if let pids = command["pids"] as? [NSNumber] { excludePids = Set(pids.map { pid_t($0.int32Value) }) }
    let aim = Float(max(0, min(1, (command["gain"] as? NSNumber)?.doubleValue ?? 0.15)))
    let allowed = permission()
    guard allowed == "granted" else { return say(["t": "error", "id": id, "need": "permission", "permission": allowed]) }
    duck.generation += 1
    duck.releasing = false
    duck.fade((command["fadeMs"] as? NSNumber)?.doubleValue ?? 150)
    if duck.built {
      duck.refreshExclusions()
      duck.gain.aim = aim
    } else {
      do { try duck.build(startAt: 1, aim: aim) } catch { return say(["t": "error", "id": id, "detail": "\(error)"]) }
    }
    say(["t": "ducked", "id": id, "gain": Double(aim)])
  case "release":
    guard duck.built else { return say(["t": "released"]) }
    let ms = (command["fadeMs"] as? NSNumber)?.doubleValue ?? 600
    duck.fade(ms)
    duck.gain.aim = 1
    duck.releasing = true
    let mine = duck.generation
    DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000 + 0.08) {
      // A duck since has it going down again (or it's been taken down already): left as it is.
      guard duck.generation == mine, duck.releasing, duck.built else { return }
      duck.releaseNow()
    }
  case "volume":
    say(volume(command).merging(["id": id]) { mine, _ in mine })
  default:
    say(["t": "error", "id": id, "detail": "unknown op \(op)"])
  }
}

// stdin closed (Jester quit or crashed): everything's given back, and this ends.
DispatchQueue.global().async {
  while let line = readLine() {
    guard let data = line.data(using: .utf8), let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
    DispatchQueue.main.async { handle(command) }
  }
  DispatchQueue.main.async {
    duck.teardown()
    exit(0)
  }
}
signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler {
  duck.teardown()
  exit(0)
}
term.resume()
dispatchMain()
