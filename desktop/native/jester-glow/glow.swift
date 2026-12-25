// jester-glow: a thin purple border round the Mac's screen while Jester has the pointer and the keys, faded in as he
// takes them and out as he gives them back (the user, 2026-12-24: "show a thin but visible border glow around the mac
// screen when jester takes over (his purple hue) have it fade in and out. That way I know when he is still in control
// or not and he enters and exits cleanly"). Jester (src/main/glow.js) writes one JSON command a line on stdin, and it
// answers one JSON line each on stdout.
//
// A program of its own, and not drawn on his overlay (src/overlay/), because the overlay hides for a moment every time
// he reads an app's controls: many times in a task, and a border drawn there would flicker all through it. macOS's own
// reading of the screen fails under an Electron window over the whole display, and not under another program's (README,
// "Learned on real machines"). A window of its own also reaches the top of the screen, which macOS keeps Electron's
// below the menu bar.
//
// One clear window over each display, above everything, on every space and over full-screen apps. Every click goes
// through it, it never takes the keyboard, and it isn't there at all while he has nothing in hand. The fade is Core
// Animation's, so nothing here runs while the border is still. It needs no permission. When stdin closes (Jester quit
// or crashed) the border fades and this ends, so it can't be left up by itself.
//
// Commands ("id", when there is one, is said back):
//   {"op":"show","level":1,"fadeMs":350}   → {"t":"shown","displays":n}   level: 1 at work, less while he waits for you
//   {"op":"hide","fadeMs":600}             → {"t":"hidden"} once it's gone
//   {"op":"status"}                        → {"t":"status","level":…,"displays":n,"windows":[window numbers]}
import AppKit
import QuartzCore

setvbuf(stdout, nil, _IOLBF, 0)

func say(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object), let line = String(data: data, encoding: .utf8) else { return }
  print(line)
  fflush(stdout)
}

// MARK: How it looks

/// His orb's lilac (src/home/home.css --orb) is too pale for a line on a white page: the line is the same hue, deeper,
/// and the glow inside it deeper again, so it's seen on white and on black.
let LINE = CGColor(srgbRed: 0x9d / 255, green: 0x78 / 255, blue: 0xf6 / 255, alpha: 1)
let GLOW = CGColor(srgbRed: 0x82 / 255, green: 0x59 / 255, blue: 0xe6 / 255, alpha: 1)
/// Points.
let LINE_WIDTH: CGFloat = 3
/// Inside the corners: a MacBook's screen has round ones at the top, and a square one shows a small fillet.
let CORNER: CGFloat = 11
/// How far the glow reaches in, tight and wide.
let REACH: [(radius: CGFloat, strength: Float)] = [(5, 0.75), (16, 0.7)]

/// Everything outside the line's inner edge, filled: the line itself, and what casts the glow inward. Its hole is wound
/// the other way round, so a shadow's path (which only counts windings) has the hole too.
func rim(_ size: CGSize, width: CGFloat = LINE_WIDTH, corner: CGFloat = CORNER, beyond: CGFloat = 60) -> CGPath {
  let path = CGMutablePath()
  let (l, b, r, t) = (-beyond, -beyond, size.width + beyond, size.height + beyond)
  path.addLines(between: [CGPoint(x: l, y: b), CGPoint(x: r, y: b), CGPoint(x: r, y: t), CGPoint(x: l, y: t)])
  path.closeSubpath()
  let hole = CGRect(origin: .zero, size: size).insetBy(dx: width, dy: width)
  guard hole.width > 0, hole.height > 0 else { return path }
  let round = max(0, min(corner, hole.width / 2, hole.height / 2))
  path.move(to: CGPoint(x: hole.minX, y: hole.midY))
  path.addArc(tangent1End: CGPoint(x: hole.minX, y: hole.maxY), tangent2End: CGPoint(x: hole.midX, y: hole.maxY), radius: round)
  path.addArc(tangent1End: CGPoint(x: hole.maxX, y: hole.maxY), tangent2End: CGPoint(x: hole.maxX, y: hole.midY), radius: round)
  path.addArc(tangent1End: CGPoint(x: hole.maxX, y: hole.minY), tangent2End: CGPoint(x: hole.midX, y: hole.minY), radius: round)
  path.addArc(tangent1End: CGPoint(x: hole.minX, y: hole.minY), tangent2End: CGPoint(x: hole.minX, y: hole.midY), radius: round)
  path.closeSubpath()
  return path
}

/// The border for one display, as a layer the size of it.
func border(_ size: CGSize, scale: CGFloat) -> CALayer {
  let whole = CALayer()
  whole.frame = CGRect(origin: .zero, size: size)
  whole.masksToBounds = true
  let path = rim(size)
  for each in REACH {
    let glow = CALayer()
    glow.frame = whole.bounds
    glow.shadowPath = path
    glow.shadowColor = GLOW
    glow.shadowOffset = .zero
    glow.shadowRadius = each.radius
    glow.shadowOpacity = each.strength
    whole.addSublayer(glow)
  }
  let line = CAShapeLayer()
  line.frame = whole.bounds
  line.path = path
  line.fillColor = LINE
  line.contentsScale = scale
  whole.addSublayer(line)
  // Drawn once and kept: a fade only changes how solid that picture is.
  whole.shouldRasterize = true
  whole.rasterizationScale = scale
  return whole
}

// MARK: The windows

final class Pane: NSPanel {
  init(over screen: NSScreen) {
    super.init(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    ignoresMouseEvents = true
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    animationBehavior = .none
    level = .screenSaver
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    title = "Jester glow"
    // In no picture of the screen: not in what his live eyes watch (its fade would be taken for a click's doing
    // something), nor in the pictures he looks at, nor in your own screenshots.
    sharingType = .none
    setAccessibilityElement(false)
    let view = NSView(frame: CGRect(origin: .zero, size: screen.frame.size))
    view.wantsLayer = true
    view.layer?.addSublayer(border(screen.frame.size, scale: screen.backingScaleFactor))
    view.layer?.opacity = 0
    contentView = view
    setFrame(screen.frame, display: true)
  }

  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
  /// Over the menu bar, where macOS would slide it down.
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class Glow: NSObject {
  private var panes: [Pane] = []
  /// What the panes were drawn for: each display's place, size and scale.
  private var drawn: [[CGFloat]] = []
  private(set) var level: Float = 0
  /// Which fade is the latest: one that was turned round part way isn't finished by its old end.
  private var fades = 0

  var numbers: [Int] { panes.map(\.windowNumber) }

  override init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(screensChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  private static func displays() -> [[CGFloat]] {
    NSScreen.screens.map { [$0.frame.minX, $0.frame.minY, $0.frame.width, $0.frame.height, $0.backingScaleFactor] }
  }

  /// A display came, went or changed size: the border is drawn again for what's there now, as solid as it was. macOS
  /// says so of other things too (a film's brighter whites starting or stopping), which are nothing to it: drawn again
  /// then, a fade would jump to its end. With no display for a moment there's nothing to draw on, and it's back when
  /// one is.
  @objc private func screensChanged() {
    guard level > 0 || !panes.isEmpty, Glow.displays() != drawn else { return }
    let was = level
    take()
    guard was > 0 else { return }
    make()
    for pane in panes { set(pane, to: was, over: 0) }
  }

  private func make() {
    drawn = Glow.displays()
    panes = NSScreen.screens.map { Pane(over: $0) }
    for pane in panes { pane.orderFrontRegardless() }
  }

  private func take() {
    for pane in panes { pane.orderOut(nil); pane.close() }
    panes = []
    drawn = []
  }

  private func set(_ pane: Pane, to level: Float, over ms: Double) {
    guard let layer = pane.contentView?.layer else { return }
    // From where it is this moment, so a fade turned round part way doesn't jump.
    let from = layer.presentation()?.opacity ?? layer.opacity
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.opacity = level
    if ms > 0 {
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = from
      fade.toValue = level
      fade.duration = ms / 1000
      fade.timingFunction = CAMediaTimingFunction(name: level > from ? .easeOut : .easeInEaseOut)
      layer.add(fade, forKey: "fade")
    } else {
      layer.removeAnimation(forKey: "fade")
    }
    CATransaction.commit()
  }

  func show(_ to: Float, over ms: Double) -> Int {
    fades += 1
    level = max(0.05, min(1, to))
    if panes.isEmpty { make() }
    for pane in panes { set(pane, to: level, over: ms) }
    return panes.count
  }

  func hide(over ms: Double, _ done: @escaping () -> Void) {
    fades += 1
    let mine = fades
    level = 0
    guard !panes.isEmpty else { return done() }
    for pane in panes { set(pane, to: 0, over: ms) }
    DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000 + 0.05) { [self] in
      // Shown again since: those windows are in use, and this hide is over.
      if fades == mine { take() }
      done()
    }
  }
}

// MARK: Without a screen (--self-test): the shape, and nothing shown

func selfTest() -> Never {
  var wrong: [String] = []
  let size = CGSize(width: 1512, height: 982)
  let path = rim(size)
  let inside = { (x: CGFloat, y: CGFloat) in path.contains(CGPoint(x: x, y: y), using: .winding) }
  for (what, x, y, on) in [
    ("the left edge", 1, 491, true), ("the right edge", 1511, 491, true), ("the top edge", 756, 981, true), ("the bottom edge", 756, 1, true),
    ("the corner", 1, 1, true), ("just inside the line", 4, 491, false), ("the middle", 756, 491, false), ("under the menu bar", 756, 978, false)
  ] as [(String, CGFloat, CGFloat, Bool)] where inside(x, y) != on { wrong.append("\(what) \(on ? "isn’t" : "is") covered") }
  if inside(LINE_WIDTH + 1, LINE_WIDTH + 1) == false { wrong.append("the corner isn’t rounded") }
  if rim(CGSize(width: 4, height: 4)).isEmpty { wrong.append("a tiny display has no shape") }
  let layer = border(size, scale: 2)
  if layer.sublayers?.count != REACH.count + 1 || !layer.masksToBounds { wrong.append("the border isn’t whole") }
  say(["t": "self-test", "ok": wrong.isEmpty, "wrong": wrong])
  exit(wrong.isEmpty ? 0 : 1)
}
if CommandLine.arguments.contains("--self-test") { selfTest() }

// MARK: Commands

let app = NSApplication.shared
// No Dock icon, no menu bar, and never in front.
app.setActivationPolicy(.accessory)
let glow = Glow()

func number(_ value: Any?, _ usual: Double, _ least: Double, _ most: Double) -> Double {
  max(least, min(most, (value as? NSNumber)?.doubleValue ?? usual))
}

func handle(_ command: [String: Any]) {
  let op = command["op"] as? String ?? ""
  let id = command["id"] ?? NSNull()
  switch op {
  case "show":
    let shown = glow.show(Float(number(command["level"], 1, 0.05, 1)), over: number(command["fadeMs"], 350, 0, 3000))
    say(["t": "shown", "id": id, "displays": shown])
  case "hide":
    glow.hide(over: number(command["fadeMs"], 600, 0, 3000)) { say(["t": "hidden", "id": id]) }
  case "status":
    say(["t": "status", "id": id, "level": Double(glow.level), "displays": glow.numbers.count, "windows": glow.numbers])
  default:
    say(["t": "error", "id": id, "detail": "unknown op \(op)"])
  }
}

/// Faded out, then gone.
func leave() {
  glow.hide(over: 400) { exit(0) }
}

DispatchQueue.global().async {
  while let line = readLine() {
    guard let data = line.data(using: .utf8), let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
    DispatchQueue.main.async { handle(command) }
  }
  DispatchQueue.main.async { leave() }
}
signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler { leave() }
term.resume()
app.run()
